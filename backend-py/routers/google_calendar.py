# ======================================================================
# 檔案：backend-py/routers/google_calendar.py
# 這是什麼：連接老師的 Google 日曆。一定要的是「忙碌時段」（calendar.freebusy）：排課時避開老師已經有事的時間。
#          老師也同意的話，多讀「行程的時間、標題、地點」（calendar.events.readonly）：AI 助理排新學生時，
#          才知道老師前一個行程在哪（例如在學校上課到 17:00），算得出交通時間。
# 對應課程（PPT）：
#   【第 9 週 P30–P31、P33】隱私與資料最小化：平常只用 freebusy；行程內容只有算交通時間時才讀，讀完不存
#   【第 11 週 P58–P59】OAuth 授權：用授權碼換 refresh token，只能連「登入 TeaTime 的那個」Google 帳號
#   【第 9 週 P27】加密：refresh token 加密後才存進資料庫
# ======================================================================
"""Google 日曆：連接一次就好，之後登入不用再連。

流程：
    1. 老師在行事曆按「連接 Google 日曆」，瀏覽器跳出 Google 授權視窗
       （calendar.freebusy＋email 一定要；calendar.events.readonly、calendar.calendarlist.readonly 老師可以不勾）
    2. Google 給瀏覽器一個一次性的授權碼（code），瀏覽器交給 POST /connect
    3. 後端用 GOOGLE_CLIENT_SECRET 把授權碼換成 refresh token，確認是同一個 Google 帳號後加密存起來
    4. 之後 POST /busy：後端用 refresh token 換短期的 access token，向 Google 查忙碌時段

只有 freebusy 時，後端只看得到「這段時間忙不忙」。老師有同意讀行程時，AI 助理排新學生（calendar_server 的
find_new_student_slots）才會讀行程的時間、標題、地點：只在那次計算用，不存進資料庫。兩種都不能改老師的日曆。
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
# 選填：讀行程的時間、標題、地點（算交通時間）；列出老師勾選顯示的日曆（例如另外建的「學校課表」日曆）
EVENTS_SCOPE = "https://www.googleapis.com/auth/calendar.events.readonly"
CALLIST_SCOPE = "https://www.googleapis.com/auth/calendar.calendarlist.readonly"
KNOWN_SCOPES = {FREEBUSY_SCOPE, EVENTS_SCOPE, CALLIST_SCOPE}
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
    return {"connected": bool(link), "email": link.email if link else None, "events": bool(link) and _has(link, EVENTS_SCOPE)}


def _has(link, scope: str) -> bool:
    return scope in (link.scopes or "").split()


# OAuth 授權碼 → token；確認是同一個帳號、一定有 freebusy 權限，並記下老師還同意了哪些（讀行程地點）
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
    granted = " ".join(sorted(scopes & KNOWN_SCOPES))
    with db_session() as db:
        link = db.get(GoogleCalendarLinkEntity, who["id"])
        if not refresh and not link:
            # Google 只在第一次同意時給 refresh token；之前同意過又被刪掉時，要先到 Google 帳戶移除再連一次
            raise HTTPException(409, "Google 這次沒有給長期授權。請到 Google 帳戶 → 安全性 → 第三方存取權，"
                                     "移除 TeaTime 後再連接一次")
        # Google 這次沒給新的 refresh token：舊的授權還在用，權限照舊（不能說已經可以讀行程）
        events = EVENTS_SCOPE in granted.split() if refresh else _has(link, EVENTS_SCOPE)
        if refresh:
            enc = _fernet().encrypt(refresh.encode()).decode()
            if link:
                link.refresh_token_enc, link.email, link.scopes = enc, email, granted
            else:
                db.add(GoogleCalendarLinkEntity(teacher_id=who["id"], email=email, refresh_token_enc=enc, scopes=granted))
            db.commit()
    _access[who["id"]] = (tok["access_token"], time.time() + int(tok.get("expires_in", 3600)) - 60)
    return {"connected": True, "email": email, "events": events}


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


def can_read_events(teacher_id: str) -> bool:
    link = _link(teacher_id)
    return bool(link) and _has(link, EVENTS_SCOPE)


# 不算老師行程的日曆：國定假日、生日、週數（老師沒有要去那裡）
SKIP_CALENDARS = ("#holiday@group.v.calendar.google.com", "#contacts@group.v.calendar.google.com", "#weeknum@group.v.calendar.google.com")
CAL = "https://www.googleapis.com/calendar/v3"


def _google_get(teacher_id: str, url: str, params: dict) -> dict:
    r = requests.get(url, headers={"Authorization": f"Bearer {_access_token(teacher_id)}"}, params=params, timeout=TIMEOUT)
    if r.status_code == 401:
        _access.pop(teacher_id, None)
        raise HTTPException(409, "Google 日曆的授權過期了，請重新整理頁面")
    if r.status_code == 403:
        err = (r.json() if r.headers.get("content-type", "").startswith("application/json") else {}).get("error", {})
        reasons = " ".join([str(err.get("status", ""))] + [d.get("reason", "") for d in err.get("details", [])]
                           + [e.get("reason", "") for e in err.get("errors", [])])
        if "SERVICE_DISABLED" in reasons or "accessNotConfigured" in reasons:
            raise HTTPException(502, "Google Cloud 專案還沒啟用 Google Calendar API，請到「API 和服務 → 程式庫」啟用")
        raise HTTPException(409, "Google 日曆沒有給讀行程的權限，請到 TeaTime 的「行事曆」按「讓 TeaTime 讀行程地點」重新連接")
    if not r.ok:
        raise HTTPException(502, f"讀取 Google 日曆行程失敗（{r.status_code}），請稍後再試")
    return r.json()


def fetch_events(teacher_id: str, time_min: datetime, time_max: datetime) -> list | None:
    """老師這段時間的行程：[{start, end, title, location, allDay}]（start／end 是 UTC、不帶時區）。
    只算「忙碌」的行程（Google 日曆設成「有空」的不算），看老師勾選顯示的日曆（國定假日、生日不算）。
    老師沒有同意讀行程時回 None（呼叫的人改用 fetch_busy）。讀到的內容只在這次計算用，不存起來。"""
    link = _link(teacher_id)
    if not link or not _has(link, EVENTS_SCOPE):
        return None
    cal_ids = ["primary"]
    if _has(link, CALLIST_SCOPE):
        items = _google_get(teacher_id, f"{CAL}/users/me/calendarList",
                            {"minAccessRole": "reader", "fields": "items(id,selected,primary)", "maxResults": 250}).get("items", [])
        cal_ids = [c["id"] for c in items if (c.get("primary") or c.get("selected")) and not c["id"].endswith(SKIP_CALENDARS)] or ["primary"]
    out = []
    for cid in cal_ids[:20]:
        token = None
        for _ in range(5):  # 一頁最多 2500 筆，幾個月的行程一頁就夠
            data = _google_get(teacher_id, f"{CAL}/calendars/{requests.utils.quote(cid, safe='')}/events", {
                "timeMin": _rfc3339(time_min), "timeMax": _rfc3339(time_max), "singleEvents": "true", "orderBy": "startTime",
                "maxResults": 2500, "fields": "nextPageToken,items(summary,location,start,end,transparency,status,eventType)",
                **({"pageToken": token} if token else {})})
            for e in data.get("items", []):
                if e.get("status") == "cancelled" or e.get("transparency") == "transparent":
                    continue
                if e.get("eventType") in ("workingLocation", "birthday", "fromGmail"):
                    continue
                s, t = e.get("start", {}), e.get("end", {})
                all_day = "date" in s and "dateTime" not in s
                try:
                    if all_day:  # 整天的行程：台灣時間 00:00 到隔天 00:00
                        start = datetime.fromisoformat(s["date"] + "T00:00:00+08:00")
                        end = datetime.fromisoformat(t["date"] + "T00:00:00+08:00")
                    else:
                        start = datetime.fromisoformat(s["dateTime"].replace("Z", "+00:00"))
                        end = datetime.fromisoformat(t["dateTime"].replace("Z", "+00:00"))
                except (KeyError, ValueError):
                    continue
                out.append({"start": start.astimezone(timezone.utc).replace(tzinfo=None),
                            "end": end.astimezone(timezone.utc).replace(tzinfo=None),
                            "title": (e.get("summary") or "").strip()[:60] or "（沒有標題的行程）",
                            "location": (e.get("location") or "").strip()[:200] or None, "allDay": all_day})
            token = data.get("nextPageToken")
            if not token:
                break
    out.sort(key=lambda x: x["start"])
    return out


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
