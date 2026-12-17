# ======================================================================
# 檔案：backend-py/mcp_servers/records_server.py
# 這是什麼：Learning Records MCP Server（學習紀錄）。學生名單、老師邀請學生、成績、上課紀錄、學生想問老師的問題。
# 誰會用到：三端都用 ── 老師端學生管理、星星助教（學生）、家長頁，還有 AI 助理
# 這個檔案的區塊（往下捲依序是）：
#   1. 輸出格式 _xxx_out()
#   2. 老師：學生名單、邀請學生
#   3. 學生：接受邀請、自己的基本資料、我的老師
#   4. 成績：高階摘要 get_student_performance vs 低階原始紀錄 list_attempts
#   5. 上課紀錄：開始上課／下課
#   6. 學生記給老師的問題（上課前一天才傳給老師）
#   7. 上課歷史
#   8. Prompt：週報範本
# 對應課程（PPT）：
#   【第 6 週 P24】高階工具 vs 低階工具
#   【第 6 週 P25】不確定性：_meta.confidence
#   【第 6 週 P20】隱私等級：成績類結果標 privacy_level = restricted_pii
#   【第 9 週 P20–P22】情境式授權：三端都用同一個 server，但每個人看到的資料不一樣
#   【第 9 週 P33】資料最小化：學生接受邀請前，老師看不到學生的姓名學校
#   【第 5 週 P14–P17】Prompt Provider：weekly_progress_report
# ======================================================================
"""Learning Records Server：學生資料、老師和學生的連結（邀請）、作業成績、上課紀錄。

三端都用這個 server，但看到的東西不一樣（第 9 週情境式授權）：
  - 老師：只看得到自己教的學生，而且只看得到自己教的科目（陳老師看不到林小明的數學成績）
  - 學生（星星助教）：只看得到自己的；也在這裡收邀請、看自己有哪些老師
  - 家長：只看得到自己孩子的成效
"""
import json
import threading
import time
import uuid
from datetime import datetime, timedelta
from typing import List, Optional

from mcp.server.mcpserver import Context, MCPServer

from models import (AssignmentEntity, AttemptEntity, ExamScoreEntity, ClassEntity, ClassSessionEntity, EnrollmentEntity, InviteEntity, MaterialEntity, StudentEntity,
                    StudentQuestionEntity, SubmissionEntity, TeacherEntity)

from .common import DUPLICATE_INVITE, FORBIDDEN, INVALID_PARAMS, NOT_FOUND, db_session, fail, iso, meta, to_taipei, utcnow
from .performance import attempts_of, summarize
from .seed import DEMO_FIRST
from .security import (PARENT, STUDENT, TEACHER, ToolGuard, my_student_ids, student_of, teacher_subjects,
                       visible_subjects)

mcp = MCPServer(
    "TeaTime Learning Records",
    instructions="學生資料和成績。想知道學生表現先用高階的 get_student_performance；需要每一次作業的細節才用 list_attempts。"
                 "要看好幾位學生（誰最需要注意、今天上課的學生要注意什麼）用 get_students_attention，一次就好。"
                 "student_id 不知道時先用 list_students 查。",
)
guard = ToolGuard("records")
# 【第 6 週 P20、第 9 週 P30】這類結果帶 privacy_level，client 看到就知道要小心處理（例如不要整段丟給外部服務）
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
                   parent={"name": s.parent_name or "家長", "lineLinked": bool(s.parent_line_linked),
                           "lineReal": bool(s.parent_line_user_id)})  # lineReal：真的綁了 LINE（不是示範資料）
    return out


# 【第 9 週 P33 資料最小化】還沒接受邀請：老師只看得到自己輸入的 Gmail
def _pending_out(inv: InviteEntity, teacher_name: str) -> dict:
    """還沒接受的邀請也列在學生名單裡，老師才知道在等誰。
    學生按「接受」之前，老師只看得到自己輸入的 Gmail，看不到學生的姓名、年級、學校（要學生同意才會出現）。"""
    return {"id": inv.id, "name": inv.student_account, "grade": "", "school": "",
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

# 【第 9 週 P20–P22】老師只拿得到「自己的」學生（my_student_ids），不是全部學生
@guard.tool(mcp, roles=TEACHER)
def list_students(ctx: Context) -> dict:
    """列出你教的學生（基本資料和你教的科目），也包含還在等回覆的邀請（link 是 pending／declined）。"""
    with guard.check(ctx) as actor, db_session() as db:
        ids = my_student_ids(db, actor.id)
        students = [_student_out(s, teacher_subjects(db, actor.id, s.id))
                    for s in db.query(StudentEntity).filter(StudentEntity.id.in_(ids)).order_by(StudentEntity.id)]
        # demo 的主角（王大同）排第一個，其他照學生 ID
        students.sort(key=lambda s: s["id"] != DEMO_FIRST)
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


# 寫入型 Tool：老師邀請學生（學生按接受後才建立師生關係＝學生同意）
@guard.tool(mcp, roles=TEACHER, read_only=False, idempotent=False)
def invite_student(student_account: str, ctx: Context, subjects: List[str] = [], parent_name: str = "") -> dict:
    """新增學生：用學生登入星星助教的 Gmail 寄邀請，學生在 APP 按「接受」後才會出現在你的學生名單。
    姓名、年級、學校不用填：用學生自己在星星助教填的資料。同一個帳號還有沒回覆的邀請時會失敗（-32013）。"""
    with guard.check(ctx) as actor, db_session() as db:
        account = student_account.strip().lower()
        if not account:
            raise fail(INVALID_PARAMS, "請填學生的 Gmail")
        if not subjects:
            raise fail(INVALID_PARAMS, "請至少選一個上課科目")
        dup = db.query(InviteEntity).filter(InviteEntity.teacher_id == actor.id, InviteEntity.status == "pending",
                                            InviteEntity.student_account == account).first()
        if dup:
            raise fail(DUPLICATE_INVITE, f"已經邀請過 {account}，還在等學生回覆", "請學生打開星星助教的信箱，按「接受」")
        inv = InviteEntity(id="inv" + uuid.uuid4().hex[:10], teacher_id=actor.id, student_account=account,
                           student_name="", grade="", school="", subjects=list(subjects),
                           parent_name=parent_name, status="pending")
        db.add(inv)
        db.commit()
        return {"invite": _invite_out(inv, _teacher_name(db, actor.id)), **meta("records")}


# 寫入型 Tool：改「你教這位學生的科目」和家長稱呼。還沒接受的邀請（inv 開頭）也能改，學生接受時就用新的科目
SUBJECT_CHOICES = ("數學", "國文", "英文", "社會", "自然")


@guard.tool(mcp, roles=TEACHER, read_only=False, idempotent=True)
def update_student(student_id: str, ctx: Context, subjects: Optional[List[str]] = None,
                   parent_name: Optional[str] = None) -> dict:
    """修改你教這位學生的科目（整份換掉，至少一科）或家長稱呼；不填的欄位不改。
    只會改「你」的科目，不影響其他老師。拿掉一科後，那一科以前的成績你就看不到了（資料不會刪）。"""
    with guard.check(ctx) as actor, db_session() as db:
        if subjects is not None:
            subjects = list(dict.fromkeys(s.strip() for s in subjects if s and s.strip()))
            if not subjects:
                raise fail(INVALID_PARAMS, "至少要留一個科目")
            bad = [s for s in subjects if s not in SUBJECT_CHOICES]
            if bad:
                raise fail(INVALID_PARAMS, f"不支援的科目：{'、'.join(bad)}", "可以選：" + "、".join(SUBJECT_CHOICES))
        if parent_name is not None:
            parent_name = parent_name.strip()[:50]
        name = _teacher_name(db, actor.id)

        if student_id.startswith("inv"):  # 還沒接受的邀請
            inv = db.get(InviteEntity, student_id)
            if not inv or inv.teacher_id != actor.id:
                raise fail(NOT_FOUND, f"找不到邀請 {student_id}")
            if inv.status == "accepted":
                raise fail(INVALID_PARAMS, "學生已經接受邀請了，請改用學生 ID", f"學生 ID：{inv.student_id}")
            if subjects is not None:
                inv.subjects = subjects
            if parent_name is not None:
                inv.parent_name = parent_name
            db.commit()
            return {"student": _pending_out(inv, name), **meta("records", **PII)}

        if student_id not in my_student_ids(db, actor.id):
            raise fail(NOT_FOUND, f"{student_id} 不是你的學生", "先用 list_students 查學生 ID")
        s = db.get(StudentEntity, student_id)
        if subjects is not None:
            have = {e.subject: e for e in db.query(EnrollmentEntity).filter(
                EnrollmentEntity.teacher_id == actor.id, EnrollmentEntity.student_id == student_id)}
            for sub, e in have.items():
                if sub not in subjects:
                    db.delete(e)
            db.add_all(EnrollmentEntity(teacher_id=actor.id, student_id=student_id, subject=sub)
                       for sub in subjects if sub not in have)
        if parent_name is not None:
            s.parent_name = parent_name or None
        db.commit()
        return {"student": _student_out(s, teacher_subjects(db, actor.id, student_id), full=True), **meta("records", **PII)}


# 寫入型 Tool：寄錯（Gmail 打錯、選錯科目）時收回邀請。只能收回自己寄的、學生還沒接受的
@guard.tool(mcp, roles=TEACHER, read_only=False, idempotent=False, destructive=True)
def cancel_invite(invite_id: str, ctx: Context) -> dict:
    """收回還沒被接受的邀請（寄錯 Gmail、選錯科目時用）。收回後學生的星星助教信箱也看不到這封邀請。
    學生已經接受的邀請不能收回。"""
    with guard.check(ctx) as actor, db_session() as db:
        inv = db.get(InviteEntity, invite_id)
        if not inv or inv.teacher_id != actor.id:
            raise fail(NOT_FOUND, f"找不到邀請 {invite_id}", "先用 list_students 看還在等回覆的邀請")
        if inv.status == "accepted":
            raise fail(INVALID_PARAMS, f"{inv.student_account} 已經接受邀請了，不能收回")
        out = _invite_out(inv, _teacher_name(db, actor.id))
        db.delete(inv)
        db.commit()
        return {"cancelled": out, **meta("records")}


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
                # 還沒在星星助教填過資料：先用 Gmail 當名字，星星助教會請學生補填姓名、年級、學校
                me = StudentEntity(id="s" + uuid.uuid4().hex[:8], name=inv.student_name or inv.student_account.split("@")[0],
                                   grade=inv.grade or None, school=inv.school or None, account=inv.student_account,
                                   parent_name=inv.parent_name)
                db.add(me)
            have = set(teacher_subjects(db, inv.teacher_id, me.id))
            db.add_all(EnrollmentEntity(teacher_id=inv.teacher_id, student_id=me.id, subject=sub)
                       for sub in (inv.subjects or []) if sub not in have)
            inv.student_id = me.id
        db.commit()
        return {"invite": _invite_out(inv, _teacher_name(db, inv.teacher_id)), "student_id": inv.student_id,
                **meta("records")}


# ---------- 學生自己的基本資料：第一次登入星星助教時填年級和學校 ----------

GRADES = ("國一", "國二", "國三")


def _profile_out(me: StudentEntity | None) -> dict | None:
    return {"studentId": me.id, "name": me.name, "grade": me.grade or "", "school": me.school or ""} if me else None


@guard.tool(mcp, roles=STUDENT)
def get_my_profile(ctx: Context) -> dict:
    """我的姓名、年級、學校。還沒填過（第一次登入、也還沒接受老師邀請）時 profile 是 null。"""
    with guard.check(ctx) as actor, db_session() as db:
        return {"profile": _profile_out(student_of(db, actor)), **meta("records", **PII)}


@guard.tool(mcp, roles=STUDENT, read_only=False, idempotent=True)
def update_my_profile(name: str, grade: str, school: str, ctx: Context) -> dict:
    """填寫或修改自己的姓名、年級和學校（老師看到的就是這些）。還沒有學生資料時會建立一筆，
    之後老師用同一個 Gmail 邀請，接受後就是這一筆。"""
    with guard.check(ctx) as actor, db_session() as db:
        grade, school, name = (grade or "").strip(), (school or "").strip(), (name or "").strip()
        if grade not in GRADES:
            raise fail(INVALID_PARAMS, f"年級要是 {'、'.join(GRADES)} 其中一個")
        if not name or len(name) > 50:
            raise fail(INVALID_PARAMS, "請填你的姓名（50 字以內）")
        if not school or len(school) > 100:
            raise fail(INVALID_PARAMS, "請填學校名稱（100 字以內）")
        me = student_of(db, actor)
        if not me:
            account = actor.accounts[0] if actor.accounts else actor.id
            me = StudentEntity(id="s" + uuid.uuid4().hex[:8], name=name, account=account)
            db.add(me)
        me.name, me.grade, me.school = name, grade, school
        db.commit()
        return {"profile": _profile_out(me), **meta("records", **PII)}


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

# 【第 6 週 P24 高階工具】一次回傳整理好的摘要，AI 不用自己算平均（自己算容易出錯＝幻覺來源）
# 【第 6 週 P25】_meta 帶 confidence 和 sample_size，資料少時 AI 要提醒老師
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
            "trendText": TREND_TEXT.get(summary["trend"], summary["trend"]),  # 給 AI 直接念（不然會說「趨勢是 flat」）
            **meta("records", confidence=confidence, sample_size=n, **PII)}


TREND_TEXT = {"up": "進步", "down": "退步", "flat": "持平", "unknown": "還沒有成績紀錄"}


def _attention(db, teacher_id: str, sid: str, now, today, classes: list) -> dict:
    """一位學生要注意的地方：哪些點要注意、分數多少都由程式算好，AI 只負責說給老師聽。"""
    s = db.get(StudentEntity, sid)
    subjects = teacher_subjects(db, teacher_id, sid)
    summary = summarize(attempts_of(db, sid, subjects))
    weak = [w["topic"] for w in summary["weakTopics"][:3]]
    last = summary["history"][-1] if summary["history"] else None
    # 課前問題：已經傳給老師（上課前一天）、而且是今天或之後的課的
    questions = []
    for q in (db.query(StudentQuestionEntity)
              .filter(StudentQuestionEntity.student_id == sid, StudentQuestionEntity.teacher_id == teacher_id)
              .order_by(StudentQuestionEntity.created_at)):
        c, at = _release(db, q)
        if c and at <= now and to_taipei(c.start_at).date() >= today:
            questions.append(q.text[:80])
    avg, trend = summary["average"], summary["trend"]
    points, score = [], 0
    if avg is None:
        points.append("還沒有成績紀錄")
    elif avg < 70:
        points.append(f"平均 {avg} 分" + ("，不到 60 分" if avg < 60 else ""))
        score += 3 if avg < 60 else 2
    if trend == "down":
        points.append("最近分數往下")
        score += 2
    if weak:
        points.append("最常錯：" + "、".join(weak))
        score += 1
    if questions:
        points.append(f"有 {len(questions)} 則課前問題")
        score += 1
    return {"studentId": sid, "name": s.name if s else sid, "subjects": subjects,
            "todayClasses": [{"time": f"{to_taipei(c.start_at):%H:%M}–{to_taipei(c.end_at):%H:%M}", "subject": c.subject,
                              "title": c.title or ""} for c in classes],
            "average": avg, "trend": trend, "trendText": TREND_TEXT.get(trend, trend), "weakTopics": weak,
            "lastScore": {"subject": last["subject"], "unit": last["unit"], "score": last["score"]} if last else None,
            "questions": questions[:3], "attention": points, "attentionScore": score}


# 【第 6 週 P24 高階工具】「誰最需要注意」「今天上課的學生要注意什麼」：一次整理好幾位學生。
#   以前 AI 要對每位學生各叫 2～3 個工具（十幾次呼叫、很慢，還會把名字當成 student_id），現在一次就好
@guard.tool(mcp, roles=TEACHER)
def get_students_attention(ctx: Context, today_only: bool = False) -> dict:
    """高階工具：一次列出學生要注意的地方（最常錯的觀念、成績趨勢、平均、課前問題），程式已經整理好 attention。
    問「誰最需要注意」「學生的狀況」用這個（已經照最需要注意排好）；
    問「今天上課的學生要注意什麼」填 today_only=true：只列今天有課的學生，照上課時間排，附上今天幾點上什麼課。
    不用再一位一位呼叫 get_student_performance。"""
    with guard.check(ctx) as actor, db_session() as db:
        now = utcnow()
        today = to_taipei(now).date()
        ids = my_student_ids(db, actor.id)
        by_student: dict = {}
        if today_only:
            day_start = datetime(today.year, today.month, today.day) - timedelta(hours=8)  # 台灣時間 0 點（存的是 UTC）
            for c in (db.query(ClassEntity)
                      .filter(ClassEntity.teacher_id == actor.id, ClassEntity.start_at >= day_start,
                              ClassEntity.start_at < day_start + timedelta(days=1))
                      .order_by(ClassEntity.start_at)):
                if c.student_id in ids:
                    by_student.setdefault(c.student_id, []).append(c)
            ids = list(by_student)  # 照上課時間
        students = [_attention(db, actor.id, sid, now, today, by_student.get(sid, [])) for sid in ids]
    if not today_only:
        students.sort(key=lambda x: (-x["attentionScore"], x["average"] if x["average"] is not None else 101))
    if today_only:
        summary = (f"今天（{today.month}/{today.day}）有 {len(students)} 位學生上課：" +
                   "、".join(f"{x['name']}（{x['todayClasses'][0]['time']} {x['todayClasses'][0]['subject']}）" for x in students)
                   if students else f"今天（{today.month}/{today.day}）沒有課")
    else:
        top = [x["name"] for x in students if x["attentionScore"] >= 3][:3]
        summary = f"共 {len(students)} 位學生" + (f"，最需要注意：{'、'.join(top)}" if top else "，目前沒有特別需要注意的")
    return {"todayOnly": today_only, "summary": summary, "students": students,
            **meta("records", total=len(students), **PII)}


# 【第 6 週 P24 低階工具】原始紀錄，需要細節時才用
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


# 星星助教交卷後寫回成績。分數是程式對答案算的，不讓 AI 算（避免 AI 改分數）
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
            "endedAt": iso(s.ended_at), "note": s.note or "", "report": s.report or None}


# 【第 6 週 P6 韌性、冪等（idempotent）】重複呼叫不會多一筆：網路重送、React 開發模式跑兩次都安全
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


# 下課後的課堂回報：老師點選專心程度、理解程度…，加上預定／實際進度和備註，存進這堂課的上課紀錄。
# 給家長的訊息另外用 notify/send_class_report 傳（要核准）；這裡只存紀錄，不傳任何東西。
REPORT_LEVELS = {"focus", "understanding", "homework"}
REPORT_TEXTS = {"planned": 600, "actual": 600, "note": 1000, "next": 600, "message": 2000}


@guard.tool(mcp, roles=TEACHER, read_only=False, idempotent=True)
def save_class_report(session_id: str, report: dict, ctx: Context) -> dict:
    """存下課後的課堂回報（整份覆蓋）。report：focus（專心程度）、understanding（理解程度）、homework（上次作業）
    都是老師選的短句；planned（預定進度）、actual（實際進度）、note（今天的狀況）、next（下次／回家要做的）、
    message（要給家長的訊息草稿）。只存紀錄，不會傳給家長。"""
    with guard.check(ctx) as actor, db_session() as db:
        s = db.get(ClassSessionEntity, session_id)
        if not s or s.teacher_id != actor.id:
            raise fail(NOT_FOUND, f"找不到上課紀錄 {session_id}")
        if not isinstance(report, dict):
            raise fail(INVALID_PARAMS, "report 要是物件")
        clean = {k: str(report.get(k) or "").strip()[:40] for k in REPORT_LEVELS}
        clean.update({k: str(report.get(k) or "").strip()[:n] for k, n in REPORT_TEXTS.items()})
        old = s.report or {}
        if old.get("sentAt"):
            clean["sentAt"] = old["sentAt"]  # 已經傳給家長的時間保留（傳的時候由 notify 記）
        clean["savedAt"] = iso(utcnow())
        s.report = clean
        db.commit()
        return {"session": _session_out(s), **meta("records")}


# ---------- 下堂課要問的問題：學生隨時記，上課前一天才一起傳給老師 ----------

RELEASE_BEFORE = timedelta(hours=24)
MAX_QUESTION = 500


def _next_class(db, teacher_id: str, student_id: str, after):
    return (db.query(ClassEntity)
            .filter(ClassEntity.teacher_id == teacher_id, ClassEntity.student_id == student_id, ClassEntity.start_at > after)
            .order_by(ClassEntity.start_at).first())


def _release(db, q: StudentQuestionEntity):
    """這個問題要在哪堂課前傳給老師：問完之後的下一堂課，開課前 24 小時。還沒排下一堂課就回傳 (None, None)。"""
    c = _next_class(db, q.teacher_id, q.student_id, q.created_at)
    return (c, c.start_at - RELEASE_BEFORE) if c else (None, None)


def _my_teacher(db, actor, teacher_id: str) -> StudentEntity:
    me = student_of(db, actor)
    if not me or not teacher_subjects(db, teacher_id, me.id):
        raise fail(NOT_FOUND, f"你沒有老師 {teacher_id} 的課", "先用 list_my_teachers 看你的老師")
    return me


# 學生端寫入：記下想問老師的問題（上課前 24 小時才讓老師看到）
@guard.tool(mcp, roles=STUDENT, read_only=False, idempotent=False)
def save_question_for_teacher(teacher_id: str, text: str, ctx: Context) -> dict:
    """學生記下下堂課要問老師的問題。不會馬上傳給老師：上課前一天（開課前 24 小時）才一起出現在老師那邊。"""
    with guard.check(ctx) as actor, db_session() as db:
        me = _my_teacher(db, actor, teacher_id)
        text = (text or "").strip()
        if not text:
            raise fail(INVALID_PARAMS, "問題不能是空的")
        if len(text) > MAX_QUESTION:
            raise fail(INVALID_PARAMS, f"一則問題最多 {MAX_QUESTION} 字", "可以分成幾則送出")
        q = StudentQuestionEntity(id="q" + uuid.uuid4().hex[:12], student_id=me.id, teacher_id=teacher_id,
                                  text=text, created_at=utcnow())
        db.add(q)
        db.commit()
        c, at = _release(db, q)
        return {"question": {"id": q.id, "text": q.text, "askedAt": iso(q.created_at), "sent": bool(at and at <= utcnow()),
                             "sendAt": iso(at) if at else None}, **meta("records")}


@guard.tool(mcp, roles=STUDENT)
def list_my_questions_for_teacher(teacher_id: str, ctx: Context) -> dict:
    """我記給這位老師的所有問題（舊的在前），每則附上傳給老師了沒、什麼時候會傳。"""
    with guard.check(ctx) as actor, db_session() as db:
        me = _my_teacher(db, actor, teacher_id)
        now = utcnow()
        rows = (db.query(StudentQuestionEntity)
                .filter(StudentQuestionEntity.student_id == me.id, StudentQuestionEntity.teacher_id == teacher_id)
                .order_by(StudentQuestionEntity.created_at).all())
        out = []
        for q in rows:
            c, at = _release(db, q)
            out.append({"id": q.id, "text": q.text, "askedAt": iso(q.created_at), "sent": bool(at and at <= now),
                        "sendAt": iso(at) if at else None, "forClass": iso(c.start_at) if c else None})
        nxt = _next_class(db, teacher_id, me.id, now)
        return {"teacherName": _teacher_name(db, teacher_id), "questions": out,
                "nextClass": {"start": iso(nxt.start_at), "subject": nxt.subject, "sendAt": iso(max(nxt.start_at - RELEASE_BEFORE, now))} if nxt else None,
                **meta("records")}


# 老師端讀取：只看得到「已經到了上課前一天」的問題，而且只看自己學生的
@guard.tool(mcp, roles=TEACHER)
def list_student_questions(student_id: str, ctx: Context) -> dict:
    """學生記下來要問我的問題，依「哪一堂課前傳來的」分組（新的在前）。只會看到已經到了上課前一天的問題。"""
    with guard.check(ctx) as actor, db_session() as db:
        visible_subjects(db, actor, student_id)
        now = utcnow()
        rows = (db.query(StudentQuestionEntity)
                .filter(StudentQuestionEntity.student_id == student_id, StudentQuestionEntity.teacher_id == actor.id)
                .order_by(StudentQuestionEntity.created_at).all())
        groups: dict = {}
        for q in rows:
            c, at = _release(db, q)
            if not at or at > now:
                continue  # 還沒到上課前一天：老師完全看不到
            g = groups.setdefault(c.id, {"classId": c.id, "start": iso(c.start_at), "subject": c.subject, "title": c.title or "",
                                         "sentAt": iso(at), "questions": []})
            g["questions"].append({"id": q.id, "text": q.text, "askedAt": iso(q.created_at)})
        batches = sorted(groups.values(), key=lambda g: g["start"], reverse=True)
        return {"batches": batches, **meta("records", **PII)}


# 上課歷史：排過的課＋實際上課時間＋老師的備忘錄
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
                          "note": "\n".join(s.note for s in ss if s.note), "material": material(c.material_id),
                          "report": next((s.report for s in reversed(ss) if s.report), None)})
        # 沒有排課、直接按「開始上課」的紀錄（或提早開始上的課）
        for s in (x for v in by_class.values() for x in v):
            c = db.get(ClassEntity, s.class_id) if s.class_id else None
            items.append({"classId": s.class_id, "subject": c.subject if c else "",
                          "title": (c.title or c.subject) if c else "臨時上課", "mode": "online",
                          "start": iso(s.started_at), "end": iso(s.ended_at or s.started_at), "held": True,
                          "minutes": minutes(s), "note": s.note or "", "material": material(c.material_id if c else None),
                          "report": s.report or None})
        items.sort(key=lambda x: x["start"], reverse=True)
        return {"classes": items[:limit], "total": len(items), **meta("records", **PII)}


# ---------- AI 成效分析（學生頁「學習進度・AI 成效分析」） ----------
# 以前是問 AI 助理，它只會呼叫 get_student_performance、把頁面上已經有的數字再念一遍。
# 現在由程式把「常錯觀念、學生自己記下的問題、課堂回報、作業錯題和跟星星助教的對話」整理好，
# 一次交給 AI（先用 Gemini）串起來：找出卡住的真正原因、下次上課怎麼教、跟家長怎麼說。

ANALYZE_SYSTEM = """你是有經驗的國中家教老師的助教，幫老師看一位學生的學習資料，寫下次上課用得到的分析。
老師的頁面上已經有平均分數、趨勢、每個觀念錯幾次，不要再重複這些數字，也不要說「需要多練習」「觀念不夠清楚」這種空話。
一定要把不同來源的資料串起來：學生自己問的問題、課堂回報、作業錯的題目和他跟助教的對話，找出這幾個錯誤背後的共同原因。
每一點都要引用資料裡的具體內容當證據（例如他問的原話、課堂回報寫的狀況、作業哪一題選了什麼）。
「成績和上課表現」寫兩句，要解讀，不是抄數字：
第一句講成績：學校段考的走勢（例如數學 62→75），再點出作業分數最低的那一次是哪個單元、為什麼掉（對照那次錯的觀念）；
第二句講上課表現：專心程度、理解程度有沒有變化，和分數有沒有關係，哪一科比較需要注意。不同科目的分數不要混在一起講。
資料裡沒有的事不要編。只寫下面五段，標題照抄，每段 1～2 句，繁體中文，不要用 Markdown 粗體或井字號：
成績和上課表現：
卡住的真正原因：
證據：
下次上課這樣教：
可以跟家長說："""


def _student_brief(db, teacher_id: str, student_id: str, subjects: list) -> tuple[str, dict]:
    """把這位學生的資料整理成給 AI 看的文字（只有這位老師自己的資料）。回傳 (文字, 各來源筆數)。"""
    s = db.get(StudentEntity, student_id)
    perf = summarize(attempts_of(db, student_id, subjects))
    lines = [f"學生：{s.name}（{s.grade or ''}），這位老師教的科目：{'、'.join(subjects)}"]
    weak = "、".join(f"{w['topic']}（錯 {w['count']} 次）" for w in perf["weakTopics"][:4])
    lines.append(f"【最常錯的觀念】{weak or '沒有紀錄'}；平均 {perf['average']} 分，趨勢：{TREND_TEXT.get(perf['trend'], perf['trend'])}")
    scores = [f"{to_taipei(datetime.fromisoformat(h['date'].rstrip('Z'))):%m/%d} {h['subject']} {h['unit']} {h['score']} 分"
              + (f"（錯：{'、'.join(h['wrongTopics'])}）" if h["wrongTopics"] else "")
              for h in sorted(perf["history"], key=lambda h: h["date"])[-8:]] if perf["history"] else []
    lines.append("【每次作業的分數，舊到新】" + ("；".join(scores) if scores else "沒有"))
    exams = (db.query(ExamScoreEntity).filter(ExamScoreEntity.student_id == student_id, ExamScoreEntity.subject.in_(subjects))
             .order_by(ExamScoreEntity.exam_date).all())
    lines.append("【學校段考／模考，舊到新】" + ("；".join(f"{e.exam_date} {e.exam_name} {e.subject} {e.score}/{e.full_score}"
                                                     for e in exams) if exams else "沒有"))

    now = utcnow()
    asked = []
    for q in (db.query(StudentQuestionEntity)
              .filter(StudentQuestionEntity.student_id == student_id, StudentQuestionEntity.teacher_id == teacher_id)
              .order_by(StudentQuestionEntity.created_at.desc()).limit(8)):
        _, at = _release(db, q)
        if at and at <= now:   # 和 list_student_questions 一樣：還沒到上課前一天的問題老師看不到
            asked.append(f"「{q.text}」")
    lines.append("【他記下來要問老師的問題】" + ("；".join(asked) if asked else "沒有"))

    sessions = (db.query(ClassSessionEntity)
                .filter(ClassSessionEntity.teacher_id == teacher_id, ClassSessionEntity.student_id == student_id)
                .order_by(ClassSessionEntity.started_at.desc()).limit(8).all())
    notes = []
    for x in sessions:
        c = db.get(ClassEntity, x.class_id) if x.class_id else None
        r = x.report or {}
        text = r.get("note") or x.note or ""
        if text:
            actual = r.get("actual") if r.get("actual") and r.get("actual") != r.get("planned") else ""
            notes.append(f"{to_taipei(x.started_at):%m/%d} {c.subject + ' ' + (c.title or '') if c else '上課'}："
                         f"{text}（專心：{r.get('focus', '—')}；理解：{r.get('understanding', '—')}；上次作業：{r.get('homework', '—')}"
                         + (f"；實際上了：{actual}" if actual else "") + "）")
    lines.append("【最近的上課表現（課堂回報，新到舊）】" + ("\n".join(notes) if notes else "沒有"))

    work = []
    rows = (db.query(AssignmentEntity)
            .filter(AssignmentEntity.teacher_id == teacher_id, AssignmentEntity.student_id == student_id)
            .order_by(AssignmentEntity.start_ms.desc()).limit(4).all())
    for a in rows:
        d = a.data or {}
        sub = db.get(SubmissionEntity, a.id)
        if not sub:
            work.append(f"{d.get('title', '作業')}：還沒寫")
            continue
        sd = sub.data or {}
        qs, res = d.get("questions") or [], sd.get("results") or []
        wrong = []
        for i, r in enumerate(res):
            if r and not r.get("correct") and i < len(qs):
                q = qs[i]
                opts = q.get("options") or []
                given = r.get("given")
                if isinstance(r.get("chosen"), int) and r["chosen"] < len(opts):
                    given = opts[r["chosen"]]
                right = opts[q["answer"]] if isinstance(q.get("answer"), int) and 0 <= q["answer"] < len(opts) \
                    else "、".join(q.get("accept") or [])
                wrong.append(f"第 {i + 1} 題「{q.get('q', '')[:60]}」他答「{given}」，正確是「{right}」")
        said = [m.get("text", "")[:80] for m in (sd.get("chat") or []) if m.get("role") in ("user", "student")][:4]
        work.append(f"{d.get('title', '作業')}：答對 {sd.get('score', '?')}/{len(qs)} 題"
                    + (("；錯的題目：" + "；".join(wrong)) if wrong else "")
                    + (("；他跟星星助教說：" + " / ".join(f"「{t}」" for t in said)) if said else ""))
    lines.append("【星星助教的作業】" + ("\n".join(work) if work else "沒有"))
    return "\n".join(lines), {"questions": len(asked), "reports": len(notes), "assignments": len(work),
                              "weakTopics": len(perf["weakTopics"]), "scores": len(scores), "exams": len(exams)}


@guard.tool(mcp, roles=TEACHER)
def analyze_student(student_id: str, ctx: Context) -> dict:
    """AI 成效分析：把這位學生的作業分數、學校段考、上課表現（專心、理解、作業完成）、常錯觀念、
    記下來要問的問題、作業錯題和助教對話串起來，寫出成績和上課表現的解讀、卡住的真正原因、證據、
    下次上課怎麼教、可以跟家長說的話。只讀資料，不會傳訊息或改資料。
    回傳的 sources 是每種資料用了幾筆；provider 是哪個 AI 寫的。"""
    from services.ai_service import AIService
    with guard.check(ctx) as actor, db_session() as db:
        subjects = visible_subjects(db, actor, student_id)
        if not db.get(StudentEntity, student_id):
            raise fail(NOT_FOUND, f"找不到學生 {student_id}", "先呼叫 list_students 取得正確的 student_id")
        brief, sources = _student_brief(db, actor.id, student_id, subjects)
    ai = AIService()
    text = ai._complete(ANALYZE_SYSTEM, brief + "\n\n請照格式寫分析。", None, max_tokens=2048, temperature=0.3,
                        timeout=60, prefer="gemini")
    if not text:
        raise fail(INVALID_PARAMS, f"AI 這次沒有回應：{ai.last_error or '原因不明'}",
                   "等一兩分鐘再按一次「重新分析」；健康檢查頁可以看 AI 額度還剩多少")
    text = text.replace("**", "").replace("##", "").strip()
    return {"student_id": student_id, "text": text, "provider": ai.last_provider, "sources": sources,
            "at": iso(utcnow()), **meta("records", **PII)}


# ---------- Prompt（第 5 週：可重複使用的提示範本） ----------

# ---------- 課後作業：老師發布、星星助教接收和交卷 ----------
# 以前作業只存在老師瀏覽器的 localStorage，學生用自己的手機就收不到；現在存在資料庫，三端都從這裡拿

MAX_ASSIGNMENT_BYTES = 2_000_000  # 一份作業（含教材全文）的大小上限，避免塞爆資料庫


def _now_ms() -> int:
    # 不用 utcnow().timestamp()：utcnow 沒有時區，timestamp() 會把它當台灣時間，差 8 小時
    return int(time.time() * 1000)


def _assignment_out(a: AssignmentEntity) -> dict:
    # 以資料表的欄位為準（id、學生、時間），其他內容照前端存的格式還回去
    return {**(a.data or {}), "id": a.id, "studentId": a.student_id, "teacherId": a.teacher_id,
            "subject": a.subject, "title": a.title, "start": a.start_ms, "end": a.end_ms}


def _submission_out(s: SubmissionEntity) -> dict:
    return {**(s.data or {}), "assignmentId": s.assignment_id}


# 寫入型 Tool：老師發布（或修改還沒開始的）作業。題目和教學方式老師都看過、改過才會呼叫（human-in-the-loop）
@guard.tool(mcp, roles=TEACHER, read_only=False, idempotent=True)
def publish_assignment(assignment: dict, ctx: Context) -> dict:
    """發布作業給一位學生（自己的學生）。assignment 要有 id、studentId、subject、title、start、end（毫秒時間戳）、
    questions、plans。同一個 id 再呼叫一次＝修改，但作業開始後就不能改。"""
    with guard.check(ctx) as actor, db_session() as db:
        aid = str(assignment.get("id") or "").strip()
        sid = str(assignment.get("studentId") or "").strip()
        if not aid or not sid:
            raise fail(INVALID_PARAMS, "作業缺少 id 或 studentId")
        if sid not in my_student_ids(db, actor.id):
            raise fail(FORBIDDEN, f"{sid} 不是你的學生", "先用 list_students 查學生 ID")
        try:
            start, end = int(assignment.get("start")), int(assignment.get("end"))
        except (TypeError, ValueError):
            raise fail(INVALID_PARAMS, "start、end 要是毫秒時間戳")
        if end <= start:
            raise fail(INVALID_PARAMS, "結束時間要晚於開始時間")
        if not assignment.get("questions"):
            raise fail(INVALID_PARAMS, "作業還沒有題目")
        mine = teacher_subjects(db, actor.id, sid)
        if assignment.get("subject") not in mine:  # 陳老師只教林小明英文，就不能發數學作業給他
            raise fail(FORBIDDEN, f"你沒有教這位學生「{assignment.get('subject')}」", "你教這位學生的科目：" + "、".join(mine))
        if len(json.dumps(assignment, ensure_ascii=False).encode()) > MAX_ASSIGNMENT_BYTES:
            raise fail(INVALID_PARAMS, "作業太大了（教材太長），請縮短教材再發布")
        row = db.get(AssignmentEntity, aid)
        if row:
            if row.teacher_id != actor.id:
                raise fail(FORBIDDEN, f"作業 {aid} 不是你發布的")
            if row.start_ms <= _now_ms():
                raise fail(INVALID_PARAMS, "這份作業已經開始，不能再修改")
        else:
            row = AssignmentEntity(id=aid, teacher_id=actor.id)
            db.add(row)
        row.student_id, row.start_ms, row.end_ms = sid, start, end
        row.subject = str(assignment.get("subject") or "")[:50]
        row.title = str(assignment.get("title") or f"{row.subject} 課後練習")[:200]
        row.data = assignment
        db.commit()
        return {"assignment": _assignment_out(row), **meta("records")}


@guard.tool(mcp, roles=TEACHER, read_only=False, idempotent=False, destructive=True)
def delete_assignment(assignment_id: str, ctx: Context) -> dict:
    """刪除還沒開始的作業（學生還看不到題目）。已經開始的不能刪。"""
    with guard.check(ctx) as actor, db_session() as db:
        row = db.get(AssignmentEntity, assignment_id)
        if not row or row.teacher_id != actor.id:
            raise fail(NOT_FOUND, f"找不到作業 {assignment_id}", "先用 list_assignments 查")
        if row.start_ms <= _now_ms():
            raise fail(INVALID_PARAMS, "這份作業已經開始，不能刪除")
        db.delete(row)
        db.commit()
        return {"deleted": assignment_id, **meta("records")}


# 老師看自己發的作業；學生（星星助教）看發給自己的。交卷紀錄一起回傳
@guard.tool(mcp, roles=TEACHER + STUDENT)
def list_assignments(ctx: Context, student_id: Optional[str] = None) -> dict:
    """老師：自己發布的作業（可以只看一位學生）；學生：發給自己的作業。submissions 是學生寫作業的紀錄。"""
    with guard.check(ctx) as actor, db_session() as db:
        q = db.query(AssignmentEntity)
        if actor.role == "teacher":
            q = q.filter(AssignmentEntity.teacher_id == actor.id)
            if student_id:
                q = q.filter(AssignmentEntity.student_id == student_id)
        else:
            me = student_of(db, actor)
            if not me:
                return {"assignments": [], "submissions": [], **meta("records")}
            q = q.filter(AssignmentEntity.student_id == me.id)
        rows = q.order_by(AssignmentEntity.start_ms.desc()).all()
        ids = [r.id for r in rows]
        subs = db.query(SubmissionEntity).filter(SubmissionEntity.assignment_id.in_(ids)).all() if ids else []
        return {"assignments": [_assignment_out(r) for r in rows], "submissions": [_submission_out(s) for s in subs],
                **meta("records", total=len(rows), **PII)}


# 寫入型 Tool：星星助教存寫作業的進度（交卷、錯題對話、完成）。分數是 APP 用程式對答案算的
@guard.tool(mcp, roles=STUDENT, read_only=False, idempotent=True)
def save_submission(assignment_id: str, submission: dict, ctx: Context) -> dict:
    """存學生寫這份作業的紀錄（整份覆蓋）。只能存發給自己、已經開始的作業。"""
    with guard.check(ctx) as actor, db_session() as db:
        me = student_of(db, actor)
        row = db.get(AssignmentEntity, assignment_id)
        if not me or not row or row.student_id != me.id:
            raise fail(NOT_FOUND, f"找不到作業 {assignment_id}", "先用 list_assignments 查")
        if row.start_ms > _now_ms():
            raise fail(INVALID_PARAMS, "這份作業還沒開始")
        if len(json.dumps(submission, ensure_ascii=False).encode()) > MAX_ASSIGNMENT_BYTES:
            raise fail(INVALID_PARAMS, "紀錄太大了")
        sub = db.get(SubmissionEntity, assignment_id)
        if not sub:
            sub = SubmissionEntity(assignment_id=assignment_id, student_id=me.id)
            db.add(sub)
        sub.data = {**submission, "assignmentId": assignment_id}
        db.commit()
        return {"submission": _submission_out(sub), **meta("records")}


# ---------- 學校段考、模考成績：老師登記，三端都看得到「進步了多少」 ----------

EXAM_TYPES = ("段考", "模考")


def _exam_out(e: ExamScoreEntity) -> dict:
    return {"id": e.id, "studentId": e.student_id, "examType": e.exam_type, "examName": e.exam_name,
            "subject": e.subject, "score": e.score, "fullScore": e.full_score,
            "percent": round(e.score * 100 / e.full_score, 1), "date": e.exam_date, "teacherId": e.teacher_id}


def _exam_progress(rows: list[dict]) -> list[dict]:
    """每一科：最近一次、和上一次比、和第一次比、最高分。用換算成百分制的分數比，滿分不同（例如模考 120 分）也能比。
    數字都是程式算的，不讓 AI 算。"""
    out = []
    for sub in dict.fromkeys(r["subject"] for r in rows):
        hist = sorted((r for r in rows if r["subject"] == sub), key=lambda r: (r["date"], r["id"]))
        last, prev, first = hist[-1], (hist[-2] if len(hist) > 1 else None), hist[0]
        change = round(last["percent"] - prev["percent"], 1) if prev else None
        out.append({"subject": sub, "count": len(hist), "latest": last, "previous": prev,
                    "change": change, "sinceFirst": round(last["percent"] - first["percent"], 1) if len(hist) > 1 else None,
                    "best": max(r["percent"] for r in hist),
                    "trend": "unknown" if change is None else "up" if change >= 3 else "down" if change <= -3 else "flat"})
    return out


# 寫入型 Tool：老師登記一次考試一科的成績
@guard.tool(mcp, roles=TEACHER, read_only=False, idempotent=False)
def record_exam_score(student_id: str, subject: str, exam_type: str, exam_name: str, score: int, exam_date: str,
                      ctx: Context, full_score: int = 100) -> dict:
    """登記學校段考或模考的一科成績。exam_type 是「段考」或「模考」，exam_name 例如「國一上 第一次段考」，
    exam_date 是考試日期 YYYY-MM-DD。只能登記你教這位學生的科目。"""
    with guard.check(ctx) as actor, db_session() as db:
        mine = visible_subjects(db, actor, student_id)
        if subject not in mine:
            raise fail(FORBIDDEN, f"你沒有教這位學生「{subject}」", "你教這位學生的科目：" + "、".join(mine))
        if exam_type not in EXAM_TYPES:
            raise fail(INVALID_PARAMS, "exam_type 要是「段考」或「模考」")
        exam_name = exam_name.strip()[:60]
        if not exam_name:
            raise fail(INVALID_PARAMS, "請填考試名稱，例如「第一次段考」")
        if not 1 <= full_score <= 1000 or not 0 <= score <= full_score:
            raise fail(INVALID_PARAMS, f"分數要在 0 到滿分 {full_score} 之間")
        try:
            day = datetime.strptime(exam_date, "%Y-%m-%d").date()
        except ValueError:
            raise fail(INVALID_PARAMS, "exam_date 要是 YYYY-MM-DD，例如 2026-10-15")
        if day > (utcnow() + timedelta(days=1)).date():
            raise fail(INVALID_PARAMS, "考試日期不能在未來")
        dup = db.query(ExamScoreEntity).filter(ExamScoreEntity.student_id == student_id, ExamScoreEntity.subject == subject,
                                               ExamScoreEntity.exam_name == exam_name).first()
        if dup:
            raise fail(INVALID_PARAMS, f"「{exam_name}」的{subject}已經登記過了（{dup.score} 分）", "登記錯了請先刪掉再登記")
        e = ExamScoreEntity(student_id=student_id, teacher_id=actor.id, exam_type=exam_type, exam_name=exam_name,
                            subject=subject, score=score, full_score=full_score, exam_date=day.isoformat())
        db.add(e)
        db.commit()
        return {"score": _exam_out(e), **meta("records", **PII)}


@guard.tool(mcp, roles=TEACHER, read_only=False, idempotent=False, destructive=True)
def delete_exam_score(score_id: int, ctx: Context) -> dict:
    """刪掉登記錯的段考／模考成績（只能刪自己登記的）。"""
    with guard.check(ctx) as actor, db_session() as db:
        e = db.get(ExamScoreEntity, score_id)
        if not e or e.teacher_id != actor.id:
            raise fail(NOT_FOUND, f"找不到你登記的成績 {score_id}")
        db.delete(e)
        db.commit()
        return {"deleted": score_id, **meta("records")}


# 高階工具：段考／模考成績＋每一科進步多少。老師只看得到自己教的科目；學生、家長看全部
@guard.tool(mcp, roles=TEACHER + STUDENT + PARENT)
def get_exam_progress(ctx: Context, student_id: Optional[str] = None) -> dict:
    """學校段考、模考成績和每一科的進步：latest 最近一次、change 和上一次比（百分制，正數是進步）、
    sinceFirst 和第一次比、trend（up/down/flat，差 3 分以上才算）。scores 是每一筆成績（舊的在前）。"""
    with guard.check(ctx) as actor, db_session() as db:
        student_id = _resolve(db, actor, student_id)
        subjects = visible_subjects(db, actor, student_id)
        q = db.query(ExamScoreEntity).filter(ExamScoreEntity.student_id == student_id)
        if subjects is not None:
            q = q.filter(ExamScoreEntity.subject.in_(subjects))
        rows = [_exam_out(e) for e in q.order_by(ExamScoreEntity.exam_date, ExamScoreEntity.id)]
    return {"student_id": student_id, "scores": rows, "subjects": _exam_progress(rows),
            **meta("records", sample_size=len(rows), **PII)}


# 【第 5 週 P14–P17 Prompt Provider】可重複使用的提示範本（prompts/list、prompts/get 拿得到）。
# 範本裡就寫好「只能用資料裡的數字」，從源頭減少幻覺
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
