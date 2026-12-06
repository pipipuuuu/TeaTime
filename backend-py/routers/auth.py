# ======================================================================
# 檔案：backend-py/routers/auth.py
# 這是什麼：Google 登入 API。老師端和星星助教都用這裡登入；第一次登入就自動建帳號（不用另外註冊、不用密碼）。
# 流程：瀏覽器拿到 Google 的 ID token → 這裡驗證是真的 Google 發的 → 發 TeaTime 自己的登入憑證（identity.py）
# 對應課程（PPT）：
#   【第 9 週 P10–P11】身分驗證；【第 11 週 P58–P59】OAuth 2.1 與信任
#   【第 12 週 P54】先 Authentication（你是誰），MCP server 才能做 Authorization（你能看什麼）
# ======================================================================
"""登入 API：用 Google 登入（Sign in with Google）。註冊和登入是同一個動作：第一次登入就自動建帳號。

老師端和星星助教都用這裡：
    GET  /api/auth/config  → Google 用戶端 ID（前端用它顯示「用 Google 登入」按鈕）
    POST /api/auth/google  → 驗證 Google 的 ID token，回傳使用者資料和登入憑證（見 mcp_servers/identity.py）
"""
import os
import uuid
from typing import Literal

from fastapi import APIRouter, HTTPException
from google.auth.transport import requests as google_requests
from google.oauth2 import id_token
from pydantic import BaseModel

from mcp_servers.common import db_session
from mcp_servers.identity import issue_session
from models import StudentEntity, TeacherEntity

router = APIRouter()


def google_client_id() -> str:
    return os.getenv("GOOGLE_CLIENT_ID", "").strip()


class GoogleLoginReq(BaseModel):
    credential: str                          # Google 給瀏覽器的 ID token
    role: Literal["teacher", "student"] = "teacher"


# 前端要畫「用 Google 登入」按鈕，需要先知道 Google 用戶端 ID（這不是密碼，本來就公開）
@router.get("/config")
def config():
    # API 金鑰和專案編號是給 Google Picker（從雲端硬碟選教材）用的，本來就會出現在瀏覽器裡，不是密碼；
    # 請在 Google Cloud Console 把金鑰限制成只能從你的網址、只能呼叫 Picker API。
    return {"googleClientId": google_client_id(),
            "googleApiKey": os.getenv("GOOGLE_API_KEY", "").strip(),
            "googleAppId": os.getenv("GOOGLE_CLOUD_PROJECT_NUMBER", "").strip()}


# 【第 9 週 P10】驗證 Google ID token：簽名、有效期限、是不是發給我們這個用戶端 ID
@router.post("/google")
def google_login(req: GoogleLoginReq):
    client_id = google_client_id()
    if not client_id:
        raise HTTPException(503, "後端還沒設定 GOOGLE_CLIENT_ID，請在 backend-py/.env 填入 Google 用戶端 ID")
    try:
        # 檢查簽名、有效期限，以及這張 token 是發給我們這個用戶端 ID 的
        # 電腦時鐘和 Google 差個一兩秒很常見（會報 Token used too early），容許 10 秒誤差
        info = id_token.verify_oauth2_token(req.credential, google_requests.Request(), client_id, clock_skew_in_seconds=10)
    except ValueError as e:  # 附上原因（例如 Token expired、Wrong recipient），不含 token 內容
        raise HTTPException(401, f"Google 登入驗證失敗，請再試一次（{str(e)[:120]}）")
    if not info.get("email_verified"):
        raise HTTPException(401, "這個 Google 帳號的 Email 還沒驗證")

    email = info["email"].lower()
    name = info.get("name") or email.split("@")[0]
    picture = info.get("picture", "")

    with db_session() as db:
        if req.role == "teacher":
            teacher = db.query(TeacherEntity).filter(TeacherEntity.email == email).first()
            if teacher is None:  # 第一次登入：自動建老師帳號
                teacher = TeacherEntity(id="t" + uuid.uuid4().hex[:8], name=name, email=email)
                db.add(teacher)
                db.commit()
            identity = {"role": "teacher", "id": teacher.id, "email": email, "name": teacher.name}
        else:
            # 學生：帳號就是 Gmail。老師用同一個 Gmail 邀請過，接受後就會對上同一筆學生資料
            student = db.query(StudentEntity).filter(StudentEntity.account == email).first()
            identity = {"role": "student", "id": email, "email": email, "name": name,
                        "student_id": student.id if student else None}

    return {"user": {**identity, "picture": picture}, "session": issue_session(identity)}
