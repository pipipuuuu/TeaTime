# ======================================================================
# 檔案：backend-py/mcp_servers/line_api.py
# 這是什麼：LINE Messaging API 的最小包裝：push（主動傳給家長，會算官方帳號的推播則數）、
#          reply（回覆家長剛傳來的訊息，免費、不算則數）、驗證 webhook 簽章。
# 金鑰放在 backend-py/.env（不要 commit）：
#   LINE_CHANNEL_ACCESS_TOKEN：Messaging API 的 Channel access token（長期）
#   LINE_CHANNEL_SECRET      ：Channel secret（驗證 webhook 是不是真的從 LINE 來）
#   LINE_BOT_BASIC_ID        ：官方帳號的 ID（@ 開頭），用來產生「加好友」連結
# 沒設定時 TeaTime 照舊用模擬（LINE(mock)），不會壞。
# ======================================================================
import base64
import hashlib
import hmac
import os

import requests

API = "https://api.line.me/v2/bot/message"


def configured() -> bool:
    return bool(os.getenv("LINE_CHANNEL_ACCESS_TOKEN"))


def add_friend_url() -> str:
    bid = (os.getenv("LINE_BOT_BASIC_ID") or "").strip()
    if not bid:
        return ""
    return f"https://line.me/R/ti/p/{bid if bid.startswith('@') else '@' + bid}"


def _post(path: str, body: dict) -> None:
    resp = requests.post(f"{API}/{path}", json=body, timeout=15, headers={
        "Authorization": f"Bearer {os.getenv('LINE_CHANNEL_ACCESS_TOKEN', '')}"})
    if resp.status_code != 200:
        try:
            msg = resp.json().get("message", "")
        except ValueError:
            msg = resp.text[:200]
        raise RuntimeError(f"LINE 回應 HTTP {resp.status_code}：{msg}")


def push(user_id: str, text: str) -> None:
    """主動傳訊息給一位家長（每傳一個人算一則推播）。"""
    _post("push", {"to": user_id, "messages": [{"type": "text", "text": text[:5000]}]})


def reply(reply_token: str, text: str) -> None:
    """回覆家長剛傳來的訊息（免費）。"""
    _post("reply", {"replyToken": reply_token, "messages": [{"type": "text", "text": text[:5000]}]})


def valid_signature(body: bytes, signature: str) -> bool:
    secret = os.getenv("LINE_CHANNEL_SECRET") or ""
    if not secret or not signature:
        return False
    digest = hmac.new(secret.encode(), body, hashlib.sha256).digest()
    return hmac.compare_digest(base64.b64encode(digest).decode(), signature)
