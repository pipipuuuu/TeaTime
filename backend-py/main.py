# ======================================================================
# 檔案：backend-py/main.py
# 這是什麼：後端的進入點（uvicorn main:app）。做三件事：
#   1. 建資料表＋放示範資料（init_db）
#   2. 把 5 個 MCP server 掛在 /api/mcp/<id>/mcp（Streamable HTTP），瀏覽器（老師端、星星助教、家長頁）直接連
#   3. 啟動 AI 助理的 MCP Host（用 stdio 連上同樣的 5 個 server），並掛上一般的 REST API
# 對應課程（PPT）：
#   【第 5 週 P3–P4】同一組 Server，兩種 Client：瀏覽器走 HTTP、AI 助理走 stdio
#   【第 6 週 P31】HTTP 傳輸（Streamable HTTP／SSE）
#   【第 11 週 P33–P36】標準化通訊、共享資源層：三端＋AI 助理共用同一組 server
# ======================================================================
import os
import logging
from dotenv import load_dotenv

load_dotenv(override=True)

from contextlib import AsyncExitStack, asynccontextmanager

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from mcp.server.transport_security import TransportSecuritySettings

from agent import host as agent_host
from routers import agent, auth, exams, export, documents, typst, materials, google_calendar, line, ai, rtc, health, demo
from mcp_servers import MCP_SERVERS
from mcp_servers.seed import init_db

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(name)s %(levelname)s %(message)s")

init_db()  # 建表、補新欄位、放示範資料

allowed_origins = [o.strip() for o in os.getenv("APP_CORS_ALLOWED_ORIGINS", "http://localhost:5173").split(",") if o.strip()]


def _mcp_transport_security() -> TransportSecuritySettings:
    """MCP 的 Host／Origin 白名單（防 DNS rebinding）。
    SDK 預設只認 localhost，部署到 Render 後 Host 是 teatime-api.onrender.com、Origin 是前端網址，會被擋成 421。
    所以加上：Render 自動給的 RENDER_EXTERNAL_HOSTNAME、MCP_ALLOWED_HOSTS（逗號分隔，可不填）、CORS 允許的前端網址。
    Google Cloud Run（有 K_SERVICE）：關掉這個檢查。DNS rebinding 是騙瀏覽器去打「本機／內網」的 server，
    公開網址上的 server 不會被這樣打；Cloud Run 的網址又要部署完才知道，留著只會讓 MCP 莫名其妙變 421。
    瀏覽器跨網域呼叫還是有上面的 CORS 擋。"""
    if os.getenv("K_SERVICE"):
        return TransportSecuritySettings(enable_dns_rebinding_protection=False)
    hosts = ["127.0.0.1:*", "localhost:*", "[::1]:*", "127.0.0.1", "localhost"]
    extra = [os.getenv("RENDER_EXTERNAL_HOSTNAME", "")] + os.getenv("MCP_ALLOWED_HOSTS", "").split(",")
    hosts += [h.strip() for h in extra if h.strip()]
    origins = ["http://127.0.0.1:*", "http://localhost:*", "http://[::1]:*"] + allowed_origins
    return TransportSecuritySettings(enable_dns_rebinding_protection=True, allowed_hosts=hosts, allowed_origins=origins)


# 每個 MCP server 掛在 /api/mcp/<id>/mcp（Streamable HTTP），瀏覽器（老師端、家長頁、星星助教）直接連。
# 要先建好 app，lifespan 才拿得到 session_manager。
# 【第 6 週 P31】每個 MCP server 變成一個 HTTP app。stateless_http：每個請求獨立，不用記 session
# 【第 10 週 P34 串流】題庫（questions）出整份考卷要幾分鐘，回 SSE 才能邊出題邊送進度（progress notification）；
# 其他 server 都是一次回完，用 JSON 就好
MCP_STREAMING = {"questions"}
MCP_APPS = {_id: _server.streamable_http_app(stateless_http=True, json_response=_id not in MCP_STREAMING,
                                             transport_security=_mcp_transport_security())
            for _id, _server in MCP_SERVERS.items()}


# 後端啟動時：開啟每個 MCP server 的 session manager，再讓 AI 助理連上所有 server；關閉時反過來收掉
@asynccontextmanager
async def lifespan(app: FastAPI):
    async with AsyncExitStack() as stack:
        for server in MCP_SERVERS.values():
            await stack.enter_async_context(server.session_manager.run())
        await agent_host.start()  # AI 助理用 stdio 連上每個 MCP server
        stack.push_async_callback(agent_host.stop)
        yield


app = FastAPI(title="TeaTime API", version="2.0.0", lifespan=lifespan)

import time as _time
from starlette.concurrency import run_in_threadpool as _run_in_threadpool
from mcp_servers.identity import demo_actor_allowed as _demo_allowed

class DemoLiveClock:
    """訪客示範：王大同今天這堂課在老師按「開始上課」之前，開始時間一直保持在「現在 + 8 分鐘」
    （services/demo_story.float_live）。每 15 秒最多動一次資料庫，有 /api/ 請求進來時才做。
    用純 ASGI 寫，不會影響 MCP 的串流回應。"""

    def __init__(self, app):
        self.app, self.last = app, 0.0

    async def __call__(self, scope, receive, send):
        if (scope["type"] == "http" and scope.get("path", "").startswith("/api/")
                and _time.monotonic() - self.last > 15 and _demo_allowed()):
            self.last = _time.monotonic()
            try:
                await _run_in_threadpool(_float_live)
            except Exception:  # 示範用的小功能，失敗不要影響正常的請求
                logging.getLogger("teatime").exception("示範課時間更新失敗")
        await self.app(scope, receive, send)


def _float_live():
    from mcp_servers.common import db_session
    from services import demo_story
    with db_session() as db:
        demo_story.float_live(db)


app.add_middleware(DemoLiveClock)
app.add_middleware(
    CORSMiddleware,
    allow_origins=allowed_origins,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

# ---- 一般 REST API（不是 MCP）：出題、匯出、教材、AI 助理、登入、Google 日曆 ----
# 錯誤處理：老師只看到一句中文，原始錯誤寫進後端紀錄
from fastapi import Request
from fastapi.responses import JSONResponse
from starlette.exceptions import HTTPException as _StarletteHTTPException
from fastapi.exceptions import RequestValidationError
from services.errors import GENERIC, has_cjk as _has_cjk


@app.exception_handler(_StarletteHTTPException)
async def _http_error(request: Request, exc: _StarletteHTTPException):
    # 各個 API 自己寫的中文原因照用（已經是給老師看的）；沒有中文的（英文、空的）換成一句話
    detail = exc.detail if isinstance(exc.detail, str) else ""
    fallback = "找不到資料。" if exc.status_code == 404 else GENERIC
    msg = detail if _has_cjk(detail) else fallback
    if msg != detail:
        logging.getLogger("teatime").warning("HTTP %s %s：%r", exc.status_code, request.url.path, exc.detail)
    return JSONResponse({"detail": msg, "message": msg}, status_code=exc.status_code, headers=getattr(exc, "headers", None))


@app.exception_handler(RequestValidationError)
async def _bad_request(request: Request, exc: RequestValidationError):
    logging.getLogger("teatime").warning("送出的資料格式不對 %s：%s", request.url.path, exc.errors())
    msg = "送出的資料格式不對，請重新整理頁面再試。"
    return JSONResponse({"detail": msg, "message": msg}, status_code=422)


@app.exception_handler(Exception)
async def _unexpected_error(request: Request, exc: Exception):
    logging.getLogger("teatime").exception("沒有處理到的錯誤：%s %s", request.method, request.url.path)
    return JSONResponse({"detail": GENERIC, "message": GENERIC}, status_code=500)


app.include_router(exams.router, prefix="/api/exams", tags=["exams"])
app.include_router(ai.router, prefix="/api/ai", tags=["ai"])
app.include_router(export.router, prefix="/api/export", tags=["export"])
app.include_router(documents.router, prefix="/api/documents", tags=["documents"])
app.include_router(typst.router, prefix="/api/typst", tags=["typst"])
app.include_router(materials.router, prefix="/api/materials", tags=["materials"])
app.include_router(agent.router, prefix="/api/agent", tags=["agent"])
app.include_router(auth.router, prefix="/api/auth", tags=["auth"])
app.include_router(google_calendar.router, prefix="/api/google/calendar", tags=["google-calendar"])
app.include_router(line.router, prefix="/api/line", tags=["line"])
app.include_router(rtc.router, prefix="/api/rtc", tags=["rtc"])
app.include_router(health.router, prefix="/api/health", tags=["health"])  # 系統健康檢查頁：哪裡壞掉一頁看完  # 線上上課的連線訊號（跨裝置視訊）
app.include_router(demo.router, prefix="/api/demo", tags=["demo"])  # 重設訪客王老師的示範資料（demo 用）
# ---- MCP server：/api/mcp/calendar/mcp、/api/mcp/records/mcp …… ----
for _id, _app in MCP_APPS.items():
    app.mount(f"/api/mcp/{_id}", _app)


@app.get("/")
def root():
    return {"status": "TeaTime Python Backend running"}
