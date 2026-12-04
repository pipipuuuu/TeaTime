"""MCP server 共用的小工具：錯誤碼、_meta、資料庫連線、時間格式。"""
import json
from contextlib import contextmanager
from datetime import datetime, timedelta, timezone
from uuid import UUID

from mcp.server.mcpserver.exceptions import ToolError

from database import SessionLocal
from models import MaterialEntity

# 錯誤碼（第 6 週 P7）。JSON-RPC 保留 -32000～-32099 給 server 自訂，前端 client.js 的 ERR 用同一組數字。
INVALID_PARAMS = -32602
FORBIDDEN = -32002          # 這個角色不能用這個工具，或不能看這位學生
APPROVAL_REQUIRED = -32003  # 寫入動作還沒得到老師核准
NOT_FOUND = -32004
RATE_LIMITED = -32005
TIME_CONFLICT = -32010
ALREADY_PAID = -32011
LINE_NOT_LINKED = -32012
DUPLICATE_INVITE = -32013
RANGE_NOT_FOUND = -32020
DRIVE_ONLY = -32021          # 教材在老師的 Google 雲端，後端讀不到內容
AI_FAILED = -32030

# 台灣沒有日光節約時間，固定 UTC+8。不用 ZoneInfo：Windows 沒有內建時區資料庫，要另外裝 tzdata
TAIPEI = timezone(timedelta(hours=8), "Asia/Taipei")


def fail(code: int, message: str, hint: str = "") -> ToolError:
    """工具失敗時丟這個。內容是 JSON，client 讀得出錯誤碼和建議（第 6 週 P6：錯誤要告訴 AI 下一步怎麼做）。"""
    body = {"code": code, "message": message}
    if hint:
        body["hint"] = hint
    return ToolError(json.dumps(body, ensure_ascii=False))


def meta(source: str, **extra) -> dict:
    """每個結果都附 _meta：資料時間、來源，另外可以加可信度、隱私等級（第 6 週 P18–P20）。"""
    return {"_meta": {"last_updated": datetime.now(timezone.utc).isoformat(), "source": source, **extra}}


@contextmanager
def db_session():
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()


# ---- 時間：資料庫一律存 UTC（不帶時區），回傳時加 Z ----

def utcnow() -> datetime:
    return datetime.now(timezone.utc).replace(tzinfo=None)


def iso(dt: datetime | None) -> str | None:
    return dt.replace(tzinfo=timezone.utc).isoformat().replace("+00:00", "Z") if dt else None


def to_taipei(dt: datetime) -> datetime:
    return dt.replace(tzinfo=timezone.utc).astimezone(TAIPEI)


def parse_time(value: str, name: str) -> datetime:
    """ISO 8601 → UTC。不帶時區的當成台灣時間。"""
    try:
        dt = datetime.fromisoformat(str(value).replace("Z", "+00:00"))
    except ValueError:
        raise fail(INVALID_PARAMS, f"{name} 不是正確的時間格式：{value}", "請用 ISO 8601，例如 2026-12-03T19:00:00+08:00")
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=TAIPEI)
    return dt.astimezone(timezone.utc).replace(tzinfo=None)


def material_text(m: MaterialEntity) -> str:
    """教材全文。Google 雲端的教材內容不存在後端，AI 助理讀不到，請老師從頁面上選用。"""
    if (m.source or "upload") == "drive" and not m.content:
        raise fail(DRIVE_ONLY, f"「{m.filename}」放在老師的 Google 雲端，內容不存在 TeaTime 後端",
                   "請老師在出題、上課或發布作業的頁面直接選這份教材，瀏覽器會用老師的授權從雲端讀取")
    return m.content or ""


def load_material(db, material_id: str) -> MaterialEntity:
    try:
        uid = UUID(str(material_id))
    except ValueError:
        raise fail(INVALID_PARAMS, f"教材 ID 格式不對：{material_id}", "先呼叫 search_materials 取得正確的 material_id")
    m = db.query(MaterialEntity).filter(MaterialEntity.id == uid).first()
    if not m:
        raise fail(NOT_FOUND, f"找不到教材 {material_id}", "先呼叫 search_materials 取得正確的 material_id")
    return m
