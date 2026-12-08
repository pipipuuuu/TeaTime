# ======================================================================
# 檔案：backend-py/services/file_store.py
# 這是什麼：教材原始檔（PDF／圖片）存在哪裡。
#   - 有設 SUPABASE_URL ＋ SUPABASE_SERVICE_KEY：存在 Supabase Storage 的私人 bucket（預設 materials）。
#     網站部署在 Render 用這個：Render 免費方案的硬碟每次重新部署都會清空，檔案放那裡會不見。
#   - 沒設：存在 backend-py/uploads/materials（本機開發用，和以前一樣）。
# bucket 是私人的：瀏覽器拿不到直接網址，一律經過後端（後端會先檢查是不是這位老師的教材）。
# ======================================================================
import logging
import os
import re
from pathlib import Path

import requests

log = logging.getLogger(__name__)

LOCAL_DIR = Path(__file__).resolve().parent.parent / "uploads" / "materials"
TIMEOUT = 60


def _cfg():
    url = os.getenv("SUPABASE_URL", "").strip().strip("\"'")
    # 只要 https://xxxx.supabase.co 這段：有人會貼成 …supabase.co/rest/v1/，後面多的路徑會讓讀檔一律 404
    if m := re.match(r"https?://[^/\s]+", url):
        url = m.group(0)
    key = os.getenv("SUPABASE_SERVICE_KEY", "").strip()
    bucket = os.getenv("SUPABASE_BUCKET", "materials").strip() or "materials"
    return (url, key, bucket) if url and key else None


def using_storage() -> bool:
    return _cfg() is not None


def _headers(key: str, **extra) -> dict:
    return {"Authorization": f"Bearer {key}", "apikey": key, **extra}


_bucket_ready = False


def _ensure_bucket(url: str, key: str, bucket: str) -> None:
    """第一次上傳時順便建立私人 bucket（已經有就沒事）。"""
    global _bucket_ready
    if _bucket_ready:
        return
    r = requests.post(f"{url}/storage/v1/bucket", headers=_headers(key),
                      json={"id": bucket, "name": bucket, "public": False}, timeout=TIMEOUT)
    if r.ok or r.status_code == 409 or "already exists" in r.text.lower() or "duplicate" in r.text.lower():
        _bucket_ready = True
        return
    log.warning("建立 Supabase bucket 失敗：%s %s", r.status_code, r.text[:200])


def save(name: str, data: bytes, mime: str) -> None:
    """存一個檔案（同名就覆蓋）。name 例如 3f2a…c1.pdf"""
    cfg = _cfg()
    if not cfg:
        LOCAL_DIR.mkdir(parents=True, exist_ok=True)
        (LOCAL_DIR / name).write_bytes(data)
        return
    url, key, bucket = cfg
    _ensure_bucket(url, key, bucket)
    r = requests.post(f"{url}/storage/v1/object/{bucket}/{name}", data=data, timeout=TIMEOUT,
                      headers=_headers(key, **{"Content-Type": mime or "application/octet-stream", "x-upsert": "true"}))
    if not r.ok:
        log.warning("上傳到 Supabase Storage 失敗：%s %s", r.status_code, r.text[:200])
        raise RuntimeError("原始檔存不進雲端儲存空間，請稍後再試")


def load(name: str) -> bytes | None:
    """讀檔；沒有這個檔案回 None。"""
    cfg = _cfg()
    if not cfg:
        p = LOCAL_DIR / name
        return p.read_bytes() if p.exists() else None
    url, key, bucket = cfg
    r = requests.get(f"{url}/storage/v1/object/{bucket}/{name}", headers=_headers(key), timeout=TIMEOUT)
    if r.status_code in (400, 404):
        log.info("Supabase Storage 找不到 %s/%s（HTTP %s）", bucket, name, r.status_code)
        return None
    if not r.ok:
        log.warning("從 Supabase Storage 讀檔失敗：%s %s", r.status_code, r.text[:200])
        return None
    return r.content


def delete(name: str) -> None:
    cfg = _cfg()
    if not cfg:
        (LOCAL_DIR / name).unlink(missing_ok=True)
        return
    url, key, bucket = cfg
    r = requests.delete(f"{url}/storage/v1/object/{bucket}", headers=_headers(key), json={"prefixes": [name]}, timeout=TIMEOUT)
    if not r.ok:
        log.warning("刪除 Supabase Storage 檔案失敗：%s %s", r.status_code, r.text[:200])


def local_exists(name: str) -> bool:
    return (LOCAL_DIR / name).exists()
