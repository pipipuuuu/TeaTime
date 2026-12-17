# ======================================================================
# 檔案：backend-py/services/travel.py
# 這是什麼：交通時間（Google 地圖）。AI 助理排新學生的時段時，算「前一個行程的地點 → 上課地點 → 下一個行程的地點」要多久。
#   1. find_place()：老師說的地點（「新莊 路易莎」）用 Places API (New) 找出是哪一家、地址在哪
#   2. travel_minutes()：用 Routes API 的 computeRouteMatrix 一次算好幾段路要幾分鐘
# 金鑰：GOOGLE_MAPS_API_KEY（只放後端，Google Cloud 開 Routes API 和 Places API (New)）。
#   不用 GOOGLE_API_KEY：那一把會傳到瀏覽器給 Google 雲端選檔案用，打開地圖 API 的話誰都能拿去花額度。
# 沒有金鑰、Google 回錯誤時不會丟例外：回傳 None 和原因，呼叫的人要把「交通時間是估的」寫出來給老師看，不可以悄悄跳過。
# 同樣的兩個地點 6 小時內只問 Google 一次（省額度）。健康檢查頁看 LAST（最近一次呼叫的結果），不另外花額度測。
# ======================================================================
"""交通時間：Google 地圖（Places API (New) 找地點、Routes API 算時間）。"""
import logging
import os
import re
import threading
import time
from datetime import datetime

import requests

log = logging.getLogger(__name__)
TIMEOUT = 15
CACHE_SECONDS = 6 * 3600

# 老師選的移動方式 → Routes API 的 travelMode、給老師看的說法
MODES = {
    "transit": ("TRANSIT", "大眾運輸"),
    "scooter": ("TWO_WHEELER", "騎機車"),
    "drive": ("DRIVE", "開車"),
    "walk": ("WALK", "走路"),
    "bicycle": ("BICYCLE", "騎腳踏車"),
}
DEFAULT_MODE = "transit"

# 最近一次呼叫 Google 地圖的結果（健康檢查頁顯示；後端重開就清空）
LAST: dict = {}
_lock = threading.Lock()
_route_cache: dict[tuple, tuple[float, int | None]] = {}
_place_cache: dict[str, tuple[float, dict | None]] = {}


def api_key() -> str:
    return (os.getenv("GOOGLE_MAPS_API_KEY") or "").strip()


def mode_label(mode: str) -> str:
    return MODES.get(mode, MODES[DEFAULT_MODE])[1]


def normalize_mode(text: str | None) -> str:
    """老師／AI 說的移動方式（機車、捷運、開車…）→ MODES 的 key；看不懂就用預設（大眾運輸）。"""
    t = (text or "").strip().lower()
    if t in MODES:
        return t
    for words, key in ((r"機車|摩托|騎車|scooter|two_wheeler|motor", "scooter"), (r"開車|汽車|drive|car", "drive"),
                       (r"走路|步行|walk", "walk"), (r"腳踏車|單車|自行車|bike|bicycle", "bicycle"),
                       (r"捷運|公車|大眾|火車|transit|mrt|bus", "transit")):
        if re.search(words, t):
            return key
    return DEFAULT_MODE


def _record(ok: bool, what: str) -> None:
    LAST.update(ok=ok, what=what, at=time.strftime("%m/%d %H:%M"))


def _google_error(r: requests.Response, api: str) -> str:
    """Google 的錯誤翻成老師（和組員）看得懂、知道怎麼修的話。"""
    try:
        err = r.json()
        err = (err[0] if isinstance(err, list) and err else err).get("error", {})
    except (ValueError, AttributeError):
        err = {}
    text = " ".join([str(err.get("status", "")), str(err.get("message", ""))]
                    + [str(d.get("reason", "")) for d in err.get("details", []) if isinstance(d, dict)])
    if "SERVICE_DISABLED" in text or "has not been used" in text or "is disabled" in text:
        return f"Google Cloud 專案還沒啟用 {api}，請到「API 和服務 → 程式庫」啟用"
    if "API_KEY_INVALID" in text or "API key not valid" in text:
        return "GOOGLE_MAPS_API_KEY 填錯了，請到 Google Cloud「憑證」重新複製"
    if "API_KEY_SERVICE_BLOCKED" in text or "are blocked" in text:
        return f"GOOGLE_MAPS_API_KEY 沒有開放 {api}，請到 Google Cloud「憑證」→ 這把金鑰 → API 限制加上 {api}"
    if "BILLING" in text.upper():
        return "Google Cloud 專案還沒設定帳單（Google 地圖要有帳單才能用，每個月有免費額度）"
    if r.status_code == 429 or "RESOURCE_EXHAUSTED" in text:
        return "Google 地圖今天的額度用完了，請明天再試"
    return f"Google 地圖回應 {r.status_code}（{api}）"


def find_place(query: str) -> tuple[dict | None, str]:
    """老師說的地點 → {name, address, placeId, others:[…]}（others 是其他可能的地點，給老師確認用）。
    找不到或不能查時回 (None, 原因)。"""
    q = (query or "").strip()
    if not q:
        return None, "沒有給地點"
    if not api_key():
        return None, "沒有設定 GOOGLE_MAPS_API_KEY"
    with _lock:
        hit = _place_cache.get(q)
        if hit and time.time() - hit[0] < CACHE_SECONDS * 4:
            return hit[1], "" if hit[1] else "Google 地圖找不到這個地點"
    try:
        r = requests.post("https://places.googleapis.com/v1/places:searchText", timeout=TIMEOUT,
                          headers={"X-Goog-Api-Key": api_key(),
                                   "X-Goog-FieldMask": "places.id,places.displayName,places.formattedAddress"},
                          json={"textQuery": q, "languageCode": "zh-TW", "regionCode": "TW", "pageSize": 3})
    except requests.RequestException as e:
        _record(False, f"連不到 Google 地圖（{type(e).__name__}）")
        return None, "連不到 Google 地圖"
    if not r.ok:
        why = _google_error(r, "Places API (New)")
        _record(False, why)
        return None, why
    places = r.json().get("places") or []
    _record(True, f"找地點「{q}」")
    if not places:
        with _lock:
            _place_cache[q] = (time.time(), None)
        return None, "Google 地圖找不到這個地點"
    out = [{"name": (p.get("displayName") or {}).get("text") or q, "address": p.get("formattedAddress") or "", "placeId": p.get("id")}
           for p in places]
    best = {**out[0], "others": [f"{o['name']}（{o['address']}）" for o in out[1:]]}
    with _lock:
        _place_cache[q] = (time.time(), best)
    return best, ""


def _waypoint(place) -> dict:
    """地點可以是字串（地址、地名）或 find_place() 的結果（用 placeId 最準）。"""
    if isinstance(place, dict) and place.get("placeId"):
        return {"waypoint": {"placeId": place["placeId"]}}
    text = place.get("address") or place.get("name") if isinstance(place, dict) else str(place)
    return {"waypoint": {"address": text}}


def _key(place) -> str:
    return place.get("placeId") or place.get("address") or "" if isinstance(place, dict) else str(place).strip()


def travel_minutes(origins: list, destinations: list, mode: str, depart: datetime) -> tuple[dict, str]:
    """origins × destinations 每一段要幾分鐘：{(i, j): 分鐘或 None（沒有路線）}，和失敗原因（成功是空字串）。
    depart：大概幾點出發（UTC，要是未來的時間）。同樣的兩個地點 6 小時內用快取。"""
    mode = mode if mode in MODES else DEFAULT_MODE
    result, todo_o, todo_d = {}, [], []
    now = time.time()
    with _lock:
        for i, o in enumerate(origins):
            for j, d in enumerate(destinations):
                hit = _route_cache.get((_key(o), _key(d), mode))
                if hit and now - hit[0] < CACHE_SECONDS:
                    result[(i, j)] = hit[1]
                else:
                    if i not in todo_o:
                        todo_o.append(i)
                    if j not in todo_d:
                        todo_d.append(j)
    if not todo_o:
        return result, ""
    if not api_key():
        return result, "沒有設定 GOOGLE_MAPS_API_KEY"
    body = {"origins": [_waypoint(origins[i]) for i in todo_o], "destinations": [_waypoint(destinations[j]) for j in todo_d],
            "travelMode": MODES[mode][0], "languageCode": "zh-TW", "regionCode": "TW"}
    # 出發時間只給大眾運輸（要查那個時段的班次）。機車、開車、走路帶出發時間 Google 會回 400
    # （「Timestamp cannot be set for TRAFFIC_UNAWARE」）；改用即時路況（TRAFFIC_AWARE）是 Pro 等級，每月免費量只有一半，所以不用。
    if MODES[mode][0] == "TRANSIT":
        body["departureTime"] = depart.strftime("%Y-%m-%dT%H:%M:%SZ")
    try:
        r = requests.post("https://routes.googleapis.com/distanceMatrix/v2:computeRouteMatrix", json=body, timeout=TIMEOUT,
                          headers={"X-Goog-Api-Key": api_key(),
                                   "X-Goog-FieldMask": "originIndex,destinationIndex,duration,condition,status"})
    except requests.RequestException as e:
        _record(False, f"連不到 Google 地圖（{type(e).__name__}）")
        return result, "連不到 Google 地圖"
    if not r.ok:
        why = _google_error(r, "Routes API")
        _record(False, why)
        return result, why
    with _lock:
        for el in r.json():
            oi, di = todo_o[el.get("originIndex", 0)], todo_d[el.get("destinationIndex", 0)]
            secs = el.get("duration")
            minutes = None
            if el.get("condition") == "ROUTE_EXISTS" and secs:
                minutes = max(1, round(int(str(secs).rstrip("s")) / 60))
            result[(oi, di)] = minutes
            _route_cache[(_key(origins[oi]), _key(destinations[di]), mode)] = (time.time(), minutes)
    _record(True, f"算交通時間（{mode_label(mode)}，{len(todo_o) * len(todo_d)} 段）")
    return result, ""


def maps_link(origin, destination, mode: str) -> str:
    """Google 地圖的路線連結（給老師自己點開看，不用金鑰）。"""
    from urllib.parse import quote
    m = {"transit": "transit", "scooter": "two-wheeler", "drive": "driving", "walk": "walking", "bicycle": "bicycling"}.get(mode, "transit")
    text = lambda p: (f"{p.get('name', '')} {p.get('address', '')}".strip() if isinstance(p, dict) else str(p))
    return (f"https://www.google.com/maps/dir/?api=1&origin={quote(text(origin))}&destination={quote(text(destination))}"
            f"&travelmode={m}")
