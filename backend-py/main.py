import os
import logging
from dotenv import load_dotenv

load_dotenv(override=True)

from contextlib import AsyncExitStack, asynccontextmanager

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from agent import host as agent_host
from routers import agent, auth, exams, export, documents, typst, materials, google_calendar
from mcp_servers import MCP_SERVERS
from mcp_servers.seed import init_db

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(name)s %(levelname)s %(message)s")

init_db()  # 建表、補新欄位、放示範資料

# 每個 MCP server 掛在 /api/mcp/<id>/mcp（Streamable HTTP），瀏覽器（老師端、家長頁、星星助教）直接連。
# 要先建好 app，lifespan 才拿得到 session_manager。
MCP_APPS = {_id: _server.streamable_http_app(stateless_http=True, json_response=True)
            for _id, _server in MCP_SERVERS.items()}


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

app.include_router(exams.router, prefix="/api/exams", tags=["exams"])
app.include_router(export.router, prefix="/api/export", tags=["export"])
app.include_router(documents.router, prefix="/api/documents", tags=["documents"])
app.include_router(typst.router, prefix="/api/typst", tags=["typst"])
app.include_router(materials.router, prefix="/api/materials", tags=["materials"])
app.include_router(agent.router, prefix="/api/agent", tags=["agent"])
app.include_router(auth.router, prefix="/api/auth", tags=["auth"])
app.include_router(google_calendar.router, prefix="/api/google/calendar", tags=["google-calendar"])
for _id, _app in MCP_APPS.items():
    app.mount(f"/api/mcp/{_id}", _app)


@app.get("/")
def root():
    return {"status": "TeaTime Python Backend running"}
