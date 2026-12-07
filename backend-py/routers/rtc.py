# ======================================================================
# 檔案：backend-py/routers/rtc.py
# 這是什麼：線上上課的「連線訊號」轉送站。老師端（ClassroomView）和星星助教要建立視訊（WebRTC）前，
#   得先交換 offer／answer／ICE 這些連線資訊；以前用瀏覽器的 BroadcastChannel，只能在同一台電腦同一個瀏覽器。
#   現在雙方都把訊號 POST 到這裡，另一邊用「長輪詢」（最多等 20 秒）收，就能跨裝置上課。
#   視訊本身還是兩台裝置直接連（P2P），不經過這裡。
#   /ice 給連線要用的 STUN（找到自己的對外位址）；有設 Cloudflare TURN 金鑰時也給 TURN（連不上時中轉）。
# 權限：身分和 MCP 一樣用 _meta（登入憑證或訪客示範身分），只有這堂課的老師和學生能進這間教室。
# 限制：訊號存在記憶體，後端只能跑一個程序（Render 免費方案本來就是一個）。
# ======================================================================
import asyncio
import logging
import os
import time
from collections import deque

import requests
from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, Field

from models import ClassEntity
from mcp_servers.common import db_session
from mcp_servers.security import actor_from_meta, student_of, teacher_subjects

router = APIRouter()
log = logging.getLogger(__name__)

KEEP_SECONDS = 30      # 訊號只留 30 秒（對方連線慢、輪詢剛好斷一下時還收得到）
MAX_PER_ROOM = 300
WAIT_SECONDS = 20      # 長輪詢最多等多久（Cloudflare、Render 都不會在這之前切斷）
AUTH_CACHE_SECONDS = 300

_last_seq = 0
_rooms: dict[str, deque] = {}            # room → deque[(seq, time, sender, msg)]
_waiters: dict[str, asyncio.Condition] = {}
_auth_ok: dict[tuple, float] = {}        # (身分, room) → 驗過的時間


class SignalReq(BaseModel):
    meta: dict = Field(default_factory=dict)   # 和 MCP 的 _meta 一樣：teatime/actor、teatime/session
    sender: str = Field(min_length=4, max_length=64)  # 這個視窗自己的隨機 id，收訊號時排除自己送的
    msg: dict | None = None
    after: int = 0


def _authorize(meta: dict, room: str) -> None:
    """只有這堂課的老師和學生能進教室。room 是課程 id；沒有排課直接上課時，老師端用學生 id。"""
    actor = actor_from_meta(meta)
    if not actor:
        raise HTTPException(401, "請先登入")
    key = (actor.role, actor.id, actor.accounts, room)
    if time.time() - _auth_ok.get(key, 0) < AUTH_CACHE_SECONDS:
        return
    with db_session() as db:
        c = db.get(ClassEntity, room)
        if c:
            ok = (actor.role == "teacher" and c.teacher_id == actor.id) or \
                 (actor.role == "student" and (me := student_of(db, actor)) is not None and me.id == c.student_id)
        else:  # 不是課程 id：老師直接幫學生上課時用學生 id 當教室
            ok = (actor.role == "teacher" and bool(teacher_subjects(db, actor.id, room))) or \
                 (actor.role == "student" and (me := student_of(db, actor)) is not None and me.id == room)
    if not ok:
        raise HTTPException(403, "這不是你的課，不能進這間教室")
    _auth_ok[key] = time.time()


def _prune(q: deque) -> None:
    cutoff = time.time() - KEEP_SECONDS
    while q and (q[0][1] < cutoff or len(q) > MAX_PER_ROOM):
        q.popleft()


def _cond(room: str) -> asyncio.Condition:
    if room not in _waiters:
        _waiters[room] = asyncio.Condition()
    return _waiters[room]


@router.post("/{room}/send")
async def send(room: str, req: SignalReq):
    _authorize(req.meta, room)
    if not req.msg:
        raise HTTPException(400, "沒有訊號內容")
    q = _rooms.setdefault(room, deque())
    _prune(q)
    global _last_seq
    _last_seq += 1
    seq = _last_seq
    q.append((seq, time.time(), req.sender, req.msg))
    cond = _cond(room)
    async with cond:
        cond.notify_all()
    return {"seq": seq}


@router.post("/{room}/poll")
async def poll(room: str, req: SignalReq):
    """收對方送的訊號（seq 比 after 新、不是自己送的）。沒有新的就等最多 20 秒。回傳的 seq 下次當 after 帶回來。
    after<0：剛進教室，馬上回目前的 seq、不給舊訊號（之前那次連線的 offer、離開、下課會讓新連線一直重來）。"""
    _authorize(req.meta, room)
    if req.after < 0:
        return {"msgs": [], "seq": _last_seq}
    deadline = time.monotonic() + WAIT_SECONDS
    cond = _cond(room)
    while True:
        q = _rooms.get(room) or deque()
        _prune(q)
        latest = q[-1][0] if q else req.after
        msgs = [{"seq": s, "msg": m} for s, _, who, m in q if s > req.after and who != req.sender]
        left = deadline - time.monotonic()
        if msgs or left <= 0:
            return {"msgs": msgs, "seq": max(latest, req.after)}
        try:
            async with cond:
                await asyncio.wait_for(cond.wait(), timeout=left)
        except asyncio.TimeoutError:
            pass


# ---- 連線要用的 ICE 伺服器 ----
STUN = [{"urls": ["stun:stun.cloudflare.com:3478", "stun:stun.l.google.com:19302"]}]
_turn_cache: dict = {"t": 0, "servers": None}


def _cloudflare_turn() -> list | None:
    """有設 CLOUDFLARE_TURN_KEY_ID、CLOUDFLARE_TURN_KEY_API_TOKEN 時，向 Cloudflare 要一組 TURN 帳密（12 小時有效，快取 6 小時）。
    手機網路、學校網路常常 P2P 直連不上，有 TURN 才能中轉。沒設就只用 STUN。"""
    key_id, token = os.getenv("CLOUDFLARE_TURN_KEY_ID", "").strip(), os.getenv("CLOUDFLARE_TURN_KEY_API_TOKEN", "").strip()
    if not key_id or not token:
        return None
    if _turn_cache["servers"] and time.time() - _turn_cache["t"] < 6 * 3600:
        return _turn_cache["servers"]
    try:
        r = requests.post(f"https://rtc.live.cloudflare.com/v1/turn/keys/{key_id}/credentials/generate-ice-servers",
                          headers={"Authorization": f"Bearer {token}"}, json={"ttl": 12 * 3600}, timeout=8)
        r.raise_for_status()
        servers = r.json().get("iceServers")
        servers = servers if isinstance(servers, list) else [servers] if servers else None
        if servers:
            _turn_cache.update(t=time.time(), servers=servers)
        return servers
    except Exception as e:  # TURN 拿不到就退回只用 STUN，不要讓上課整個失敗
        log.warning("Cloudflare TURN 帳密拿不到：%s", e)
        return None


class IceReq(BaseModel):
    meta: dict = Field(default_factory=dict)


@router.post("/ice")
def ice(req: IceReq):
    if not actor_from_meta(req.meta):
        raise HTTPException(401, "請先登入")
    turn = _cloudflare_turn()
    return {"iceServers": (turn or []) + STUN, "turn": bool(turn)}
