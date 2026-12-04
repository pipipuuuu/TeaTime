"""Calendar Server：排課、查課表、上課提醒。老師端行事曆和星星助教 APP 讀的是同一份課表。

（檔名不叫 calendar.py，是為了不要蓋掉 Python 內建的 calendar 模組。）

時間：參數和回傳都用 ISO 8601（可以帶時區，例如 2026-12-03T19:00:00+08:00），資料庫存 UTC。
誰看得到哪些課：老師看自己開的課；學生和家長只看得到那位學生的課（所有老師的都看得到）。
"""
import uuid
from datetime import datetime, timedelta
from typing import Literal, Optional

from mcp.server.mcpserver import Context, MCPServer
from sqlalchemy import false

from models import ClassEntity, StudentEntity, TeacherEntity

from .common import (INVALID_PARAMS, TAIPEI, TIME_CONFLICT, db_session, fail, iso, load_material, meta, parse_time, utcnow)
from .security import PARENT, STUDENT, TEACHER, ToolGuard, student_of, visible_subjects

mcp = MCPServer(
    "TeaTime Calendar",
    instructions="查課表用 list_classes；排課前先用 list_classes 看那段時間有沒有空，再用 create_class（需要老師核准）。"
                 "星星助教 APP 用 get_upcoming_reminders 做上課提醒。",
)
guard = ToolGuard("calendar")


def _out(c: ClassEntity, names: dict) -> dict:
    # 欄位名稱和前端一樣（camelCase）
    return {"id": c.id, "studentId": c.student_id, "studentName": names.get(c.student_id),
            "teacherId": c.teacher_id, "teacherName": names.get(c.teacher_id), "subject": c.subject,
            "title": c.title or c.subject, "start": iso(c.start_at), "end": iso(c.end_at), "mode": c.mode,
            "materialId": c.material_id}


def _names(db) -> dict:
    return {**{s.id: s.name for s in db.query(StudentEntity)}, **{t.id: t.name for t in db.query(TeacherEntity)}}


def _scope(db, actor, student_id: Optional[str]):
    """依身分決定查哪些課。學生沒指定 student_id 就是查自己。"""
    q = db.query(ClassEntity)
    if actor.role == "teacher":
        q = q.filter(ClassEntity.teacher_id == actor.id)
        return q.filter(ClassEntity.student_id == student_id) if student_id else q
    if actor.role == "student" and not student_id:
        me = student_of(db, actor)
        if not me:  # 還沒接受任何老師的邀請：沒有課
            return q.filter(false())
        student_id = me.id
    visible_subjects(db, actor, student_id)  # 不是自己（或自己孩子）就丟 FORBIDDEN
    return q.filter(ClassEntity.student_id == student_id)


@guard.tool(mcp, roles=TEACHER + STUDENT + PARENT)
def list_classes(date_from: str, date_to: str, ctx: Context, student_id: Optional[str] = None) -> dict:
    """列出一段時間內開始的課程（依時間排序），可用學生篩選。date_from、date_to 用 ISO 8601。"""
    with guard.check(ctx) as actor, db_session() as db:
        start, end = parse_time(date_from, "date_from"), parse_time(date_to, "date_to")
        if end < start:
            raise fail(INVALID_PARAMS, "date_to 要晚於 date_from")
        names = _names(db)
        rows = (_scope(db, actor, student_id)
                .filter(ClassEntity.start_at >= start, ClassEntity.start_at <= end)
                .order_by(ClassEntity.start_at).all())
        classes = [_out(c, names) for c in rows]
    return {"classes": classes, **meta("calendar", google_synced=False, total=len(classes))}


@guard.tool(mcp, roles=TEACHER, approval=True, read_only=False, idempotent=False)
def create_class(student_id: str, subject: str, start: str, end: str, ctx: Context, title: str = "",
                 mode: Literal["online", "offline"] = "online", material_id: Optional[str] = None) -> dict:
    """新增一堂課。時間和老師自己其他的課重疊會失敗（錯誤碼 -32010），請先用 list_classes 查空檔。
    material_id 是這堂課要用的教材（教材庫的 id，可省略），上課頁會直接打開這份教材。
    這是寫入動作：要先得到老師核准。"""
    with guard.check(ctx) as actor, db_session() as db:
        s, e = parse_time(start, "start"), parse_time(end, "end")
        if e <= s:
            raise fail(INVALID_PARAMS, "結束時間要晚於開始時間")
        if e - s > timedelta(hours=6):
            raise fail(INVALID_PARAMS, "一堂課不能超過 6 小時", "確認 start、end 的日期有沒有填錯")
        subjects = visible_subjects(db, actor, student_id)
        if subject not in subjects:
            raise fail(INVALID_PARAMS, f"你沒有教這位學生{subject}", "你教的科目：" + "、".join(subjects))
        names = _names(db)
        clash = (db.query(ClassEntity)
                 .filter(ClassEntity.teacher_id == actor.id, ClassEntity.start_at < e, ClassEntity.end_at > s).first())
        if clash:
            raise fail(TIME_CONFLICT, f"時間和「{clash.title}」（{names.get(clash.student_id)}）重疊",
                       "換一個時段，或先用 list_classes 查空檔")
        if material_id:
            load_material(db, material_id)  # 找不到教材會丟 NOT_FOUND
        c = ClassEntity(id="c" + uuid.uuid4().hex[:10], teacher_id=actor.id, student_id=student_id, subject=subject,
                        title=title or subject, start_at=s, end_at=e, mode=mode, material_id=material_id or None)
        db.add(c)
        db.commit()
        return {"class": _out(c, names), **meta("calendar")}


@guard.tool(mcp, roles=TEACHER + STUDENT + PARENT)
def get_upcoming_reminders(ctx: Context, student_id: Optional[str] = None, within_hours: int = 24) -> dict:
    """某位學生接下來 within_hours 小時內要上的課（所有老師的課），給星星助教 APP 做上課提醒。
    學生自己呼叫時可以不填 student_id。"""
    with guard.check(ctx) as actor, db_session() as db:
        if not 1 <= within_hours <= 24 * 14:
            raise fail(INVALID_PARAMS, "within_hours 要在 1 到 336（兩週）之間")
        now = utcnow()
        names = _names(db)
        rows = (_scope(db, actor, student_id)
                .filter(ClassEntity.start_at >= now, ClassEntity.start_at <= now + timedelta(hours=within_hours))
                .order_by(ClassEntity.start_at).all())
        return {"reminders": [_out(c, names) for c in rows], **meta("calendar")}


@mcp.resource("calendar://week/{teacher_id}", mime_type="application/json")
def teacher_week(teacher_id: str) -> dict:
    """某位老師本週（週一到週日，台灣時間）的課表。"""
    today = datetime.now(TAIPEI).replace(hour=0, minute=0, second=0, microsecond=0)
    monday = today - timedelta(days=today.weekday())
    start, end = parse_time(monday.isoformat(), "start"), parse_time((monday + timedelta(days=7)).isoformat(), "end")
    with db_session() as db:
        names = _names(db)
        rows = (db.query(ClassEntity).filter(ClassEntity.teacher_id == teacher_id, ClassEntity.start_at >= start,
                                             ClassEntity.start_at < end).order_by(ClassEntity.start_at).all())
        return {"classes": [_out(c, names) for c in rows], **meta("calendar")}


if __name__ == "__main__":
    from .seed import init_db
    init_db()
    mcp.run()  # stdio
