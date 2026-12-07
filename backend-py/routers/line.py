# ======================================================================
# 檔案：backend-py/routers/line.py
# 這是什麼：LINE 官方帳號的 webhook。家長加官方帳號後輸入老師給的 6 位數綁定碼，就把家長的 LINE 綁到學生資料，
#          之後老師按「核准」送出的上課報告、繳費提醒會真的傳到家長的 LINE；家長傳來的訊息存起來，老師在 TeaTime 看得到。
# 安全：每個請求都要驗 X-Line-Signature（用 LINE_CHANNEL_SECRET 算 HMAC），不是 LINE 送來的一律拒絕。
#      回覆家長用 reply（免費，不算推播則數）。
# ======================================================================
import logging
import re

from fastapi import APIRouter, Header, HTTPException, Request

from mcp_servers import line_api
from mcp_servers.common import db_session, utcnow
from models import EnrollmentEntity, MessageEntity, StudentEntity

router = APIRouter()
log = logging.getLogger(__name__)

ASK_CODE = "您好！這裡是 TeaTime 家教班 🍵\n請輸入老師給您的 6 位數綁定碼，綁定後就會收到孩子的上課報告和繳費提醒。"


def _reply(event: dict, text: str) -> None:
    token = event.get("replyToken")
    if token and line_api.configured():
        try:
            line_api.reply(token, text)
        except Exception as e:  # 回覆失敗不影響綁定結果
            log.warning("LINE reply 失敗：%s", e)


def _bind(user_id: str, code: str) -> str:
    with db_session() as db:
        s = db.query(StudentEntity).filter(StudentEntity.line_bind_code == code).first()
        if not s or not s.line_bind_expires or s.line_bind_expires < utcnow():
            return "綁定碼不對或已經過期了，請跟老師要一個新的綁定碼 🙏"
        # 同一個 LINE 可以綁多個孩子（兄弟姊妹），所以不清掉別的學生
        s.parent_line_user_id, s.parent_line_linked = user_id, True
        s.line_bind_code = s.line_bind_expires = None
        db.commit()
        return f"綁定成功 ✅ 之後{s.name}的上課報告和繳費提醒會傳到這裡。"


def _is_bound(user_id: str) -> bool:
    with db_session() as db:
        return db.query(StudentEntity).filter(StudentEntity.parent_line_user_id == user_id).first() is not None


# 已綁定的家長傳來的訊息：存起來，教這位學生的每位老師都會在 TeaTime 看到（各自記已讀）
KIND_TEXT = {"sticker": "［貼圖］", "image": "［圖片］", "video": "［影片］", "audio": "［語音］", "file": "［檔案］", "location": "［位置］"}


def _save_incoming(user_id: str, message: dict) -> None:
    kind = message.get("type")
    text = (message.get("text") or "").strip() if kind == "text" else KIND_TEXT.get(kind, f"［{kind}］") + "（請到 LINE 官方帳號查看）"
    if not text:
        return
    with db_session() as db:
        for s in db.query(StudentEntity).filter(StudentEntity.parent_line_user_id == user_id):
            teachers = {r.teacher_id for r in db.query(EnrollmentEntity.teacher_id).filter(EnrollmentEntity.student_id == s.id)}
            for t in teachers:
                db.add(MessageEntity(teacher_id=t, student_id=s.id, kind="parent", text=text[:2000], channel="LINE", from_parent=True))
        db.commit()


def _unbind(user_id: str) -> None:
    with db_session() as db:
        for s in db.query(StudentEntity).filter(StudentEntity.parent_line_user_id == user_id):
            s.parent_line_user_id, s.parent_line_linked = None, False
        db.commit()


@router.post("/webhook")
async def webhook(request: Request, x_line_signature: str = Header(default="")):
    body = await request.body()
    if not line_api.valid_signature(body, x_line_signature):
        raise HTTPException(status_code=401, detail="簽章不對")
    for event in (await request.json()).get("events", []):
        user_id = (event.get("source") or {}).get("userId")
        if not user_id:
            continue
        kind = event.get("type")
        if kind == "follow":
            _reply(event, ASK_CODE)
        elif kind == "unfollow":  # 家長封鎖官方帳號：解除綁定，之後老師會看到「還沒綁定」
            _unbind(user_id)
        elif kind == "message" and (event.get("message") or {}).get("type") != "text":
            if _is_bound(user_id):
                _save_incoming(user_id, event["message"])
        elif kind == "message":
            m = re.fullmatch(r"\s*(\d{6})\s*", event["message"].get("text", ""))
            if m:
                _reply(event, _bind(user_id, m.group(1)))
            elif _is_bound(user_id):
                _save_incoming(user_id, event["message"])
            else:
                _reply(event, ASK_CODE)
            # 已經綁定的家長傳的訊息：存起來給老師在 TeaTime 看，不自動回
    return {"ok": True}


@router.get("/status")
def status():
    """前端用：後端有沒有設定 LINE 金鑰（不回傳金鑰本身）。"""
    return {"configured": line_api.configured(), "addFriendUrl": line_api.add_friend_url()}
