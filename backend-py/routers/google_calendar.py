# ======================================================================
# 檔案：backend-py/routers/google_calendar.py
# 這是什麼：連接老師的 Google 日曆，只讀「忙碌時段」（不看行程內容）。排課時可以避開老師已經有事的時間。
# 對應課程（PPT）：
#   【第 9 週 P30–P31、P33】隱私與資料最小化：只要 calendar.freebusy 權限，後端看不到行程標題、地點
#   【第 11 週 P58–P59】OAuth 授權：用授權碼換 refresh token，只能連「登入 TeaTime 的那個」Google 帳號
#   【第 9 週 P27】加密：refresh token 加密後才存進資料庫
# ======================================================================
"""Google 日曆（只看忙碌時段）：連接一次就好，之後登入不用再連。

流程：
    1. 老師在行事曆按「連接 Google 日曆」，瀏覽器跳出 Google 授權視窗（只要 calendar.freebusy 和 email）
    2. Google 給瀏覽器一個一次性的授權碼（code），瀏覽器交給 POST /connect
    3. 後端用 GOOGLE_CLIENT_SECRET 把授權碼換成 refresh token，確認是同一個 Google 帳號後加密存起來
    4. 之後 POST /busy：後端用 refresh token 換短期的 access token，向 Google 查忙碌時段

權限只有 calendar.freebusy：後端也只看得到「這段時間忙不忙」，看不到行程標題、地點、內容，也不能改老師的日曆。
refresh token 用 TEATIME_SESSION_SECRET 衍生的金鑰加密後才存進資料庫；按「取消連接」會向 Google 撤銷並刪除。
"""
import base64
import hashlib
import logging
import os
import time
from datetime import datetime, timezone

import requests
from cryptography.fernet import Fernet, InvalidToken
from fastapi import APIRouter, Header, HTTPException
from pydantic import BaseModel

from mcp_servers.common import db_session
from mcp_servers.identity import verify_session
from models import GoogleCalendarLinkEntity

log = logging.getLogger(__name__)
router = APIRouter()

FREEBUSY_SCOPE = "https://www.googleapis.com/auth/calendar.freebusy"
TOKEN_URL = "https://oauth2.googleapis.com/token"
TIMEOUT = 15

# 每位老師的短期 access token（只放記憶體，大約一小時失效，後端重開就沒了）
_access: dict[str, tuple[str, float]] = {}


# 【第 9 週 P27】用 TEATIME_SESSION_SECRET 衍生的金鑰加密 refresh token
def _fernet() -> Fernet:
    secret = os.getenv("TEATIME_SESSION_SECRET", "")
    if not secret:
        raise HTTPException(503, "後端還沒設定 TEATIME_SESSION_SECRET，沒辦法安全地保存 Google 日曆授權")
    key = base64.urlsafe_b64encode(hashlib.sha256(("google-calendar:" + secret).encode()).digest())
    return Fernet(key)


def _client() -> tuple[str, str]:
    cid, secret = os.getenv("GOOGLE_CLIENT_ID", "").strip(), os.getenv("GOOGLE_CLIENT_SECRET", "").strip()
    if not cid or not secret:
        raise HTTPException(503, "後端還沒設定 GOOGLE_CLIENT_SECRET：請在 backend-py/.env 填入 Google OAuth 用戶端密鑰")
    return cid, secret


def _teacher(session: str | None) -> dict:
    """只有用 Google 登入的老師可以連接，而且只能連接登入的那個 Google 帳號。"""
    who = verify_session(session) if session else None
    if not who:
        raise HTTPException(401, "要先用 Google 登入 TeaTime，才能連接 Google 日曆（訪客模式不能連接）")
    if who.get("role") != "teacher" or not who.get("email"):
        raise HTTPException(403, "只有老師可以連接 Google 日曆")
    return who


def _token_email_and_scope(access_token: str) -> tuple[str, set[str]]:
    r = requests.get("https://oauth2.googleapis.com/tokeninfo", params={"access_token": access_token}, timeout=TIMEOUT)
    info = r.json() if r.ok else {}
    return (info.get("email") or "").lower(), set((info.get("scope") or "").split())


def _revoke(token: str) -> None:
    try:
        requests.post("https://oauth2.googleapis.com/revoke", data={"token": token}, timeout=TIMEOUT)
    except requests.RequestException:
        pass  # 撤銷失敗也沒關係：資料庫已經刪掉，老師也可以到 Google 帳戶的「第三方存取權」移除


def _link(teacher_id: str):
    with db_session() as db:
        return db.get(GoogleCalendarLinkEntity, teacher_id)


class ConnectReq(BaseModel):
    code: str


@router.get("/status")
def status(x_teatime_session: str | None = Header(default=None)):
    who = verify_session(x_teatime_session) if x_teatime_session else None
    if not who or who.get("role") != "teacher":
        return {"connected": False}
    link = _link(who["id"])
    return {"connected": bool(link), "email": link.email if link else None}


# OAuth 授權碼 → token；確認是同一個帳號、而且真的只給了 freebusy 權限
@router.post("/connect")
def connect(req: ConnectReq, x_teatime_session: str | None = Header(default=None)):
    who = _teacher(x_teatime_session)
    cid, secret = _client()
    r = requests.post(TOKEN_URL, data={"code": req.code, "client_id": cid, "client_secret": secret,
                                       "redirect_uri": "postmessage", "grant_type": "authorization_code"}, timeout=TIMEOUT)
    tok = r.json() if r.headers.get("content-type", "").startswith("application/json") else {}
    if not r.ok or "access_token" not in tok:
        log.warning("Google 授權碼換 token 失敗：%s", tok.get("error"))
        raise HTTPException(400, "Google 授權失敗，請再按一次連接" +
                            ("（GOOGLE_CLIENT_SECRET 好像填錯了）" if tok.get("error") in ("invalid_client", "unauthorized_client") else ""))

    email, scopes = _token_email_and_scope(tok["access_token"])
    if email != who["email"].lower():
        _revoke(tok.get("refresh_token") or tok["access_token"])
        raise HTTPException(403, f"你選的是 {email or '另一個帳號'}，只能連接登入 TeaTime 的帳號 {who['email']}，請再按一次並選這個帳號")
    if FREEBUSY_SCOPE not in scopes:
        _revoke(tok.get("refresh_token") or tok["access_token"])
        raise HTTPException(403, "授權時沒有勾選讀取 Google 日曆忙碌時段的權限，請再按一次並勾選")

    refresh = tok.get("refresh_token")
    with db_session() as db:
        link = db.get(GoogleCalendarLinkEntity, who["id"])
        if not refresh and not link:
            # Google 只在第一次同意時給 refresh token；之前同意過又被刪掉時，要先到 Google 帳戶移除再連一次
            raise HTTPException(409, "Google 這次沒有給長期授權。請到 Google 帳戶 → 安全性 → 第三方存取權，"
                                     "移除 TeaTime 後再連接一次")
        if refresh:
            enc = _fernet().encrypt(refresh.encode()).decode()
            if link:
                link.refresh_token_enc, link.email = enc, email
            else:
                db.add(GoogleCalendarLinkEntity(teacher_id=who["id"], email=email, refresh_token_enc=enc))
            db.commit()
    _access[who["id"]] = (tok["access_token"], time.time() + int(tok.get("expires_in", 3600)) - 60)
    return {"connected": True, "email": email}


def _access_token(teacher_id: str) -> str:
    cached = _access.get(teacher_id)
    if cached and cached[1] > time.time():
        return cached[0]
    link = _link(teacher_id)
    if not link:
        raise HTTPException(409, "還沒有連接 Google 日曆")
    try:
        refresh = _fernet().decrypt(link.refresh_token_enc.encode()).decode()
    except InvalidToken:
        _forget(teacher_id)  # TEATIME_SESSION_SECRET 換過，舊的授權解不開了
        raise HTTPException(409, "Google 日曆的授權失效了，請重新連接")
    cid, secret = _client()
    r = requests.post(TOKEN_URL, data={"refresh_token": refresh, "client_id": cid, "client_secret": secret,
                                       "grant_type": "refresh_token"}, timeout=TIMEOUT)
    tok = r.json() if r.headers.get("content-type", "").startswith("application/json") else {}
    if tok.get("error") == "invalid_grant":  # 老師在 Google 帳戶取消了授權，或太久沒用被 Google 收回
        _forget(teacher_id)
        raise HTTPException(409, "Google 日曆的授權被取消了，請重新連接")
    if not r.ok or "access_token" not in tok:
        raise HTTPException(502, "暫時連不到 Google 日曆，請稍後再試")
    _access[teacher_id] = (tok["access_token"], time.time() + int(tok.get("expires_in", 3600)) - 60)
    return tok["access_token"]


def _forget(teacher_id: str) -> None:
    _access.pop(teacher_id, None)
    with db_session() as db:
        link = db.get(GoogleCalendarLinkEntity, teacher_id)
        if link:
            db.delete(link)
            db.commit()


class BusyReq(BaseModel):
    timeMin: datetime
    timeMax: datetime


def _rfc3339(dt: datetime) -> str:
    return (dt if dt.tzinfo else dt.replace(tzinfo=timezone.utc)).astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


# 查忙碌時段：只回 [{start, end}]
@router.post("/busy")
def busy(req: BusyReq, x_teatime_session: str | None = Header(default=None)):
    """這段時間老師的 Google 日曆哪些時段忙碌：[{ start, end }]，只有時間，沒有行程內容。"""
    who = _teacher(x_teatime_session)
    return {"busy": fetch_busy(who["id"], req.timeMin, req.timeMax)}


def is_linked(teacher_id: str) -> bool:
    return _link(teacher_id) is not None


def fetch_busy(teacher_id: str, time_min: datetime, time_max: datetime) -> list:
    """老師 Google 日曆在這段時間的忙碌時段 [{start, end}]（UTC）。AI 助理排課時也用這個（calendar_server）。"""
    token = _access_token(teacher_id)
    r = requests.post("https://www.googleapis.com/calendar/v3/freeBusy",
                      headers={"Authorization": f"Bearer {token}"},
                      json={"timeMin": _rfc3339(time_min), "timeMax": _rfc3339(time_max), "items": [{"id": "primary"}]},
                      timeout=TIMEOUT)
    if r.status_code == 401:
        _access.pop(teacher_id, None)
        raise HTTPException(409, "Google 日曆的授權過期了，請重新整理頁面")
    if not r.ok:
        err = (r.json() if r.headers.get("content-type", "").startswith("application/json") else {}).get("error", {})
        reasons = " ".join([str(err.get("status", ""))] + [d.get("reason", "") for d in err.get("details", [])])
        if "SERVICE_DISABLED" in reasons or "accessNotConfigured" in reasons:
            raise HTTPException(502, "Google Cloud 專案還沒啟用 Google Calendar API，請到「API 和服務 → 程式庫」啟用")
        raise HTTPException(502, f"讀取 Google 日曆失敗（{r.status_code}）")
    return r.json().get("calendars", {}).get("primary", {}).get("busy", [])


# 取消連接：向 Google 撤銷授權＋刪掉資料庫裡的 token
@router.post("/disconnect")
def disconnect(x_teatime_session: str | None = Header(default=None)):
    """取消連接：向 Google 撤銷授權，並刪除後端保存的授權。"""
    who = _teacher(x_teatime_session)
    link = _link(who["id"])
    if link:
        try:
            _revoke(_fernet().decrypt(link.refresh_token_enc.encode()).decode())
        except InvalidToken:
            pass
    _forget(who["id"])
    return {"connected": False}
