# ======================================================================
# 檔案：backend-py/mcp_servers/calendar_server.py
# 這是什麼：Calendar MCP Server（行事曆）。排課、查課表、上課提醒。
# 誰會用到：老師端行事曆／學生管理（CalendarView、StudentsView）、星星助教首頁和行事曆、AI 助理
# 提供的能力：
#   Tools    ：list_classes（查課）、create_class（排課，要核准）、get_upcoming_reminders（上課提醒）
#   Resource ：calendar://week/{teacher_id}（某位老師這週的課表）
# 對應課程（PPT）：
#   【第 5 週 P7–P13】Server 的兩種能力：Tool（做事）和 Resource（讀資料，用 URI 定位）
#   【第 6 週 P38–P44】MCP SDK v2 高階寫法：用 decorator 註冊工具，schema 從型別自動產生
#   【第 9 週 P20–P22】情境式授權：老師只看自己的課，學生／家長只看那位學生的課
#   【第 6 週 P7】錯誤回應：時間衝突回 -32010，並告訴 AI 先查空檔
# ======================================================================
"""Calendar Server：排課、查課表、上課提醒。老師端行事曆和星星助教 APP 讀的是同一份課表。

（檔名不叫 calendar.py，是為了不要蓋掉 Python 內建的 calendar 模組。）

時間：參數和回傳都用 ISO 8601（可以帶時區，例如 2026-12-03T19:00:00+08:00），資料庫存 UTC。
誰看得到哪些課：老師看自己開的課；學生和家長只看得到那位學生的課（所有老師的都看得到）。
"""
import re
import uuid
from datetime import datetime, timedelta
from typing import Literal, Optional

from mcp.server.mcpserver import Context, MCPServer
from sqlalchemy import false

from models import (AttemptEntity, ClassEntity, ClassPrepEntity, ClassSessionEntity, MaterialEntity, StudentEntity,
                    TeacherEntity)

from .common import (INVALID_PARAMS, NOT_FOUND, SAME_DAY_CLASS, TAIPEI, TIME_CONFLICT, db_session, fail, iso, load_material, meta, parse_time, to_taipei, utcnow)
from .security import PARENT, STUDENT, TEACHER, ToolGuard, student_of, visible_subjects

# 【第 6 週 P44】建立 MCP Server。instructions 會在連線（initialize）時交給 client，告訴 AI 這些工具該怎麼搭配使用
mcp = MCPServer(
    "TeaTime Calendar",
    instructions="查課表用 list_classes；排課前先用 list_classes 看那段時間有沒有空，再用 create_class（需要老師核准）。"
                 "星星助教 APP 用 get_upcoming_reminders 做上課提醒。",
)
guard = ToolGuard("calendar")


def _out(c: ClassEntity, names: dict, mats: Optional[dict] = None, teacher: bool = False) -> dict:
    # 欄位名稱和前端一樣（camelCase）
    m = (mats or {}).get(c.material_id)
    s, e = to_taipei(c.start_at), to_taipei(c.end_at)
    out = {"id": c.id, "studentId": c.student_id, "studentName": names.get(c.student_id),
           "teacherId": c.teacher_id, "teacherName": names.get(c.teacher_id), "subject": c.subject,
           "title": c.title or c.subject, "start": iso(c.start_at), "end": iso(c.end_at),
           # start/end 是 UTC；給人（和 AI）看的台灣時間另外寫一份，AI 才不會把 09:00Z 當成早上九點
           "timeTaipei": f"{s.month}/{s.day}（{'一二三四五六日'[s.weekday()]}）{s:%H:%M}–{e:%H:%M}", "mode": c.mode,
           "materialId": c.material_id, "materialTitle": m.filename if m else None, "location": c.location,
           "noMaterial": bool(c.no_material) and not c.material_id,
           "isNew": c.student_seen is False}  # 學生還沒看過的新課（星星助教首頁會通知）
    # 雲端教材的連結只給老師（是老師自己雲端的檔案）
    if teacher and m is not None and m.source == "drive" and m.drive_file_id:
        out["materialLink"] = f"https://drive.google.com/file/d/{m.drive_file_id}/view"
    return out


def _names(db) -> dict:
    return {**{s.id: s.name for s in db.query(StudentEntity)}, **{t.id: t.name for t in db.query(TeacherEntity)}}


def _materials(db, rows) -> dict:
    """這些課用到的教材（material_id → 教材），用來顯示教材名稱"""
    ids = set()
    for c in rows:
        try:
            ids.add(uuid.UUID(str(c.material_id)))
        except ValueError:
            pass
    if not ids:
        return {}
    return {str(m.id): m for m in db.query(MaterialEntity).filter(MaterialEntity.id.in_(ids))}


# 【第 9 週 P20–P22 情境式授權】依「呼叫的人是誰」決定能查哪些課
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


# 【第 5 週 P7–P9】Tool：唯讀，查一段時間的課。函式的參數型別會自動變成 tools/list 裡的 inputSchema
@guard.tool(mcp, roles=TEACHER + STUDENT + PARENT)
def list_classes(date_from: str, date_to: str, ctx: Context, student_id: Optional[str] = None,
                 include_google_busy: bool = False, ask_time: Optional[str] = None, ask_minutes: int = 90,
                 check_student_id: Optional[str] = None) -> dict:
    """列出一段時間內開始的課程（依時間排序），可用學生篩選。date_from、date_to 用 ISO 8601。
    include_google_busy=true（老師）：一起回傳老師 Google 日曆這段時間的忙碌時段 googleBusy（只有時間，沒有行程內容），
    以及 blocked：這段時間老師要避開的所有時段（已排的課＋Google 日曆有事），用台灣時間寫好。
    老師問「某天幾點可不可以排」：ask_time 填那個時間（24 小時制，例如 15:00），ask_minutes 填上多久（沒講就 90），
    回傳的 askedTime.free 就是能不能排、askedTime.conflicts 是撞到哪些時段，直接照這個回答。
    check_student_id（老師，要幫某位學生排課時）：blocked、askedTime 也會算進這位學生在別位老師那邊的課（只說時間和科目）。"""
    with guard.check(ctx) as actor, db_session() as db:
        start, end = parse_time(date_from, "date_from"), parse_time(date_to, "date_to")
        if len(str(date_to).strip()) == 10:  # 只給日期（2026-12-12）：date_to 算到那天結束
            end += timedelta(days=1) - timedelta(seconds=1)
        if end < start:
            raise fail(INVALID_PARAMS, "date_to 要晚於 date_from")
        names = _names(db)
        rows = (_scope(db, actor, student_id)
                .filter(ClassEntity.start_at >= start, ClassEntity.start_at <= end)
                .order_by(ClassEntity.start_at).all())
        mats = _materials(db, rows)
        classes = [_out(c, names, mats, actor.role == "teacher") for c in rows]
        # 老師已經按「下課」的課：endedAt 是下課時間（課表上的時間還沒到也算下課了）。
        # 之後又重新開始上課（有還沒結束的上課紀錄）就不算。星星助教用這個決定能不能加入視訊、下一堂課是哪堂
        if rows:
            ended = _ended_at(db, [c.id for c in rows])
            for c in classes:
                c["endedAt"] = iso(ended[c["id"]]) if c["id"] in ended else None
        # 要幫某位學生排課：學生在別位老師那邊的課也要避開（學生不能同時上兩堂）。只給有教這位學生的老師看，而且只說時間和科目
        student_spans = []
        if include_google_busy and check_student_id and actor.role == "teacher" and visible_subjects(db, actor, check_student_id):
            sname = names.get(check_student_id) or "學生"
            others = (db.query(ClassEntity).filter(ClassEntity.student_id == check_student_id, ClassEntity.teacher_id != actor.id,
                                                   ClassEntity.start_at < end, ClassEntity.end_at > start).all())
            for c, c_end in _busy_until(db, others, start):
                student_spans.append((c.start_at, c_end, f"{sname}已經有{c.subject}課"))
        if actor.role == "teacher" and rows:  # 有沒有備好隨堂練習（幾題）
            preps = {p.class_id: p for p in db.query(ClassPrepEntity).filter(ClassPrepEntity.class_id.in_([c.id for c in rows]))}
            for c in classes:
                p = preps.get(c["id"])
                c["prepItems"] = sum(len(s.get("items") or []) for s in (p.data or {}).get("sections") or []) if p else 0
                c["prepPoints"] = len((p.data or {}).get("points") or []) if p else 0
    extra = {}
    if include_google_busy and actor.role == "teacher":
        gb = _google_busy(actor.id, start, end)
        # 已經按下課的課：只算到下課時間（下課後那段時間可以再排）
        spans = [(parse_time(c["start"], "start"), parse_time(c.get("endedAt") or c["end"], "end"), f"{c['studentName']}的{c['subject']}課")
                 for c in classes]
        spans = [x for x in spans if x[1] > x[0]]
        spans += [(parse_time(b["start"], "start"), parse_time(b["end"], "end"), "Google 日曆有事") for b in (gb if isinstance(gb, list) else [])]
        spans += student_spans
        spans.sort()
        fmt = lambda s, e, what: f"{to_taipei(s).month}/{to_taipei(s).day} {to_taipei(s):%H:%M}–{to_taipei(e):%H:%M} {what}"
        extra = {"googleBusy": gb, "blocked": [fmt(*x) for x in spans],
                 "studentBusy": [{"start": iso(x[0]), "end": iso(x[1]), "what": x[2]} for x in student_spans]}
        checked = ("TeaTime 的課和 Google 日曆" if isinstance(gb, list)
                   else "只看了 TeaTime 的課（沒有連接 Google 日曆）" if gb is None else "只看了 TeaTime 的課（讀不到 Google 日曆）")
        extra["summary"] = (("要避開：" + "；".join(extra["blocked"]) + "，其他時間都可以排") if spans else "這段時間都有空") + f"（{checked}）"
        if ask_time:  # 程式算好「那個時間能不能排」，不讓 AI 自己比時間（容易算錯）
            m = re.fullmatch(r"\s*(\d{1,2})(?::(\d{2}))?\s*", ask_time)
            if not m or int(m.group(1)) > 23:
                raise fail(INVALID_PARAMS, f"ask_time 要是 24 小時制的時間，例如 15:00：{ask_time}")
            day = to_taipei(start).date()
            a_s = parse_time(f"{day}T{int(m.group(1)):02d}:{m.group(2) or '00'}:00+08:00", "ask_time")
            a_e = a_s + timedelta(minutes=max(15, min(int(ask_minutes or 90), 360)))
            hit = [fmt(*x) for x in spans if x[0] < a_e and x[1] > a_s]
            extra["askedTime"] = {"time": f"{day.month}/{day.day} {to_taipei(a_s):%H:%M}–{to_taipei(a_e):%H:%M}",
                                  "free": not hit, "conflicts": hit}
            t = extra["askedTime"]["time"]
            extra["askedTime"]["answer"] = (f"{t} 不能排：撞到 " + "、".join(hit) if hit else f"{t} 可以排（查了{checked}）")
            if not hit and isinstance(gb, dict):  # 讀不到 Google 日曆：不能說「可以排」
                extra["askedTime"].update(free=None, answer=f"{t} TeaTime 沒有課，但讀不到 Google 日曆，請老師自己確認那時候有沒有事")
    return {"classes": classes, **extra, **meta("calendar", google_synced=False, total=len(classes))}


def _ended_at(db, class_ids) -> dict:
    """老師已經按「下課」的課 → 下課時間。之後又重新開始上課（有還沒結束的上課紀錄）就不算。"""
    if not class_ids:
        return {}
    sess = db.query(ClassSessionEntity).filter(ClassSessionEntity.class_id.in_(list(class_ids))).all()
    open_ids = {s.class_id for s in sess if s.ended_at is None}
    ended = {}
    for s in sess:
        if s.ended_at and s.class_id not in open_ids and (s.class_id not in ended or s.ended_at > ended[s.class_id]):
            ended[s.class_id] = s.ended_at
    return ended


def _busy_until(db, rows, after) -> list:
    """撞課檢查用：每堂課實際占到什麼時候（提早按下課的課算到下課時間），只留下 after 之後還占著時間的。"""
    ended = _ended_at(db, [c.id for c in rows])
    out = [(c, ended.get(c.id, c.end_at)) for c in rows]
    return [(c, until) for c, until in out if until > after]


def _google_busy(teacher_id: str, start: datetime, end: datetime):
    """老師 Google 日曆的忙碌時段（台灣時間）。沒連接回 None；連不到 Google 回錯誤說明（不擋排課）。"""
    from routers import google_calendar as gc  # 用後端加密保存的授權；只有時間，看不到行程內容
    if not gc.is_linked(teacher_id):
        return None
    try:
        busy = gc.fetch_busy(teacher_id, start, end)
    except Exception as e:
        return {"error": getattr(e, "detail", None) or str(e)}
    out = []
    for b in busy:
        s, e = parse_time(b["start"], "start"), parse_time(b["end"], "end")
        out.append({"start": iso(s), "end": iso(e),
                    "timeTaipei": f"{to_taipei(s):%m/%d %H:%M}–{to_taipei(e):%H:%M}"})
    return out


# 【第 9 週 P24、第 6 週 P9】寫入型 Tool：approval=True，老師沒按核准就會被 security.py 擋下（-32003）
@guard.tool(mcp, roles=TEACHER, approval=True, read_only=False, idempotent=False)
def create_class(student_id: str, subject: str, start: str, end: str, ctx: Context, title: str = "",
                 mode: Literal["online", "offline"] = "online", material_id: Optional[str] = None,
                 location: str = "", no_material: bool = False, allow_same_day: bool = False,
                 allow_google_busy: bool = False) -> dict:
    """新增一堂課。時間和老師自己其他的課、或學生已經有的課（包括別位老師的課）重疊會失敗（錯誤碼 -32010），請先用 list_classes 查空檔。
    material_id 是這堂課要用的教材（教材庫的 id，可省略），上課頁會直接打開這份教材。
    location 是實體課的上課地點（地址或地點名稱，線上課不用填）。
    no_material=true 表示這堂課不用教材（例如螢幕分享、口頭講解），之後不會再提醒老師選教材。
    這位學生那天已經有你的課會失敗（錯誤碼 -32011）：直接告訴老師那天已經有排課（什麼時間、什麼課），不要換時間重排。
    老師 Google 日曆那段時間是「忙碌」也會失敗（錯誤碼 -32010）：告訴老師那時候有事，請老師換時間。
    allow_same_day、allow_google_busy 只給 TeaTime 的排課頁面用（老師在頁面上看過提醒、按確認後），AI 助理不要用。
    這是寫入動作：要先得到老師核准。"""
    with guard.check(ctx) as actor, db_session() as db:
        s, e = parse_time(start, "start"), parse_time(end, "end")
        if e <= s:
            raise fail(INVALID_PARAMS, "結束時間要晚於開始時間")
        if e - s > timedelta(hours=6):
            raise fail(INVALID_PARAMS, "一堂課不能超過 6 小時", "確認 start、end 的日期有沒有填錯")
        if s < utcnow() - timedelta(minutes=5):  # 例如把晚上 7 點選成凌晨 1 點、日期選到今天以前
            raise fail(INVALID_PARAMS, f"開始時間 {to_taipei(s):%m/%d %H:%M} 已經過了", "確認日期和時間（上午／下午）有沒有選錯")
        subjects = visible_subjects(db, actor, student_id)
        if subject not in subjects:
            raise fail(INVALID_PARAMS, f"你沒有教這位學生{subject}", "你教的科目：" + "、".join(subjects))
        names = _names(db)
        # 【第 6 週 P7】撞課檢查：失敗時回 TIME_CONFLICT，hint 告訴 AI「先用 list_classes 查空檔」
        # 已經按下課的課只算到下課時間：提早下課後，那段時間可以再排
        clash = next((c for c, _ in _busy_until(db, db.query(ClassEntity).filter(
            ClassEntity.teacher_id == actor.id, ClassEntity.start_at < e, ClassEntity.end_at > s).all(), s)), None)
        if clash:
            raise fail(TIME_CONFLICT, f"時間和「{clash.title}」（{names.get(clash.student_id)}）重疊",
                       "換一個時段，或先用 list_classes 查空檔")
        # 學生這段時間已經有課（例如別位老師的課）：學生不能同時上兩堂，一律擋下，不能按確認硬排。
        # 別位老師的課只說時間和科目，不透露是哪位老師、課名。
        busy_student = next((c for c, _ in _busy_until(db, db.query(ClassEntity).filter(
            ClassEntity.student_id == student_id, ClassEntity.start_at < e, ClassEntity.end_at > s).all(), s)), None)
        if busy_student:
            mine = busy_student.teacher_id == actor.id
            what = f"「{busy_student.title}」" if mine else f"{busy_student.subject}課"
            raise fail(TIME_CONFLICT,
                       f"{names.get(student_id)} 這段時間已經有{what}"
                       f"（{to_taipei(busy_student.start_at):%m/%d %H:%M}–{to_taipei(busy_student.end_at):%H:%M}），不能再排",
                       "換一個學生有空的時段")
        # 同一位學生同一天（台灣時間）已經有這位老師的課：多半是重複排課，先停下來讓老師確認
        if not allow_same_day:
            day = to_taipei(s).date()
            same = [c for c in db.query(ClassEntity).filter(ClassEntity.teacher_id == actor.id, ClassEntity.student_id == student_id,
                                                            ClassEntity.start_at > s - timedelta(days=1), ClassEntity.start_at < s + timedelta(days=1))
                    if to_taipei(c.start_at).date() == day]
            if same:
                c = same[0]
                when = f"{day.month}/{day.day}（{'一二三四五六日'[day.weekday()]}）"
                raise fail(SAME_DAY_CLASS,
                           f"{names.get(student_id)} {when}已經有排課了：{to_taipei(c.start_at):%H:%M}–{to_taipei(c.end_at):%H:%M} {c.subject}・{c.title or c.subject}",
                           "不要再排：告訴老師那天已經有課。老師真的要同一天再加一堂，TeaTime 的排課視窗會再問一次，按確認就能加")
        # 老師的 Google 日曆這段時間忙碌（私人行程）：AI 排課時擋下；頁面上老師看過提醒才會帶 allow_google_busy
        if not allow_google_busy:
            busy = _google_busy(actor.id, s, e)
            if isinstance(busy, list) and busy:
                raise fail(TIME_CONFLICT, f"你的 Google 日曆這段時間是忙碌（{'、'.join(b['timeTaipei'] for b in busy)}）",
                           "不要排：告訴老師那時候 Google 日曆有事，請老師換一個時間")
        if material_id:
            load_material(db, material_id, actor.id)  # 找不到教材會丟 NOT_FOUND
        c = ClassEntity(id="c" + uuid.uuid4().hex[:10], teacher_id=actor.id, student_id=student_id, subject=subject,
                        title=title or subject, start_at=s, end_at=e, mode=mode, material_id=material_id or None,
                        no_material=bool(no_material and not material_id),
                        location=(location.strip()[:200] or None) if mode == "offline" else None,
                        student_seen=False)  # 學生的星星助教會跳「老師幫你排了新的課」
        db.add(c)
        db.commit()
        return {"class": _out(c, names, _materials(db, [c]), True), **meta("calendar")}


# 取消一堂課：會從學生的課表消失，所以要老師核准（老師在畫面上按「取消課程」並確認，就等於核准）
# 已經上過（有上課紀錄）的課不能取消，避免上課紀錄、隨堂練習成績對不到課
@guard.tool(mcp, roles=TEACHER, approval=True, read_only=False, idempotent=True, destructive=True)
def cancel_class(class_id: str, ctx: Context) -> dict:
    """取消（刪除）一堂還沒上的課，連同這堂課的備課資料。只能取消自己的課；已經上過的課不能取消。class_id 用 list_classes 查。"""
    with guard.check(ctx) as actor, db_session() as db:
        c = _own_class(db, actor, class_id)
        if db.query(ClassSessionEntity).filter(ClassSessionEntity.class_id == class_id).first():
            raise fail(INVALID_PARAMS, "這堂課已經上過了，不能取消", "已經上過的課會留著當上課紀錄")
        out = _out(c, _names(db), _materials(db, [c]), True)
        db.query(ClassPrepEntity).filter(ClassPrepEntity.class_id == class_id).delete()
        db.delete(c)
        db.commit()
        return {"cancelled": out, **meta("calendar")}


# 星星助教：學生按「知道了」，新課程通知就不再出現
@guard.tool(mcp, roles=STUDENT, read_only=False, idempotent=True)
def mark_classes_seen(class_ids: list[str], ctx: Context) -> dict:
    """學生看過新排的課（星星助教首頁的通知按「知道了」）。只會改到自己的課。"""
    with guard.check(ctx) as actor, db_session() as db:
        me = student_of(db, actor)
        n = 0
        if me and class_ids:
            for c in db.query(ClassEntity).filter(ClassEntity.id.in_(class_ids[:100]), ClassEntity.student_id == me.id):
                c.student_seen, n = True, n + 1
            db.commit()
        return {"marked": n, **meta("calendar")}


# 首頁「今日課程」用：還沒選教材的課，老師可以直接補選，或標成「不用教材」
# 只改這堂課要打開哪份教材，不影響學生，所以不用核准（第 9 週 P24：風險低的動作不必每次都問）
@guard.tool(mcp, roles=TEACHER, read_only=False, idempotent=True)
def set_class_material(class_id: str, ctx: Context, material_id: Optional[str] = None, no_material: bool = False) -> dict:
    """設定一堂課要用的教材：給 material_id 就用那份教材；no_material=true 表示這堂不用教材（例如螢幕分享）。
    只能改自己的課。兩個都不給就是清掉（之後會再提醒選教材）。"""
    with guard.check(ctx) as actor, db_session() as db:
        c = db.get(ClassEntity, class_id)
        if not c or c.teacher_id != actor.id:
            raise fail(NOT_FOUND, f"找不到課程 {class_id}", "先用 list_classes 查課程 ID")
        if material_id:
            load_material(db, material_id, actor.id)  # 找不到教材會丟 NOT_FOUND
        c.material_id = material_id or None
        c.no_material = bool(no_material and not material_id)
        db.commit()
        return {"class": _out(c, _names(db), _materials(db, [c]), True), **meta("calendar")}


# ---- 備課：隨堂練習的答案卡＋老師的詳解版 ----
# 答案和詳解只在老師這邊：學生在課堂上只收到題號和題型，作答後由老師那邊對答案（學生沒辦法偷看答案）
PREP_TYPES = ("choice", "fill", "manual")  # 選擇題／填充題（程式對答案）／老師批改（例如國字注音、問答）


def _own_class(db, actor, class_id: str) -> ClassEntity:
    c = db.get(ClassEntity, class_id)
    if not c or c.teacher_id != actor.id:
        raise fail(NOT_FOUND, f"找不到課程 {class_id}", "先用 list_classes 查課程 ID")
    return c


def _clean_points(points) -> list[dict]:
    """教學重點清單：[{text, done}]，最多 30 條；空的拿掉。"""
    out = []
    for p in points or []:
        if isinstance(p, str):
            p = {"text": p}
        if not isinstance(p, dict):
            continue
        t = str(p.get("text") or "").strip()[:200]
        if t:
            out.append({"text": t, "done": bool(p.get("done"))})
    if len(out) > 30:
        raise fail(INVALID_PARAMS, "教學重點太多了（最多 30 條）")
    return out


def _clean_prep(prep: dict) -> dict:
    """只留需要的欄位，檢查題型、題數，避免存進奇怪的東西。"""
    if not isinstance(prep, dict):
        raise fail(INVALID_PARAMS, "prep 要是物件")
    sections, total = [], 0
    for sec in prep.get("sections") or []:
        items = []
        for it in (sec or {}).get("items") or []:
            t = it.get("type") or "choice"
            if t not in PREP_TYPES:
                raise fail(INVALID_PARAMS, f"題型 {t} 不對", "只能是 choice、fill、manual")
            pos = it.get("pos") if isinstance(it.get("pos"), dict) else None
            items.append({"n": str(it.get("n", "")).strip()[:10] or str(len(items) + 1), "type": t,
                          "answer": str(it.get("answer") or "").strip()[:200],
                          "pos": {"page": int(pos.get("page", 0)), "y": float(pos.get("y", 0)), "x": float(pos.get("x", 0))} if pos else None})
        total += len(items)
        sections.append({"name": str((sec or {}).get("name") or "").strip()[:40], "items": items})
    if total > 300:
        raise fail(INVALID_PARAMS, "題目太多了（最多 300 題）")
    opts = prep.get("options") or {}
    return {"title": str(prep.get("title") or "").strip()[:80],
            "points": _clean_points(prep.get("points")),
            "examMaterialId": prep.get("examMaterialId") or None, "keyMaterialId": prep.get("keyMaterialId") or None,
            "posMaterialId": prep.get("posMaterialId") or None,  # 題目位置（pos）是在哪一份 PDF 上找到的
            "sections": sections,
            "options": {"star": opts.get("star", True) is not False, "instantCheck": bool(opts.get("instantCheck", False))}}


@guard.tool(mcp, roles=TEACHER)
def get_class_prep(class_id: str, ctx: Context) -> dict:
    """讀一堂課的備課：考卷、詳解版、答案卡（含正確答案）和隨堂練習結果。只有開課的老師看得到。"""
    with guard.check(ctx) as actor, db_session() as db:
        _own_class(db, actor, class_id)
        p = db.get(ClassPrepEntity, class_id)
        return {"prep": p.data if p else None, "results": p.results if p else None, **meta("calendar")}


@guard.tool(mcp, roles=TEACHER, read_only=False, idempotent=True)
def save_class_prep(class_id: str, prep: dict, ctx: Context) -> dict:
    """存一堂課的備課（整份覆蓋）。prep：title、examMaterialId（給學生寫的考卷）、keyMaterialId（老師的詳解版）、
    sections（[{name, items:[{n, type: choice/fill/manual, answer, pos:{page,x,y}}]}]）、options（star、instantCheck）。
    只影響老師自己的備課，學生要等上課老師按「發給學生」才會收到題目，所以不用核准。"""
    with guard.check(ctx) as actor, db_session() as db:
        c = _own_class(db, actor, class_id)
        data = _clean_prep(prep)
        for mid in (data["examMaterialId"], data["keyMaterialId"]):
            if mid:
                load_material(db, mid, actor.id)  # 找不到教材會丟 NOT_FOUND
        p = db.get(ClassPrepEntity, class_id) or ClassPrepEntity(class_id=class_id, teacher_id=actor.id)
        p.data, p.updated_at = data, utcnow()
        db.add(p)
        # 這堂課還沒選教材的話，用考卷當上課教材（學生上課看到的就是考卷）
        if data["examMaterialId"] and not c.material_id:
            c.material_id, c.no_material = data["examMaterialId"], False
        db.commit()
        return {"prep": data, **meta("calendar")}


# 上課時在教學重點打勾（講了就勾）、臨時加一條：只改備課裡的 points，不動考卷和答案卡
@guard.tool(mcp, roles=TEACHER, read_only=False, idempotent=True)
def save_class_points(class_id: str, points: list[dict], ctx: Context) -> dict:
    """存一堂課的教學重點清單（整份覆蓋）。points：[{text, done}]，done=true 表示上課已經講了。
    還沒有備課的課會自動建一份只有教學重點的備課。"""
    with guard.check(ctx) as actor, db_session() as db:
        _own_class(db, actor, class_id)
        clean = _clean_points(points)
        p = db.get(ClassPrepEntity, class_id)
        if p is None:
            p = ClassPrepEntity(class_id=class_id, teacher_id=actor.id, data=_clean_prep({"points": clean}))
        else:
            p.data = {**(p.data or {}), "points": clean}
        p.updated_at = utcnow()
        db.add(p)
        db.commit()
        return {"points": clean, **meta("calendar")}


@guard.tool(mcp, roles=TEACHER, read_only=False, idempotent=True)
def save_class_practice_result(class_id: str, items: list[dict], ctx: Context) -> dict:
    """存隨堂練習的結果，同時寫進學生的學習紀錄（成績、錯的題目）。同一堂課再存一次會更新同一筆，不會多一筆。
    items：[{key（例如「選擇題 3」）, answer（學生的答案）, correct（true／false／null 還沒批改）}]。分數用程式算。"""
    with guard.check(ctx) as actor, db_session() as db:
        c = _own_class(db, actor, class_id)
        p = db.get(ClassPrepEntity, class_id)
        if not p:
            raise fail(NOT_FOUND, "這堂課還沒有備課", "先用 save_class_prep 存答案卡")
        rows = [{"key": str(i.get("key", ""))[:40], "answer": str(i.get("answer") or "")[:200],
                 "correct": i.get("correct") if i.get("correct") in (True, False) else None} for i in items[:300]]
        graded = [r for r in rows if r["correct"] is not None]
        score = round(100 * sum(r["correct"] for r in graded) / len(graded)) if graded else 0
        # 學習紀錄的「錯的觀念」記大題名稱（例如「國字注音」），不記「選擇題 3」這種題號
        wrong = list(dict.fromkeys(r["key"].rsplit(" ", 1)[0] for r in graded if not r["correct"]))
        old = p.results or {}
        a = db.get(AttemptEntity, old.get("attemptId")) if old.get("attemptId") else None
        if graded:
            unit = f"{p.data.get('title') or c.title or c.subject}（隨堂練習）"
            if a is None:
                a = AttemptEntity(student_id=c.student_id, subject=c.subject, unit=unit, score=score, source="class-practice")
                db.add(a)
            a.score, a.unit, a.wrong_topics = score, unit, wrong[:10]
            db.flush()
        p.results = {"items": rows, "score": score, "wrongKeys": [r["key"] for r in graded if not r["correct"]], "graded": len(graded), "total": len(rows),
                     "attemptId": a.id if a else None, "savedAt": iso(utcnow())}
        db.commit()
        return {"results": p.results, **meta("calendar")}


# 一次排很多堂時，主題、教材、地點可以之後再補（AI 助理排課單、或老師跟 AI 說「把那些課的主題改成…」）
# 不改時間、不改學生，風險低，所以不用核准；只能改自己的課
@guard.tool(mcp, roles=TEACHER, read_only=False, idempotent=True)
def update_class_info(class_ids: list[str], ctx: Context, title: Optional[str] = None, location: Optional[str] = None,
                      material_id: Optional[str] = None, no_material: bool = False) -> dict:
    """補上或修改幾堂課的主題（title）、實體課地點（location）、教材（material_id；no_material=true 表示不用教材）。
    只會改有給的欄位，不會改時間。class_ids 用 list_classes 查。"""
    with guard.check(ctx) as actor, db_session() as db:
        if material_id:
            load_material(db, material_id, actor.id)
        rows = db.query(ClassEntity).filter(ClassEntity.id.in_(class_ids[:100]), ClassEntity.teacher_id == actor.id).all()
        if not rows:
            raise fail(NOT_FOUND, "找不到這些課", "先用 list_classes 查課程 ID")
        for c in rows:
            if title is not None and title.strip():
                c.title = title.strip()[:200]
            if location is not None and c.mode == "offline":
                c.location = location.strip()[:200] or None
            if material_id or no_material:
                c.material_id, c.no_material = material_id or None, bool(no_material and not material_id)
        db.commit()
        names, mats = _names(db), _materials(db, rows)
        return {"updated": len(rows), "classes": [_out(c, names, mats, True) for c in rows], **meta("calendar")}


# 給星星助教做上課提醒：學生看得到所有老師的課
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
        mats = _materials(db, rows)
        return {"reminders": [_out(c, names, mats) for c in rows], **meta("calendar")}


# 【第 5 週 P11–P13 Resource】用 URI 範本 calendar://week/{teacher_id} 讀資料（resources/read）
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


# 【第 10 週 P41 STDIO 主迴圈】單獨執行（python -m mcp_servers.calendar_server）時走 stdio，
# AI 助理後端、Claude Desktop、MCP Inspector 都可以這樣連
if __name__ == "__main__":
    from .seed import init_db
    init_db()
    mcp.run()  # stdio
