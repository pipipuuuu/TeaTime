# ======================================================================
# 檔案：backend-py/mcp_servers/common.py
# 這是什麼：5 個 MCP Server 共用的小工具，每個 server 都會 import 這裡。
# 裡面有：
#   1. 錯誤碼表（INVALID_PARAMS、FORBIDDEN…）和 fail()：工具失敗時回傳統一格式的錯誤
#   2. meta()：每個工具結果都附上 _meta（資料時間、來源、可信度、隱私等級）
#   3. db_session()：開／關資料庫連線
#   4. 時間工具：資料庫存 UTC，顯示用台灣時間
#   5. load_material() / material_text()：讀教材
# 對應課程（PPT）：
#   【第 6 週 P6–P7】韌性與錯誤回應：錯誤要有代碼、說明，還要告訴 AI 下一步怎麼做（hint）
#   【第 6 週 P18–P20】資源的中繼資料：資料新鮮度、可信度、角色與隱私
#   【第 12 週 P16 Pillar 4】來源追溯（provenance）：_meta.source 說明資料是哪個 server 給的
# ======================================================================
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
SAME_DAY_CLASS = -32011  # 這位學生那天已經有這位老師的課
ALREADY_PAID = -32011
LINE_NOT_LINKED = -32012
DUPLICATE_INVITE = -32013
RANGE_NOT_FOUND = -32020
DRIVE_ONLY = -32021          # 教材在老師的 Google 雲端，後端讀不到內容
SOURCE_UNAVAILABLE = -32022  # 出版社的公開雲端暫時下載不到課本／試卷
AI_FAILED = -32030
CANCELLED = -32040           # 老師按了「取消出題」

# 台灣沒有日光節約時間，固定 UTC+8。不用 ZoneInfo：Windows 沒有內建時區資料庫，要另外裝 tzdata
TAIPEI = timezone(timedelta(hours=8), "Asia/Taipei")


# 【第 6 週 P7 錯誤回應】回傳 {code, message, hint}。hint 是給 AI 看的「下一步建議」，
# AI 收到錯誤後可以照著 hint 自己修正（例如先呼叫 list_students 拿到正確的 student_id）。
def fail(code: int, message: str, hint: str = "") -> ToolError:
    """工具失敗時丟這個。內容是 JSON，client 讀得出錯誤碼和建議（第 6 週 P6：錯誤要告訴 AI 下一步怎麼做）。"""
    body = {"code": code, "message": message}
    if hint:
        body["hint"] = hint
    return ToolError(json.dumps(body, ensure_ascii=False))


# 【第 6 週 P18–P19、第 12 週 P16】每個結果都帶 _meta：last_updated（資料新鮮度）、source（來源追溯），
# 呼叫時還可以加 confidence（可信度）、privacy_level（隱私等級）。
def meta(source: str, **extra) -> dict:
    """每個結果都附 _meta：資料時間、來源，另外可以加可信度、隱私等級（第 6 週 P18–P20）。"""
    return {"_meta": {"last_updated": datetime.now(timezone.utc).isoformat(), "source": source, **extra}}


# 資料庫連線：with db_session() as db: ... 離開 with 區塊時一定會關掉連線（就算中間出錯）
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


# 【第 6 週 P6 韌性】Google 雲端的教材內容不在後端，直接丟出清楚的錯誤（DRIVE_ONLY）＋下一步建議，
# 而不是回傳空字串讓 AI 以為教材是空的、自己亂編內容。
def material_text(m: MaterialEntity) -> str:
    """教材全文。Google 雲端的教材內容不存在後端，AI 助理讀不到，請老師從頁面上選用。"""
    if (m.source or "upload") == "drive" and not m.content:
        raise fail(DRIVE_ONLY, f"「{m.filename}」放在老師的 Google 雲端，內容不存在 TeaTime 後端",
                   "請老師在出題、上課或發布作業的頁面直接選這份教材，瀏覽器會用老師的授權從雲端讀取")
    return m.content or ""


def load_material(db, material_id: str, teacher_id: str | None = None) -> MaterialEntity:
    """teacher_id 有給的話，只找得到這位老師的教材（別人的當作不存在）。"""
    try:
        uid = UUID(str(material_id))
    except ValueError:
        raise fail(INVALID_PARAMS, f"教材 ID 格式不對：{material_id}", "先呼叫 search_materials 取得正確的 material_id")
    m = db.query(MaterialEntity).filter(MaterialEntity.id == uid).first()
    if not m or (teacher_id is not None and m.teacher_id != teacher_id):
        raise fail(NOT_FOUND, f"找不到教材 {material_id}", "先呼叫 search_materials 取得正確的 material_id")
    return m
