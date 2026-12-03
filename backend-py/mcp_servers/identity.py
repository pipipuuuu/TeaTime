"""登入身分：Google 登入後，後端發一張自己簽名的「登入憑證」（session token）。

流程：
    1. 瀏覽器用 Sign in with Google 拿到 Google 的 ID token（裡面有 email、名字）
    2. POST /api/auth/google：後端用 google-auth 確認 ID token 真的是 Google 發給我們的，
       再用 email 找老師（找不到就建一個）或學生，發一張登入憑證給瀏覽器
    3. 之後每次呼叫 MCP，瀏覽器在 _meta 帶這張憑證（teatime/session）；
       security.py 驗過簽名，身分以憑證為準，不再相信瀏覽器自己寫的 teatime/actor

憑證格式：base64url(JSON 內容).base64url(HMAC-SHA256 簽名)，金鑰是 .env 的 TEATIME_SESSION_SECRET。
沒有設定金鑰時，每次啟動後端會隨機產生一把（後端重開後要重新登入），開發用沒關係，正式部署一定要設定。
"""
import base64
import hashlib
import hmac
import json
import logging
import os
import secrets
import time

SESSION_KEY = "teatime/session"
SESSION_TTL_SECONDS = 7 * 24 * 3600

log = logging.getLogger(__name__)
_secret = os.getenv("TEATIME_SESSION_SECRET", "").encode()
if not _secret:
    _secret = secrets.token_bytes(32)
    log.warning("沒有設定 TEATIME_SESSION_SECRET：登入憑證的金鑰是暫時的，後端重開後要重新登入")


def _b64(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode()


def _unb64(text: str) -> bytes:
    return base64.urlsafe_b64decode(text + "=" * (-len(text) % 4))


def _sign(body: str) -> str:
    return _b64(hmac.new(_secret, body.encode(), hashlib.sha256).digest())


def issue_session(identity: dict) -> str:
    """identity 例如 {"role": "teacher", "id": "t1a2b3c4", "email": "...", "name": "..."}"""
    payload = {**identity, "exp": int(time.time()) + SESSION_TTL_SECONDS}
    body = _b64(json.dumps(payload, ensure_ascii=False, separators=(",", ":")).encode())
    return f"{body}.{_sign(body)}"


def verify_session(token: str) -> dict | None:
    """簽名對、沒過期才回傳身分；其他情況一律回 None（不說是哪裡錯，避免被拿來試）。"""
    try:
        body, sig = str(token).split(".", 1)
        if not hmac.compare_digest(sig, _sign(body)):
            return None
        payload = json.loads(_unb64(body))
    except (ValueError, TypeError):
        return None
    if payload.get("exp", 0) < time.time() or payload.get("role") not in ("teacher", "student", "parent"):
        return None
    return payload


def demo_actor_allowed() -> bool:
    """沒有登入憑證時，要不要接受瀏覽器自己寫的身分（訪客示範用）。
    正式部署設 TEATIME_ALLOW_DEMO_ACTOR=0，就只接受 Google 登入過的身分。"""
    return os.getenv("TEATIME_ALLOW_DEMO_ACTOR", "1") != "0"
