import os
import logging
from dotenv import load_dotenv

load_dotenv(override=True)

from contextlib import AsyncExitStack, asynccontextmanager

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from database import engine, Base
from routers import exams, export, documents, typst, materials
from mcp_servers import calendar_server, library, questions

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(name)s %(levelname)s %(message)s")

Base.metadata.create_all(bind=engine)

# MCP server 掛在 /api/mcp/<id>/mcp（Streamable HTTP）；id 和前端 catalog.js 的 server id 一樣
MCP_SERVERS = {"calendar": calendar_server.mcp, "library": library.mcp, "questions": questions.mcp}


@asynccontextmanager
async def lifespan(app: FastAPI):
    async with AsyncExitStack() as stack:
        for server in MCP_SERVERS.values():
            await stack.enter_async_context(server.session_manager.run())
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
for _id, _server in MCP_SERVERS.items():
    app.mount(f"/api/mcp/{_id}", _server.streamable_http_app())


@app.get("/")
def root():
    return {"status": "TeaTime Python Backend running"}
