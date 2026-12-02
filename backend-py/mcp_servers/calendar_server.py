"""Calendar Server：排課、查課表、上課提醒。老師端網頁和星星助教 APP 讀的是同一份課表。

（檔名不叫 calendar.py，是為了不要蓋掉 Python 內建的 calendar 模組。）

時間規則：參數和回傳都用 ISO 8601（可以帶時區，例如 2026-12-03T19:00:00+08:00），
資料庫一律存 UTC，回傳時加上 Z。
"""
import uuid
from datetime import datetime, timedelta, timezone
from typing import Literal, Optional
from zoneinfo import ZoneInfo

from mcp.server.fastmcp import FastMCP

from models import ClassEntity, StudentEntity

from .common import INVALID_PARAMS, NOT_FOUND, db_session, fail, meta

TIME_CONFLICT = -32010  # 和前端 client.js 的錯誤碼一樣
TAIPEI = ZoneInfo("Asia/Taipei")

mcp = FastMCP(
    "TeaTime Calendar",
    instructions="查課表用 list_classes；排課前先用 list_classes 看那段時間有沒有空，再用 create_class（需要老師核准）。"
                 "星星助教 APP 用 get_upcoming_reminders 做上課提醒。",
    stateless_http=True,
    json_response=True,
)

# 示範資料：資料表是空的時候放進去，課程時間以第一次啟動那天為準
DEMO_STUDENTS = [
    ("s01", "林小明", "國一", "輔大附中"), ("s02", "陳怡君", "國一", "新莊國中"), ("s03", "王大同", "國二", "泰山國中"),
    ("s04", "張雅婷", "國一", "輔大附中"), ("s05", "李志豪", "國二", "新莊國中"),
]
DEMO_CLASSES = [  # (學生, 科目, 主題, 幾天後, 開始時, 開始分, 分鐘, 上課方式)
    ("s01", "數學", "分數的運算（續）", 0, 19, 0, 90, "online"), ("s03", "數學", "二元一次方程式", 1, 20, 0, 90, "online"),
    ("s02", "國文", "論語選 第二課", 2, 18, 0, 90, "offline"), ("s04", "社會", "臺灣的氣候", 3, 17, 0, 60, "online"),
    ("s05", "社會", "臺灣的氣候 複習", 4, 19, 0, 60, "online"), ("s01", "國文", "夏夜 修辭複習", 6, 19, 0, 60, "online"),
]


def _seed(db) -> None:
    if not db.query(StudentEntity).first():
        db.add_all(StudentEntity(id=i, name=n, grade=g, school=s) for i, n, g, s in DEMO_STUDENTS)
    if not db.query(ClassEntity).first():
        today = datetime.now(TAIPEI).replace(hour=0, minute=0, second=0, microsecond=0)
        for n, (sid, subject, title, days, hh, mm, minutes, mode) in enumerate(DEMO_CLASSES, 1):
            start = (today + timedelta(days=days, hours=hh, minutes=mm)).astimezone(timezone.utc).replace(tzinfo=None)
            db.add(ClassEntity(id=f"c{n:02d}", student_id=sid, subject=subject, title=title,
                               start_at=start, end_at=start + timedelta(minutes=minutes), mode=mode))
    db.commit()


def _parse(value: str, name: str) -> datetime:
    """ISO 8601 → UTC（不帶時區的當成台灣時間）。"""
    try:
        dt = datetime.fromisoformat(str(value).replace("Z", "+00:00"))
    except ValueError:
        raise fail(INVALID_PARAMS, f"{name} 不是正確的時間格式：{value}", "請用 ISO 8601，例如 2026-12-03T19:00:00+08:00")
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=TAIPEI)
    return dt.astimezone(timezone.utc).replace(tzinfo=None)


def _iso(dt: datetime) -> str:
    return dt.replace(tzinfo=timezone.utc).isoformat().replace("+00:00", "Z")


def _out(c: ClassEntity, names: dict) -> dict:
    # 欄位名稱和前端原本的假資料一樣（camelCase），頁面不用改
    return {"id": c.id, "studentId": c.student_id, "studentName": names.get(c.student_id), "subject": c.subject,
            "title": c.title or c.subject, "start": _iso(c.start_at), "end": _iso(c.end_at), "mode": c.mode,
            "materialId": c.material_id}


def _names(db) -> dict:
    return {s.id: s.name for s in db.query(StudentEntity).all()}


@mcp.tool(annotations={"readOnlyHint": True, "idempotentHint": True})
def list_classes(date_from: str, date_to: str, student_id: Optional[str] = None) -> dict:
    """列出一段時間內開始的課程（依時間排序），可用學生篩選。date_from、date_to 用 ISO 8601。"""
    start, end = _parse(date_from, "date_from"), _parse(date_to, "date_to")
    if end < start:
        raise fail(INVALID_PARAMS, "date_to 要晚於 date_from")
    with db_session() as db:
        _seed(db)
        q = db.query(ClassEntity).filter(ClassEntity.start_at >= start, ClassEntity.start_at <= end)
        if student_id:
            q = q.filter(ClassEntity.student_id == student_id)
        names = _names(db)
        classes = [_out(c, names) for c in q.order_by(ClassEntity.start_at).all()]
    return {"classes": classes, **meta("calendar", google_synced=False, total=len(classes))}


@mcp.tool(annotations={"readOnlyHint": False, "destructiveHint": False, "idempotentHint": False})
def create_class(student_id: str, subject: str, start: str, end: str, title: str = "",
                 mode: Literal["online", "offline"] = "online") -> dict:
    """新增一堂課。時間和其他課重疊會失敗（錯誤碼 -32010），請先用 list_classes 查空檔。
    這是寫入動作：AI 呼叫前必須先得到老師核准。"""
    s, e = _parse(start, "start"), _parse(end, "end")
    if e <= s:
        raise fail(INVALID_PARAMS, "結束時間要晚於開始時間")
    if e - s > timedelta(hours=6):
        raise fail(INVALID_PARAMS, "一堂課不能超過 6 小時", "確認 start、end 的日期有沒有填錯")
    with db_session() as db:
        _seed(db)
        names = _names(db)
        if student_id not in names:
            raise fail(NOT_FOUND, f"找不到學生 {student_id}", "先用 records 的 list_students 取得正確的 student_id")
        # 老師同一時間只能上一堂課，所以和任何學生的課重疊都不行
        clash = db.query(ClassEntity).filter(ClassEntity.start_at < e, ClassEntity.end_at > s).first()
        if clash:
            raise fail(TIME_CONFLICT, f"時間和「{clash.title}」（{names.get(clash.student_id)}）重疊",
                       "換一個時段，或先用 list_classes 查空檔")
        c = ClassEntity(id="c" + uuid.uuid4().hex[:10], student_id=student_id, subject=subject,
                        title=title or subject, start_at=s, end_at=e, mode=mode)
        db.add(c)
        db.commit()
        return {"class": _out(c, names), **meta("calendar")}


@mcp.tool(annotations={"readOnlyHint": True, "idempotentHint": True})
def get_upcoming_reminders(student_id: str, within_hours: int = 24) -> dict:
    """某位學生接下來 within_hours 小時內要上的課，給星星助教 APP 做上課提醒。"""
    if not 1 <= within_hours <= 24 * 14:
        raise fail(INVALID_PARAMS, "within_hours 要在 1 到 336（兩週）之間")
    now = datetime.now(timezone.utc).replace(tzinfo=None)
    with db_session() as db:
        _seed(db)
        names = _names(db)
        rows = (db.query(ClassEntity)
                .filter(ClassEntity.student_id == student_id, ClassEntity.start_at >= now,
                        ClassEntity.start_at <= now + timedelta(hours=within_hours))
                .order_by(ClassEntity.start_at).all())
        return {"reminders": [_out(c, names) for c in rows], **meta("calendar")}


@mcp.resource("calendar://week/current", mime_type="application/json")
def current_week() -> dict:
    """本週（週一到週日，台灣時間）的課表。"""
    today = datetime.now(TAIPEI).replace(hour=0, minute=0, second=0, microsecond=0)
    monday = today - timedelta(days=today.weekday())
    return list_classes(monday.isoformat(), (monday + timedelta(days=7)).isoformat())


if __name__ == "__main__":
    mcp.run()  # stdio
