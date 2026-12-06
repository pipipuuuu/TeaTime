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

from agent import host as agent_host
from routers import agent, auth, exams, export, documents, typst, materials, google_calendar, line
from mcp_servers import MCP_SERVERS
from mcp_servers.seed import init_db

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(name)s %(levelname)s %(message)s")

init_db()  # 建表、補新欄位、放示範資料

# 每個 MCP server 掛在 /api/mcp/<id>/mcp（Streamable HTTP），瀏覽器（老師端、家長頁、星星助教）直接連。
# 要先建好 app，lifespan 才拿得到 session_manager。
# 【第 6 週 P31】每個 MCP server 變成一個 HTTP app。stateless_http：每個請求獨立，不用記 session
MCP_APPS = {_id: _server.streamable_http_app(stateless_http=True, json_response=True)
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

allowed_origins = os.getenv("APP_CORS_ALLOWED_ORIGINS", "http://localhost:5173").split(",")
app.add_middleware(
    CORSMiddleware,
    allow_origins=allowed_origins,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

# ---- 一般 REST API（不是 MCP）：出題、匯出、教材、AI 助理、登入、Google 日曆 ----
app.include_router(exams.router, prefix="/api/exams", tags=["exams"])
app.include_router(export.router, prefix="/api/export", tags=["export"])
app.include_router(documents.router, prefix="/api/documents", tags=["documents"])
app.include_router(typst.router, prefix="/api/typst", tags=["typst"])
app.include_router(materials.router, prefix="/api/materials", tags=["materials"])
app.include_router(agent.router, prefix="/api/agent", tags=["agent"])
app.include_router(auth.router, prefix="/api/auth", tags=["auth"])
app.include_router(google_calendar.router, prefix="/api/google/calendar", tags=["google-calendar"])
app.include_router(line.router, prefix="/api/line", tags=["line"])
# ---- MCP server：/api/mcp/calendar/mcp、/api/mcp/records/mcp …… ----
for _id, _app in MCP_APPS.items():
    app.mount(f"/api/mcp/{_id}", _app)


@app.get("/")
def root():
    return {"status": "TeaTime Python Backend running"}
