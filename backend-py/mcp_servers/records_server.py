"""Learning Records Server：學生資料、老師和學生的連結（邀請）、作業成績、上課紀錄。

三端都用這個 server，但看到的東西不一樣（第 9 週情境式授權）：
  - 老師：只看得到自己教的學生，而且只看得到自己教的科目（陳老師看不到林小明的數學成績）
  - 學生（星星助教）：只看得到自己的；也在這裡收邀請、看自己有哪些老師
  - 家長：只看得到自己孩子的成效
"""
import threading
import uuid
from datetime import timedelta
from typing import List, Optional

from mcp.server.mcpserver import Context, MCPServer

from models import AttemptEntity, ClassEntity, ClassSessionEntity, EnrollmentEntity, InviteEntity, MaterialEntity, StudentEntity, TeacherEntity

from .common import DUPLICATE_INVITE, INVALID_PARAMS, NOT_FOUND, db_session, fail, iso, meta, utcnow
from .performance import attempts_of, summarize
from .security import (PARENT, STUDENT, TEACHER, ToolGuard, my_student_ids, student_of, teacher_subjects,
                       visible_subjects)

mcp = MCPServer(
    "TeaTime Learning Records",
    instructions="學生資料和成績。想知道學生表現先用高階的 get_student_performance；需要每一次作業的細節才用 list_attempts。"
                 "student_id 不知道時先用 list_students 查。",
)
guard = ToolGuard("records")
PII = {"privacy_level": "restricted_pii"}


# ---------- 輸出格式（和前端一樣用 camelCase） ----------

def _invite_out(inv: InviteEntity, teacher_name: str) -> dict:
    return {"id": inv.id, "to": inv.student_account, "studentName": inv.student_name, "grade": inv.grade,
            "school": inv.school, "subjects": inv.subjects or [], "parentName": inv.parent_name,
            "teacherId": inv.teacher_id, "teacherName": teacher_name, "status": inv.status,
            "studentId": inv.student_id, "createdAt": iso(inv.created_at), "answeredAt": iso(inv.answered_at)}


def _student_out(s: StudentEntity, subjects: List[str], full: bool = False) -> dict:
    out = {"id": s.id, "name": s.name, "grade": s.grade, "school": s.school, "subjects": subjects, "link": "accepted"}
    if full:
        out.update(account=s.account, note=s.note or "",
                   parent={"name": s.parent_name or "家長", "lineLinked": bool(s.parent_line_linked)})
    return out


def _pending_out(inv: InviteEntity, teacher_name: str) -> dict:
    """還沒接受的邀請也列在學生名單裡，老師才知道在等誰。"""
    return {"id": inv.id, "name": inv.student_name, "grade": inv.grade, "school": inv.school,
            "subjects": inv.subjects or [], "link": inv.status, "invite": _invite_out(inv, teacher_name),
            "parent": {"name": inv.parent_name or "家長", "lineLinked": False}, "note": ""}


def _teacher_name(db, teacher_id: str) -> str:
    t = db.get(TeacherEntity, teacher_id)
    return t.name if t else teacher_id


def _resolve(db, actor, student_id: Optional[str]) -> str:
    """學生本人可以不填 student_id；其他人一定要填。"""
    if student_id:
        return student_id
    me = student_of(db, actor)
    if me:
        return me.id
    if actor.role == "student":
        raise fail(NOT_FOUND, "還沒有加入任何老師的課程", "到信箱接受老師的邀請")
    raise fail(INVALID_PARAMS, "缺少 student_id", "先用 list_students 查學生 ID")


# ---------- 老師：學生名單、邀請 ----------

@guard.tool(mcp, roles=TEACHER)
def list_students(ctx: Context) -> dict:
    """列出你教的學生（基本資料和你教的科目），也包含還在等回覆的邀請（link 是 pending／declined）。"""
    with guard.check(ctx) as actor, db_session() as db:
        ids = my_student_ids(db, actor.id)
        students = [_student_out(s, teacher_subjects(db, actor.id, s.id))
                    for s in db.query(StudentEntity).filter(StudentEntity.id.in_(ids)).order_by(StudentEntity.id)]
        name = _teacher_name(db, actor.id)
        waiting = (db.query(InviteEntity).filter(InviteEntity.teacher_id == actor.id, InviteEntity.status != "accepted")
                   .order_by(InviteEntity.created_at).all())
        students += [_pending_out(i, name) for i in waiting]
    return {"students": students, **meta("records", total=len(students))}


@guard.tool(mcp, roles=TEACHER + STUDENT)
def get_student_profile(student_id: str, ctx: Context) -> dict:
    """一位學生的詳細資料（含家長、備註）。老師也可以傳邀請 ID，看還沒接受的邀請。"""
    with guard.check(ctx) as actor, db_session() as db:
        if actor.role == "teacher" and student_id.startswith("inv"):
            inv = db.get(InviteEntity, student_id)
            if not inv or inv.teacher_id != actor.id:
                raise fail(NOT_FOUND, f"找不到邀請 {student_id}")
            return {"student": _pending_out(inv, _teacher_name(db, actor.id)), **meta("records", **PII)}
        subjects = visible_subjects(db, actor, student_id)
        s = db.get(StudentEntity, student_id)
        if not s:
            raise fail(NOT_FOUND, f"找不到學生 {student_id}", "先呼叫 list_students 取得正確的 student_id")
        if subjects is None:  # 學生本人：列出所有老師的科目
            subjects = [e.subject for e in db.query(EnrollmentEntity).filter(EnrollmentEntity.student_id == student_id)]
        return {"student": _student_out(s, subjects, full=True), **meta("records", **PII)}


@guard.tool(mcp, roles=TEACHER, read_only=False, idempotent=False)
def invite_student(name: str, student_account: str, ctx: Context, grade: str = "國一", school: str = "",
                   subjects: List[str] = [], parent_name: str = "") -> dict:
    """新增學生：寄邀請到學生的星星助教帳號（帳號或 Email），學生在 APP 按「接受」後才會出現在你的學生名單。
    同一個帳號還有沒回覆的邀請時會失敗（-32013）。"""
    with guard.check(ctx) as actor, db_session() as db:
        account = student_account.strip().lower()
        if not name.strip() or not account:
            raise fail(INVALID_PARAMS, "學生姓名和帳號都要填")
        dup = db.query(InviteEntity).filter(InviteEntity.teacher_id == actor.id, InviteEntity.status == "pending",
                                            InviteEntity.student_account == account).first()
        if dup:
            raise fail(DUPLICATE_INVITE, f"已經邀請過 {account}，還在等學生回覆", "請學生打開星星助教的信箱，按「接受」")
        inv = InviteEntity(id="inv" + uuid.uuid4().hex[:10], teacher_id=actor.id, student_account=account,
                           student_name=name.strip(), grade=grade, school=school, subjects=list(subjects),
                           parent_name=parent_name, status="pending")
        db.add(inv)
        db.commit()
        return {"invite": _invite_out(inv, _teacher_name(db, actor.id)), **meta("records")}


# ---------- 學生（星星助教）：信箱、我的老師 ----------

@guard.tool(mcp, roles=STUDENT)
def list_my_invites(ctx: Context) -> dict:
    """星星助教信箱：寄到我的帳號或 Email 的課程邀請（新的在前面）。"""
    with guard.check(ctx) as actor, db_session() as db:
        rows = (db.query(InviteEntity).filter(InviteEntity.student_account.in_(actor.accounts or ("-",)))
                .order_by(InviteEntity.created_at.desc()).all())
        return {"invites": [_invite_out(i, _teacher_name(db, i.teacher_id)) for i in rows], **meta("records")}


@guard.tool(mcp, roles=STUDENT, read_only=False, idempotent=True)
def answer_invite(invite_id: str, accept: bool, ctx: Context) -> dict:
    """接受或婉拒老師的邀請。接受後建立學生資料（第一次）和這位老師教的科目。重複呼叫結果一樣。"""
    with guard.check(ctx) as actor, db_session() as db:
        inv = db.get(InviteEntity, invite_id)
        if not inv or inv.student_account not in actor.accounts:
            raise fail(NOT_FOUND, f"找不到邀請 {invite_id}", "先用 list_my_invites 看信箱")
        if inv.status != "pending":
            return {"invite": _invite_out(inv, _teacher_name(db, inv.teacher_id)), **meta("records", idempotent_replay=True)}
        inv.status, inv.answered_at = ("accepted" if accept else "declined"), utcnow()
        if accept:
            me = student_of(db, actor)
            if not me:
                me = StudentEntity(id="s" + uuid.uuid4().hex[:8], name=inv.student_name, grade=inv.grade,
                                   school=inv.school, account=inv.student_account, parent_name=inv.parent_name)
                db.add(me)
            have = set(teacher_subjects(db, inv.teacher_id, me.id))
            db.add_all(EnrollmentEntity(teacher_id=inv.teacher_id, student_id=me.id, subject=sub)
                       for sub in (inv.subjects or []) if sub not in have)
            inv.student_id = me.id
        db.commit()
        return {"invite": _invite_out(inv, _teacher_name(db, inv.teacher_id)), "student_id": inv.student_id,
                **meta("records")}


@guard.tool(mcp, roles=STUDENT)
def list_my_teachers(ctx: Context) -> dict:
    """我有哪些老師、各教哪幾科（一個學生可以有好幾位家教）。也回傳我在 TeaTime 的 student_id。"""
    with guard.check(ctx) as actor, db_session() as db:
        me = student_of(db, actor)
        if not me:
            return {"student_id": None, "teachers": [], **meta("records", note="還沒有接受任何老師的邀請")}
        by_teacher: dict = {}
        for e in db.query(EnrollmentEntity).filter(EnrollmentEntity.student_id == me.id).order_by(EnrollmentEntity.id):
            by_teacher.setdefault(e.teacher_id, []).append(e.subject)
        teachers = [{"teacherId": t, "teacherName": _teacher_name(db, t), "subjects": subs} for t, subs in by_teacher.items()]
        return {"student_id": me.id, "name": me.name, "teachers": teachers, **meta("records")}


# ---------- 成績：高階摘要 vs 低階原始紀錄（第 6 週 P23–P24） ----------

@guard.tool(mcp, roles=TEACHER + STUDENT + PARENT)
def get_student_performance(ctx: Context, student_id: Optional[str] = None, subject: Optional[str] = None) -> dict:
    """高階工具：學生的平均分數、趨勢（up/down/flat）、最常錯的觀念和每次分數。
    老師只會看到自己教的科目。_meta.confidence 是可信度：紀錄越少越低。"""
    with guard.check(ctx) as actor, db_session() as db:
        student_id = _resolve(db, actor, student_id)
        subjects = visible_subjects(db, actor, student_id)
        summary = summarize(attempts_of(db, student_id, subjects, subject))
        s = db.get(StudentEntity, student_id)
        if not s:
            raise fail(NOT_FOUND, f"找不到學生 {student_id}", "先呼叫 list_students 取得正確的 student_id")
        name = s.name
    confidence, n = summary.pop("confidence"), summary.pop("sample_size")
    return {"student_id": student_id, "studentName": name, "subjects": subjects, **summary,
            **meta("records", confidence=confidence, sample_size=n, **PII)}


@guard.tool(mcp, roles=TEACHER)
def list_attempts(student_id: str, ctx: Context, limit: int = 20) -> dict:
    """低階工具：每一次作業的原始紀錄（新的在後面），給需要細節的時候用。"""
    with guard.check(ctx) as actor, db_session() as db:
        if not 1 <= limit <= 200:
            raise fail(INVALID_PARAMS, "limit 要在 1 到 200 之間")
        rows = attempts_of(db, student_id, visible_subjects(db, actor, student_id))[-limit:]
        return {"attempts": [{"id": a.id, "studentId": a.student_id, "date": iso(a.taken_at), "subject": a.subject,
                              "unit": a.unit, "score": a.score, "wrongTopics": a.wrong_topics or [], "source": a.source}
                             for a in rows], **meta("records", **PII)}


@guard.tool(mcp, roles=STUDENT, read_only=False, idempotent=False)
def record_attempt(subject: str, unit: str, score: int, ctx: Context, wrong_topics: List[str] = [],
                   student_id: Optional[str] = None) -> dict:
    """星星助教寫完作業後，把成績和錯的觀念寫回來。分數由 APP 用程式對答案算，不由 AI 算。"""
    with guard.check(ctx) as actor, db_session() as db:
        student_id = _resolve(db, actor, student_id)
        visible_subjects(db, actor, student_id)
        if not 0 <= score <= 100:
            raise fail(INVALID_PARAMS, "score 要在 0 到 100 之間")
        a = AttemptEntity(student_id=student_id, subject=subject, unit=unit, score=score,
                          wrong_topics=list(wrong_topics), source="star-tutor")
        db.add(a)
        db.commit()
        return {"attempt": {"id": a.id, "date": iso(a.taken_at), "subject": subject, "unit": unit, "score": score},
                **meta("records")}


# ---------- 上課紀錄 ----------

def _session_out(s: ClassSessionEntity) -> dict:
    return {"id": s.id, "classId": s.class_id, "studentId": s.student_id, "startedAt": iso(s.started_at),
            "endedAt": iso(s.ended_at), "note": s.note or ""}


@guard.tool(mcp, roles=TEACHER, read_only=False, idempotent=True)
def start_class_session(student_id: str, ctx: Context, class_id: Optional[str] = None) -> dict:
    """按下「開始上課」時記錄開始時間。同一位學生已經有還沒結束的上課紀錄時，回傳那一筆，不會多一筆（冪等）。"""
    with guard.check(ctx) as actor, db_session() as db:
        visible_subjects(db, actor, student_id)
        if class_id:
            c = db.get(ClassEntity, class_id)
            if not c or c.teacher_id != actor.id or c.student_id != student_id:
                raise fail(NOT_FOUND, f"找不到課程 {class_id}", "先用 calendar 的 list_classes 查課程 ID")
        # 同時進來兩次（例如 React 開發模式會跑兩次）時，一次只讓一個檢查＋新增，才不會多一筆
        with _start_lock:
            now = utcnow()
            open_ = (db.query(ClassSessionEntity)
                     .filter(ClassSessionEntity.teacher_id == actor.id, ClassSessionEntity.student_id == student_id,
                             ClassSessionEntity.ended_at.is_(None))
                     .order_by(ClassSessionEntity.started_at.desc()).all())
            # 同一堂課、剛開始不久的那筆才沿用；其他是之前沒按下課就離開的，先結束掉
            reuse = next((s for s in open_ if s.class_id == class_id and now - s.started_at < STALE_AFTER), None)
            for s in open_:
                if s is not reuse:
                    _close_forgotten(db, s, now)
            if reuse:
                db.commit()
                return {"session": _session_out(reuse), **meta("records", idempotent_replay=True)}
            s = ClassSessionEntity(id="sess" + uuid.uuid4().hex[:10], class_id=class_id, teacher_id=actor.id,
                                   student_id=student_id, started_at=now)
            db.add(s)
            db.commit()
            return {"session": _session_out(s), **meta("records")}


_start_lock = threading.Lock()
STALE_AFTER = timedelta(hours=4)  # 開始超過這麼久還沒下課，就當作是忘了按下課


def _close_forgotten(db, s: ClassSessionEntity, now) -> None:
    """沒按下課就離開的上課紀錄：用課表的下課時間結束（沒有課表就記 0 分鐘），不要一直拖到下一次上課才結束。"""
    c = db.get(ClassEntity, s.class_id) if s.class_id else None
    end = c.end_at if c and c.end_at and c.end_at > s.started_at else s.started_at
    s.ended_at = min(end, now)
    s.note = s.note or "（沒有按下課，系統用課表的下課時間結束）"


@guard.tool(mcp, roles=TEACHER, read_only=False, idempotent=True)
def end_class_session(session_id: str, ctx: Context, note: str = "") -> dict:
    """結束上課，記錄上課長度和老師備註。已經結束的再呼叫一次不會改時間。"""
    with guard.check(ctx) as actor, db_session() as db:
        s = db.get(ClassSessionEntity, session_id)
        if not s or s.teacher_id != actor.id:
            raise fail(NOT_FOUND, f"找不到上課紀錄 {session_id}")
        if not s.ended_at:
            s.ended_at, s.note = utcnow(), note
            db.commit()
        minutes = max(1, round((s.ended_at - s.started_at).total_seconds() / 60))
        return {"session": _session_out(s), "minutes": minutes, **meta("records")}


@guard.tool(mcp, roles=TEACHER)
def list_class_history(student_id: str, ctx: Context, limit: int = 30) -> dict:
    """這位學生上過的課（新的在前）：排過、已經開始的課，加上實際上課的時間和老師下課時寫的備忘錄。
    只列這位老師自己的課。"""
    with guard.check(ctx) as actor, db_session() as db:
        visible_subjects(db, actor, student_id)
        if not 1 <= limit <= 200:
            raise fail(INVALID_PARAMS, "limit 要在 1 到 200 之間")
        now = utcnow()
        classes = (db.query(ClassEntity)
                   .filter(ClassEntity.teacher_id == actor.id, ClassEntity.student_id == student_id,
                           ClassEntity.start_at <= now).all())
        sessions = (db.query(ClassSessionEntity)
                    .filter(ClassSessionEntity.teacher_id == actor.id, ClassSessionEntity.student_id == student_id)
                    .all())
        by_class: dict = {}
        for s in sessions:
            by_class.setdefault(s.class_id, []).append(s)

        def material(material_id):
            # 課程有指定教材就一起列出來（教材被刪掉了就只留說明）
            if not material_id:
                return None
            try:
                m = db.get(MaterialEntity, uuid.UUID(str(material_id)))
            except ValueError:
                m = None
            return {"id": str(material_id), "name": m.filename if m else "（教材已從教材庫刪除）",
                    "source": (m.source or "upload") if m else None}

        def minutes(s):
            return max(1, round((s.ended_at - s.started_at).total_seconds() / 60)) if s.ended_at else None

        items = []
        for c in classes:
            ss = sorted(by_class.pop(c.id, []), key=lambda s: s.started_at)
            items.append({"classId": c.id, "subject": c.subject, "title": c.title or c.subject, "mode": c.mode,
                          "start": iso(c.start_at), "end": iso(c.end_at), "held": bool(ss),
                          "minutes": sum(minutes(s) or 0 for s in ss) or None,
                          "note": "\n".join(s.note for s in ss if s.note), "material": material(c.material_id)})
        # 沒有排課、直接按「開始上課」的紀錄（或提早開始上的課）
        for s in (x for v in by_class.values() for x in v):
            c = db.get(ClassEntity, s.class_id) if s.class_id else None
            items.append({"classId": s.class_id, "subject": c.subject if c else "",
                          "title": (c.title or c.subject) if c else "臨時上課", "mode": "online",
                          "start": iso(s.started_at), "end": iso(s.ended_at or s.started_at), "held": True,
                          "minutes": minutes(s), "note": s.note or "", "material": material(c.material_id if c else None)})
        items.sort(key=lambda x: x["start"], reverse=True)
        return {"classes": items[:limit], "total": len(items), **meta("records", **PII)}


# ---------- Prompt（第 5 週：可重複使用的提示範本） ----------

@mcp.prompt()
def weekly_progress_report(student_name: str, performance_json: str) -> str:
    """把一位學生的成效（get_student_performance 的結果）整理成給老師看的週報。"""
    return (f"以下是 {student_name} 的學習成效資料（JSON）：\n{performance_json}\n\n"
            "請用繁體中文寫一段 5 行以內的週報給老師：平均分數、趨勢、最常錯的 2 個觀念、下週建議。"
            "只能使用資料裡的數字，不要自己推算或編造；資料筆數少（_meta.confidence 低）時要提醒老師。")


if __name__ == "__main__":
    from .seed import init_db
    init_db()
    mcp.run()  # stdio
