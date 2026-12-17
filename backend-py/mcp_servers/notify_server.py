# ======================================================================
# 檔案：backend-py/mcp_servers/notify_server.py
# 這是什麼：Notify MCP Server（家長通知）。家長報告、傳訊息給家長、繳費提醒（只提醒，不碰金流）。
# 誰會用到：老師端「家長通知」、家長頁、AI 助理
# 對應課程（PPT）：
#   【第 9 週 P33】資料最小化：給家長的報告只有這位學生自己的數字，不帶排名、不帶其他學生
#   【第 6 週 P9、第 7 週 P31】使用者同意：AI 可以「草擬」，但「送出」一定要老師核准（approval=True）
#   【第 9 週 P23–P24】意圖式授權：送出類工具會再被 AI 助理的 interceptor 檢查老師是不是真的要傳
#   【第 5 週 P14–P17】Prompt Provider：parent_message_tone（給家長的語氣）
#   【第 6 週 P5】語境理解：已經繳費的不會再提醒（-32011），家長沒綁 LINE 會說清楚（-32012）
# ======================================================================
"""Notify Server：家長報告、繳費提醒（只提醒，不經手任何金流）。

傳給家長的訊息都記在 parent_messages 表。家長用綁定碼綁好 LINE、.env 也設了 LINE 金鑰，
就真的用 LINE Messaging API 傳（channel = "LINE"）；示範資料的家長沒有真的 LINE，照舊用模擬（"LINE(mock)"）。

送出類的工具都要老師核准（requiresApproval）：AI 可以草擬，但不能自己決定傳給家長。
報告只帶這位學生自己的數字（第 9 週 P33 資料最小化），不帶全班排名或其他學生。
"""
import secrets
from datetime import timedelta
from typing import Literal, Optional

from mcp.server.mcpserver import Context, MCPServer

from models import MessageEntity, PaymentEntity, StudentEntity

from . import line_api
from .common import (AI_FAILED, ALREADY_PAID, INVALID_PARAMS, LINE_NOT_LINKED, NOT_FOUND, db_session, fail, iso, meta,
                     to_taipei, utcnow)
from .performance import attempts_of, summarize
from .security import PARENT, TEACHER, ToolGuard, my_student_ids, visible_subjects

mcp = MCPServer(
    "TeaTime Notify",
    instructions="給家長的訊息。先用 draft_parent_report 草擬，讓老師看過再用 send_line_message 送出（需要核准）。"
                 "繳費只做提醒：用 list_payment_status 看誰還沒繳，再用 send_payment_reminder（需要核准）。",
)
guard = ToolGuard("notify")
TREND_TEXT = {"up": "持續進步", "down": "最近有點退步，需要多練習", "flat": "表現穩定", "unknown": "還沒有足夠的紀錄"}


def _message_out(m: MessageEntity) -> dict:
    return {"id": m.id, "at": iso(m.sent_at), "studentId": m.student_id, "kind": m.kind, "text": m.text, "channel": m.channel,
            "fromParent": bool(m.from_parent), "read": bool(m.read_at) if m.from_parent else True}


def _payment_out(p: PaymentEntity, s: Optional[StudentEntity] = None) -> dict:
    out = {"id": p.id, "studentId": p.student_id, "month": p.month, "amount": p.amount, "due": iso(p.due_at),
           "status": p.status, "remindedAt": iso(p.reminded_at)}
    if s:
        out.update(studentName=s.name, lineLinked=bool(s.parent_line_linked))
    return out


def _student(db, student_id: str) -> StudentEntity:
    s = db.get(StudentEntity, student_id)
    if not s:
        raise fail(NOT_FOUND, f"找不到學生 {student_id}", "先用 records 的 list_students 查學生 ID")
    return s


# 傳 LINE 的唯一出口。之後接 LINE Messaging API 只要改這裡（其他工具不用動）
def _deliver(db, teacher_id: str, s: StudentEntity, kind: str, text: str) -> MessageEntity:
    """傳 LINE 給家長。家長真的綁了 LINE 就用 Messaging API 傳；示範資料（沒有 LINE userId）照舊用模擬。"""
    if not s.parent_line_linked:
        raise fail(LINE_NOT_LINKED, f"{s.parent_name or '家長'}還沒綁定 LINE",
                   "在學生資料按「產生 LINE 綁定碼」，請家長加 TeaTime 的 LINE 官方帳號後輸入綁定碼")
    channel = "LINE(mock)"
    if s.parent_line_user_id:
        if not line_api.configured():
            raise fail(LINE_NOT_LINKED, "後端還沒設定 LINE 金鑰，傳不出去", "在 backend-py/.env 填 LINE_CHANNEL_ACCESS_TOKEN")
        try:
            line_api.push(s.parent_line_user_id, text)
        except Exception as e:  # LINE 擋下（額度用完、家長封鎖…）就照實說，不記成已送出
            raise fail(AI_FAILED, f"LINE 沒有送出：{e}", "家長可能封鎖了官方帳號，或這個月的推播則數用完了")
        channel = "LINE"
    m = MessageEntity(teacher_id=teacher_id, student_id=s.id, kind=kind, text=text, channel=channel)
    db.add(m)
    return m


# 老師的家長名單（只有自己學生的家長）
@guard.tool(mcp, roles=TEACHER)
def list_parents(ctx: Context) -> dict:
    """你每位學生的家長、LINE 綁定狀態、最後一則訊息和還沒繳的學費。"""
    with guard.check(ctx) as actor, db_session() as db:
        out = []
        for sid in my_student_ids(db, actor.id):
            s = _student(db, sid)
            last = (db.query(MessageEntity).filter(MessageEntity.teacher_id == actor.id, MessageEntity.student_id == sid)
                    .order_by(MessageEntity.sent_at.desc()).first())
            unpaid = (db.query(PaymentEntity).filter(PaymentEntity.teacher_id == actor.id, PaymentEntity.student_id == sid,
                                                     PaymentEntity.status != "paid").order_by(PaymentEntity.due_at).first())
            out.append({"studentId": s.id, "studentName": s.name, "grade": s.grade, "parentName": s.parent_name or "家長",
                        "lineLinked": bool(s.parent_line_linked), "lastMessage": _message_out(last) if last else None,
                        "unpaid": _payment_out(unpaid) if unpaid else None})
        return {"parents": out, **meta("notify")}


# 【第 9 週 P20–P22】老師看自己傳的；家長看所有老師傳給自己的
@guard.tool(mcp, roles=TEACHER + PARENT)
def list_messages(student_id: str, ctx: Context) -> dict:
    """和這位學生家長的 LINE 訊息（由舊到新）：老師傳的，和家長傳來的（fromParent=true）。
    老師看到自己傳的和家長傳給自己的；家長看到所有老師傳給自己的。"""
    with guard.check(ctx) as actor, db_session() as db:
        visible_subjects(db, actor, student_id)
        q = db.query(MessageEntity).filter(MessageEntity.student_id == student_id)
        if actor.role == "teacher":
            q = q.filter(MessageEntity.teacher_id == actor.id)
        return {"messages": [_message_out(m) for m in q.order_by(MessageEntity.sent_at)], **meta("notify")}


# 家長從 LINE 傳來的訊息（webhook 存的，routers/line.py）：老師在 TeaTime 看；回覆用 send_line_message（會用掉推播則數）
@guard.tool(mcp, roles=TEACHER)
def list_parent_inbox(ctx: Context, unread_only: bool = True) -> dict:
    """家長從 LINE 傳給你的訊息，依學生整理（unread_only=true 只列還沒看的）。回覆家長要用 send_line_message。"""
    with guard.check(ctx) as actor, db_session() as db:
        q = db.query(MessageEntity).filter(MessageEntity.teacher_id == actor.id, MessageEntity.from_parent.is_(True))
        if unread_only:
            q = q.filter(MessageEntity.read_at.is_(None))
        by_student: dict = {}
        for m in q.order_by(MessageEntity.sent_at):
            by_student.setdefault(m.student_id, []).append(m)
        out = []
        for sid, ms in by_student.items():
            s = db.get(StudentEntity, sid)
            out.append({"studentId": sid, "studentName": s.name if s else sid, "parentName": (s.parent_name if s else None) or "家長",
                        "count": len(ms), "unread": sum(1 for m in ms if not m.read_at), "messages": [_message_out(m) for m in ms[-5:]]})
        out.sort(key=lambda x: x["messages"][-1]["at"], reverse=True)
        return {"inbox": out, "total": sum(x["count"] for x in out), **meta("notify")}


# 老師打開這位學生的家長訊息，就標成已讀（只改自己的那一份）
@guard.tool(mcp, roles=TEACHER, read_only=False, idempotent=True)
def mark_parent_messages_read(student_id: str, ctx: Context) -> dict:
    """把這位學生家長傳來的訊息標成已讀。"""
    with guard.check(ctx) as actor, db_session() as db:
        visible_subjects(db, actor, student_id)
        n = (db.query(MessageEntity).filter(MessageEntity.teacher_id == actor.id, MessageEntity.student_id == student_id,
                                            MessageEntity.from_parent.is_(True), MessageEntity.read_at.is_(None))
             .update({MessageEntity.read_at: utcnow()}, synchronize_session=False))
        db.commit()
        return {"marked": n, **meta("notify")}


# 【第 9 週 P33 資料最小化】草擬報告（不會送出）。數字和 records 用同一份計算（performance.py）
@guard.tool(mcp, roles=TEACHER)
def draft_parent_report(student_id: str, ctx: Context, period: Literal["week", "month"] = "week") -> dict:
    """草擬給家長的成效報告（還不會送出）。AI（先用 Gemini）讀這位學生自己的作業分數、學校段考、上課表現、
    錯題，寫成老師口吻、簡潔具體的 LINE 訊息；AI 不能用時退回程式的範本。數字和 records 的
    get_student_performance 一樣，只算你教的科目、只帶這位學生自己的資料。numbers 欄位放報告用到的數字，方便核對。"""
    from services.ai_service import AIService
    from .records_server import _student_brief
    with guard.check(ctx) as actor, db_session() as db:
        subjects = visible_subjects(db, actor, student_id)
        s = _student(db, student_id)
        p = summarize(attempts_of(db, student_id, subjects))
        brief, sources = _student_brief(db, actor.id, student_id, subjects)
        name, parent, linked = s.name, s.parent_name or "家長", bool(s.parent_line_linked)
    when = "本週" if period == "week" else "本月"
    weak = "、".join(w["topic"] for w in p["weakTopics"][:2])
    # 範本（AI 不能用時用這個；也是以前的版本）
    template = (f"{parent}您好，這是{name}{when}的學習狀況：\n"
                f"・平均分數 {p['average'] if p['average'] is not None else '—'} 分，{TREND_TEXT[p['trend']]}。\n"
                + (f"・接下來會加強：{weak}。\n" if weak else "")
                + "・在家可以請孩子打開星星助教 APP 複習錯題。\n有任何問題歡迎回覆，謝謝！")
    today = to_taipei(utcnow())
    ai = AIService()
    text = ai._complete(PARENT_REPORT_SYSTEM.format(parent=parent, name=name, when=when,
                                                     days=7 if period == "week" else 30),
                        f"今天是 {today:%Y-%m-%d}。下面是{name}的學習資料（只給你看，不要整段照抄給家長）：\n{brief}"
                        f"\n\n請寫{when}要傳給{parent}的 LINE 訊息。",
                        None, max_tokens=2048, temperature=0.5, timeout=60, prefer="gemini")
    text = (text or "").replace("**", "").replace("##", "").strip()
    note = None
    if not text.startswith(parent[:1]):   # AI 沒回、或寫成別的格式：用範本，並告訴老師為什麼
        note = f"AI 這次沒有寫好（{ai.last_error or '格式不對'}），先用範本，可以自己改或等一下再按一次"
        text = template
    return {"student_id": student_id, "to": parent, "lineLinked": linked, "text": text,
            "writtenBy": ai.last_provider if not note else "template", "note": note,
            "numbers": {"average": p["average"], "trend": p["trend"], "weakTopics": p["weakTopics"][:2],
                        "subjects": subjects, "sources": sources},
            **meta("notify", data_minimized=True, confidence=p["confidence"])}


# 家長報告的寫法：和老師看的「AI 成效分析」用同一份資料，但對家長要簡潔溫和、不分析原因、不念錯題、不指點家長在家做什麼
PARENT_REPORT_SYSTEM = """你是國中家教老師，要用 LINE 傳{when}的學習近況給學生的家長（{parent}）。用老師自己的口吻，簡潔、專業、溫和，像平常傳給家長的訊息。
寫法：
1. 開頭「{parent}您好，」，接著說{name}最近 {days} 天裡進步或做得好的地方，要具體到哪一課、哪個單元或哪一次考試（例如段考進步到幾分、哪個單元已經很穩）。
2. 用一句話說這段時間上課的專心程度和理解程度，照「最近的上課表現」裡這段期間的課堂回報寫，要講出科目，
   例如「這週的數學和國文課都很專心，上課內容大致都能理解」。如果有「容易分心」或「還需要加強」，要委婉說，
   例如「上課專注度還在慢慢調整，我們會用短的小練習幫他保持節奏」「這個單元的理解還在累積中」。
3. 再用一句話說接下來上課會加強的內容，要講出是哪個單元或觀念（例如「接下來會再加強負數和分數的計算」），不要寫「一些細節」「某些部分」這種含糊的說法。
   不要用「卡住」「錯誤」「弱點」「問題」「不懂」「分心」「退步」這類字眼，不要分析原因，不要列出錯了幾次或哪一題答錯。
4. 結尾「有任何問題歡迎回覆，謝謝！」
不要做的事：不要建議或要求家長在家做任何事（不要叫家長問孩子、陪孩子、翻作業本），不要說教，不要誇張的讚美（例如「非常進入狀況」「表現超棒」）。
規則：稱呼家長用「您」。最多提兩個數字，而且只提好消息。孩子問老師的問題、和星星助教的對話是孩子的隱私，不要引用或轉述。
課堂回報裡的「今天」是那一堂課當天，不是今天，要改寫成「那堂課」或日期。只寫這位學生，不提其他學生或排名。資料裡沒有的事不要編。全文 100～170 字，繁體中文，分 2 段，不要 Markdown、條列符號、表情符號。只輸出訊息本身。"""


@guard.tool(mcp, roles=TEACHER)
def list_payment_status(ctx: Context, month: Optional[str] = None) -> dict:
    """每位學生的學費繳費狀態。month 用 YYYY-MM，不填就列出全部。"""
    with guard.check(ctx) as actor, db_session() as db:
        if month and (len(month) != 7 or month[4] != "-"):
            raise fail(INVALID_PARAMS, f"month 格式要像 2026-12，收到 {month}")
        q = db.query(PaymentEntity).filter(PaymentEntity.teacher_id == actor.id)
        if month:
            q = q.filter(PaymentEntity.month == month)
        rows = q.order_by(PaymentEntity.due_at).all()
        return {"payments": [_payment_out(p, db.get(StudentEntity, p.student_id)) for p in rows], **meta("notify")}


# 【第 6 週 P9】寫入＋要核准：用 LINE 傳繳費提醒
@guard.tool(mcp, roles=TEACHER, approval=True, read_only=False, idempotent=False)
def send_payment_reminder(payment_id: str, ctx: Context) -> dict:
    """用 LINE 傳繳費提醒給家長（只提醒，不收款）。需要老師核准。已繳的會失敗（-32011）。"""
    with guard.check(ctx) as actor, db_session() as db:
        p = db.get(PaymentEntity, payment_id)
        if not p or p.teacher_id != actor.id:
            raise fail(NOT_FOUND, f"找不到繳費紀錄 {payment_id}", "先用 list_payment_status 查")
        if p.status == "paid":
            raise fail(ALREADY_PAID, "這筆已經繳過了，不需要提醒")
        s = _student(db, p.student_id)
        due_local = to_taipei(p.due_at)
        text = (f"{s.parent_name or '家長'}您好，提醒您{s.name} {int(p.month[5:])} 月的學費 {p.amount:,} 元，"
                f"繳費期限是 {due_local.month}/{due_local.day}。已繳費請忽略此訊息，謝謝！")
        m = _deliver(db, actor.id, s, "payment", text)
        p.reminded_at = utcnow()
        db.commit()
        return {"sent": True, "channel": m.channel, "text": text, **meta("notify")}


# 【第 6 週 P9】寫入＋要核准：老師看過內容才送出
@guard.tool(mcp, roles=TEACHER, approval=True, read_only=False, idempotent=False)
def send_line_message(student_id: str, text: str, ctx: Context) -> dict:
    """把老師核准過的訊息用 LINE 傳給家長（也用來回覆家長傳來的訊息；每傳一則用掉 1 則推播額度）。需要老師核准。"""
    with guard.check(ctx) as actor, db_session() as db:
        visible_subjects(db, actor, student_id)
        if not text.strip():
            raise fail(INVALID_PARAMS, "訊息不能是空的")
        m = _deliver(db, actor.id, _student(db, student_id), "message", text.strip())
        db.commit()
        return {"sent": True, "channel": m.channel, "message": _message_out(m), **meta("notify")}


# 下課後的課堂回報：老師在下課畫面填好表格、改好文字，直接傳給家長（不用等星星助教或 AI 草擬）。
# kind="class_report"，和一般訊息、繳費提醒分開顯示。
@guard.tool(mcp, roles=TEACHER, approval=True, read_only=False, idempotent=False)
def send_class_report(student_id: str, text: str, ctx: Context, session_id: Optional[str] = None) -> dict:
    """用 LINE 把這堂課的課堂回報傳給家長（老師下課後填的專心程度、理解程度、進度…）。需要老師核准。
    session_id 有給的話，會在那堂課的上課紀錄記下傳出去的時間。"""
    from models import ClassSessionEntity
    with guard.check(ctx) as actor, db_session() as db:
        visible_subjects(db, actor, student_id)
        if not text.strip():
            raise fail(INVALID_PARAMS, "訊息不能是空的")
        m = _deliver(db, actor.id, _student(db, student_id), "class_report", text.strip()[:2000])
        if session_id:
            s = db.get(ClassSessionEntity, session_id)
            if s and s.teacher_id == actor.id and s.student_id == student_id:
                s.report = {**(s.report or {}), "message": text.strip()[:2000], "sentAt": iso(utcnow())}
        db.commit()
        return {"sent": True, "channel": m.channel, "message": _message_out(m), **meta("notify")}


# 家長綁定 LINE：老師產生 6 位數綁定碼，家長加官方帳號後在聊天室輸入（webhook 在 routers/line.py）
# 只產生代碼、不傳訊息給任何人，所以不用核准
BIND_VALID = timedelta(days=7)


@guard.tool(mcp, roles=TEACHER, read_only=False, idempotent=False)
def create_line_bind_code(student_id: str, ctx: Context) -> dict:
    """產生這位學生的家長 LINE 綁定碼（6 位數，7 天內有效；再產生一次舊的就失效）。
    回傳要給家長的說明文字和加好友連結。"""
    with guard.check(ctx) as actor, db_session() as db:
        visible_subjects(db, actor, student_id)
        s = _student(db, student_id)
        taken = {x.line_bind_code for x in db.query(StudentEntity).filter(StudentEntity.line_bind_code.isnot(None))}
        code = next(c for c in (f"{secrets.randbelow(10 ** 6):06d}" for _ in range(50)) if c not in taken)
        s.line_bind_code, s.line_bind_expires = code, utcnow() + BIND_VALID
        db.commit()
        url = line_api.add_friend_url()
        guide = (f"{s.parent_name or '家長'}您好，這是 TeaTime 家教班的 LINE 通知綁定：\n"
                 f"1. 加入 TeaTime 官方帳號{'：' + url if url else ''}\n"
                 f"2. 在聊天室輸入綁定碼：{code}\n"
                 f"綁定後就會收到{s.name}的上課報告和繳費提醒。綁定碼 7 天內有效。")
        return {"student_id": s.id, "code": code, "expires": iso(s.line_bind_expires), "addFriendUrl": url,
                "lineConfigured": line_api.configured(), "guide": guide, **meta("notify")}


# 【第 5 週 P14–P17 Prompt Provider】可重複使用的語氣範本
@mcp.prompt()
def parent_message_tone(draft: str) -> str:
    """給家長的訊息語氣：正向、具體、不和其他學生比較。"""
    return ("請幫我潤飾下面這則要傳給家長的訊息：語氣正向、具體說出孩子做到什麼和接下來要加強什麼，"
            "不要和其他學生比較，不要加入原文沒有的數字。\n\n" + draft)


if __name__ == "__main__":
    from .seed import init_db
    init_db()
    mcp.run()  # stdio
