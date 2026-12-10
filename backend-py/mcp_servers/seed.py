# ======================================================================
# 檔案：backend-py/mcp_servers/seed.py
# 這是什麼：建立資料表＋放示範資料。後端啟動時（main.py）呼叫一次 init_db()。
# 示範資料是 demo 用的「劇本」：王老師 t01、陳老師 t02（教林小明英文、王大同數學）、學生 s01–s05、家長林媽媽。
# demo 的主角是王大同（s03）：王老師教他社會，星星助教的訪客也是他。
# 陳老師這個角色是專門用來示範【第 9 週 情境式授權】：老師只看得到自己教的學生和科目。
# ======================================================================
"""建資料表、補新欄位、放示範資料。後端啟動時呼叫一次 init_db()。

示範資料和前端以前的假資料一樣（林小明 s01 … 李志豪 s05），時間以第一次啟動那天為準。
多位老師：王老師（t01）教數學、國文、社會；陳老師（t02）教林小明英文、王大同數學，
用來示範「老師只看得到自己教的學生和科目」。
"""
import logging
from datetime import datetime, timedelta, timezone

from sqlalchemy import inspect, text

from database import Base, engine
from models import (AttemptEntity, ClassEntity, ExamScoreEntity, EnrollmentEntity, MessageEntity, PaymentEntity, StudentEntity,
                    TeacherEntity)

from .common import TAIPEI, db_session

log = logging.getLogger(__name__)

TEACHERS = [("t01", "王老師", "teacher.wang@example.com"), ("t02", "陳老師", "teacher.chen@example.com")]
# (id, 姓名, 年級, 學校, 星星助教帳號, 家長, 家長綁 LINE 沒, 備註)
STUDENTS = [
    ("s01", "林小明", "國一", "輔大附中", "xiaoming", "林媽媽", True, "計算細心度要加強"),
    ("s02", "陳怡君", "國一", "新莊國中", "yijun", "陳爸爸", True, "文言文理解很好"),
    ("s03", "王大同", "國二", "泰山國中", "datong", "王媽媽", False, "等高線、氣候圖判讀要加強"),
    ("s04", "張雅婷", "國一", "輔大附中", "yating", "張爸爸", True, ""),
    ("s05", "李志豪", "國二", "新莊國中", "zhihao", "李媽媽", False, "上課容易分心，作業準時"),
]
ENROLLMENTS = [("t01", "s01", "數學"), ("t01", "s01", "國文"), ("t01", "s02", "國文"), ("t01", "s03", "社會"),
               ("t01", "s04", "社會"), ("t01", "s04", "國文"), ("t01", "s05", "數學"), ("t01", "s05", "社會"),
               ("t02", "s01", "英文"), ("t02", "s03", "數學")]
# demo 的主角：老師的學生名單排第一個、星星助教的訪客也是他
DEMO_FIRST = "s03"
# (學生, 科目, 主題, 幾天後, 幾點, 分鐘, 上課方式, 老師)
CLASSES = [
    ("s01", "數學", "分數的運算（續）", 0, 19, 90, "online", "t01"), ("s03", "社會", "臺灣的氣候", 1, 20, 60, "online", "t01"),
    ("s02", "國文", "論語選 第二課", 2, 18, 90, "offline", "t01"), ("s04", "社會", "臺灣的氣候", 3, 17, 60, "online", "t01"),
    ("s05", "社會", "臺灣的氣候 複習", 4, 19, 60, "online", "t01"), ("s01", "國文", "夏夜 修辭複習", 6, 19, 60, "online", "t01"),
    ("s01", "英文", "Unit 3 現在進行式", 2, 20, 60, "online", "t02"),
]
# (學生, 幾天前, 科目, 單元, 分數, 錯的觀念)
ATTEMPTS = [
    ("s01", 21, "數學", "整數的運算", 60, ["負數乘法"]), ("s01", 14, "數學", "整數的運算", 72, ["負數乘法", "括號"]),
    ("s01", 7, "數學", "分數的運算", 80, ["通分"]), ("s01", 2, "國文", "夏夜", 90, []),
    ("s01", 5, "英文", "Unit 2 be 動詞", 85, ["第三人稱單數"]),
    ("s02", 20, "國文", "夏夜", 88, ["修辭：轉化"]), ("s02", 6, "國文", "論語選", 95, []),
    ("s03", 18, "社會", "臺灣的位置", 58, ["經緯度判讀"]), ("s03", 10, "社會", "臺灣的地形", 65, ["等高線判讀"]),
    ("s03", 3, "社會", "臺灣的氣候", 60, ["氣候圖判讀", "季風"]),
    ("s04", 12, "社會", "臺灣的地形", 76, ["等高線判讀"]), ("s04", 4, "國文", "夏夜", 84, ["修辭：轉化"]),
    ("s05", 15, "數學", "一元一次方程式", 70, ["應用題列式"]), ("s05", 5, "社會", "臺灣的氣候", 68, ["季風", "氣候圖判讀"]),
]
# (id, 學生, 金額, 幾天後到期, 已繳, 幾天前提醒過)
PAYMENTS = [("p01", "s01", 4800, 5, False, None), ("p02", "s02", 3200, 5, True, None), ("p03", "s03", 4800, 2, False, 3),
            ("p04", "s04", 6400, 5, False, None), ("p05", "s05", 6400, -1, False, 8)]
MESSAGES = [
    (7, "s01", "message", "林媽媽您好，小明這週分數的運算進步很多，通分還要再熟練，下堂課會多練習。謝謝！"),
    (6, "s02", "message", "陳爸爸您好，怡君論語選的測驗拿到 95 分，文言文理解很好，繼續保持！"),
    (4, "s04", "payment", "張爸爸您好，提醒您雅婷下個月的學費 6,400 元，已繳費請忽略此訊息，謝謝！"),
    (2, "s01", "message", "林媽媽您好，小明夏夜的修辭練習拿到 90 分，很棒！"),
]


def init_db() -> None:
    Base.metadata.create_all(bind=engine)
    _add_missing_columns()
    with db_session() as db:
        _seed(db)
        _claim_old_materials(db)


# 舊的 teatime.db 少了新欄位時自動補上（不用刪資料庫重來）
def _add_missing_columns() -> None:
    """舊的資料庫（例如之前版本建的 classes 表）缺新欄位時補上。create_all 只會建新表，不會改舊表。"""
    insp = inspect(engine)
    with engine.begin() as conn:
        for table in Base.metadata.sorted_tables:
            if not insp.has_table(table.name):
                continue
            have = {c["name"] for c in insp.get_columns(table.name)}
            for col in table.columns:
                if col.name not in have:
                    ddl = col.type.compile(dialect=engine.dialect)
                    conn.execute(text(f'ALTER TABLE {table.name} ADD COLUMN {col.name} {ddl}'))
                    log.info("資料表 %s 新增欄位 %s", table.name, col.name)


# 以前的教材沒記是哪位老師的（大家都看得到彼此的教材）：用「哪位老師的課用過這份教材」補上。
# 只有一位老師用過才補；沒人用過或好幾位都用過的就維持沒有主人（誰都看不到），請老師重新上傳。
def _claim_old_materials(db) -> None:
    from models import ClassEntity, MaterialEntity
    orphans = {str(m.id): m for m in db.query(MaterialEntity).filter(MaterialEntity.teacher_id.is_(None))}
    if not orphans:
        return
    users: dict[str, set] = {}
    for mid, tid in db.query(ClassEntity.material_id, ClassEntity.teacher_id).filter(ClassEntity.material_id.in_(list(orphans))):
        if tid:
            users.setdefault(mid, set()).add(tid)
    claimed = 0
    for mid, tids in users.items():
        if len(tids) == 1:
            orphans[mid].teacher_id = next(iter(tids))
            claimed += 1
    db.commit()
    log.info("舊教材補上老師：%d 份；%d 份找不到是誰的", claimed, len(orphans) - claimed)


def _utc(local: datetime) -> datetime:
    return local.astimezone(timezone.utc).replace(tzinfo=None)


# 每張表是空的才放示範資料：已經有資料就不會蓋掉
# 段考／模考示範成績：(登記的老師, 種類, 考試名稱, 科目, 分數, 滿分, 幾天前)
EXAM_SCORES = [
    ("t01", "段考", "國一上 第一次段考", "數學", 62, 100, 70), ("t01", "段考", "國一上 第一次段考", "國文", 81, 100, 70),
    ("t02", "段考", "國一上 第一次段考", "英文", 74, 100, 70),
    ("t01", "模考", "第一次模考", "數學", 66, 100, 45), ("t01", "模考", "第一次模考", "國文", 80, 100, 45),
    ("t02", "模考", "第一次模考", "英文", 78, 100, 45),
    ("t01", "段考", "國一上 第二次段考", "數學", 75, 100, 21), ("t01", "段考", "國一上 第二次段考", "國文", 83, 100, 21),
    ("t02", "段考", "國一上 第二次段考", "英文", 72, 100, 21),
]


def _seed(db) -> None:
    """每張表是空的才放示範資料，已經有資料就不動。"""
    today = datetime.now(TAIPEI).replace(hour=0, minute=0, second=0, microsecond=0)
    if not db.query(TeacherEntity).first():
        db.add_all(TeacherEntity(id=i, name=n, email=e) for i, n, e in TEACHERS)
    for i, n, g, sch, a, p, line, note in STUDENTS:
        s = db.get(StudentEntity, i)
        if s is None:
            db.add(StudentEntity(id=i, name=n, grade=g, school=sch, account=a, parent_name=p, parent_line_linked=line,
                                 note=note))
        elif not s.account:  # 舊版只建了學生基本資料：補上帳號和家長
            s.account, s.parent_name, s.parent_line_linked, s.note = a, p, line, s.note or note
    if not db.query(EnrollmentEntity).first():
        db.add_all(EnrollmentEntity(teacher_id=t, student_id=s, subject=sub) for t, s, sub in ENROLLMENTS)
    if not db.query(ClassEntity).first():
        for n, (sid, subject, title, days, hour, minutes, mode, tid) in enumerate(CLASSES, 1):
            start = _utc(today + timedelta(days=days, hours=hour))
            db.add(ClassEntity(id=f"c{n:02d}", teacher_id=tid, student_id=sid, subject=subject, title=title,
                               start_at=start, end_at=start + timedelta(minutes=minutes), mode=mode))
    else:  # 舊版的課沒有老師：都算王老師的
        db.query(ClassEntity).filter(ClassEntity.teacher_id.is_(None)).update({ClassEntity.teacher_id: "t01"})
    # 學校段考、模考成績的示範資料：林小明（s01）數學慢慢進步、國文持平；英文是陳老師（t02）登記的
    if not db.query(ExamScoreEntity).first():
        db.add_all(ExamScoreEntity(student_id="s01", teacher_id=t, exam_type=typ, exam_name=name, subject=sub,
                                   score=sc, full_score=full, exam_date=(today - timedelta(days=d)).date().isoformat())
                   for t, typ, name, sub, sc, full, d in EXAM_SCORES)
    if not db.query(AttemptEntity).first():
        db.add_all(AttemptEntity(student_id=s, subject=sub, unit=u, score=sc, wrong_topics=w, source="demo",
                                 taken_at=_utc(today - timedelta(days=d, hours=-19)))
                   for s, d, sub, u, sc, w in ATTEMPTS)
    if not db.query(PaymentEntity).first():
        nm = (today.replace(day=1) + timedelta(days=32)).strftime("%Y-%m")
        db.add_all(PaymentEntity(id=i, teacher_id="t01", student_id=s, month=nm, amount=amt,
                                 due_at=_utc(today + timedelta(days=due, hours=23, minutes=59)),
                                 status="paid" if paid else "unpaid",
                                 reminded_at=_utc(today - timedelta(days=r, hours=-10)) if r else None)
                   for i, s, amt, due, paid, r in PAYMENTS)
    if not db.query(MessageEntity).first():
        db.add_all(MessageEntity(teacher_id="t01", student_id=s, kind=k, text=t,
                                 sent_at=_utc(today - timedelta(days=d, hours=-21)))
                   for d, s, k, t in MESSAGES)
    db.commit()
