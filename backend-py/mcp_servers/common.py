"""MCP server 共用的小工具：資料庫連線、_meta、標準錯誤格式。"""
import json
from contextlib import contextmanager
from datetime import datetime, timezone
from uuid import UUID

from mcp.server.fastmcp.exceptions import ToolError

from database import SessionLocal
from models import MaterialEntity

# 自訂錯誤碼（JSON-RPC 保留 -32000～-32099 給 server 自訂），和前端 client.js 的 ERR 對齊
INVALID_PARAMS = -32602
NOT_FOUND = -32004
RANGE_NOT_FOUND = -32020
AI_FAILED = -32030


def fail(code: int, message: str, hint: str = "") -> ToolError:
    """工具失敗時丟這個。內容是 JSON，client 可以讀出錯誤碼和建議（第 6 週 P6：錯誤要附建議）。"""
    body = {"code": code, "message": message}
    if hint:
        body["hint"] = hint
    return ToolError(json.dumps(body, ensure_ascii=False))


def meta(source: str, **extra) -> dict:
    """每個結果都附 _meta：資料時間、來源（第 6 週 P18–P20）。"""
    return {"_meta": {"last_updated": datetime.now(timezone.utc).isoformat(), "source": source, "mock": False, **extra}}


@contextmanager
def db_session():
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()


def load_material(db, material_id: str) -> MaterialEntity:
    try:
        uid = UUID(str(material_id))
    except ValueError:
        raise fail(INVALID_PARAMS, f"教材 ID 格式不對：{material_id}", "先呼叫 search_materials 取得正確的 material_id")
    m = db.query(MaterialEntity).filter(MaterialEntity.id == uid).first()
    if not m:
        raise fail(NOT_FOUND, f"找不到教材 {material_id}", "先呼叫 search_materials 取得正確的 material_id")
    return m
