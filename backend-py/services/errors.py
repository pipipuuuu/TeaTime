# ======================================================================
# 檔案：backend-py/services/errors.py
# 這是什麼：把程式內部的錯誤（英文、錯誤代碼、Python 例外）換成老師看得懂的一句話。
#          原始錯誤只寫進後端紀錄（start.bat 的黑色視窗），畫面上不顯示。
# ======================================================================
import logging
import re

logger = logging.getLogger("teatime.errors")
_CJK = re.compile(r"[\u4e00-\u9fff]")
_TECH = re.compile(r"[A-Za-z]{2,}(?:[\s_.:/-]+[A-Za-z]{2,}){3,}|https?://|Traceback|Error\b|Exception|\{'|\{\"|HTTP \d{3}|（\d{3}）")

GENERIC = "系統發生問題，請稍後再試。"


def has_cjk(text) -> bool:
    return bool(_CJK.search(str(text or "")))


def user_message(e, fallback: str = GENERIC) -> str:
    """是我們自己寫給老師看的中文訊息就照用；其他（英文、錯誤代碼、程式例外）一律換成 fallback。"""
    msg = str(e or "").strip()
    if msg and _CJK.search(msg) and not _TECH.search(msg):
        return msg
    logger.warning("%s（原始錯誤：%r）", fallback, e)
    return fallback
