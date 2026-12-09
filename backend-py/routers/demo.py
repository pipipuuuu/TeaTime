# ======================================================================
# 檔案：backend-py/routers/demo.py
# 這是什麼：重設訪客「王老師」的示範資料（劇本在 services/demo_story.py）。
#   POST /api/demo/reset            訪客王老師登入時前端會呼叫：距上次重設超過 10 分鐘才真的重設
#                                   （demo 時開好幾個分頁、每個都要登入一次，不會互相把剛操作的東西洗掉）
#   POST /api/demo/reset {force:true}  「個人檔案」的「重設示範資料」按鈕：馬上重設
# 只有訪客示範模式開著（TEATIME_ALLOW_DEMO_ACTOR 不是 0）、而且是訪客王老師才能用；Google 登入的老師不能用。
# ======================================================================
import logging
import threading
from datetime import timedelta

from fastapi import APIRouter, Header, HTTPException
from pydantic import BaseModel

from mcp_servers.common import db_session, iso, utcnow
from mcp_servers.identity import demo_actor_allowed
from services import demo_story

log = logging.getLogger(__name__)
router = APIRouter()
_lock = threading.Lock()  # 好幾個分頁同時登入時，一次只重設一個
MIN_GAP = timedelta(seconds=20)  # 按鈕連按：20 秒內只重設一次


class ResetIn(BaseModel):
    force: bool = False


@router.post("/reset")
def reset_demo(body: ResetIn = ResetIn(), x_teatime_teacher: str = Header(""), x_teatime_session: str = Header("")):
    if not demo_actor_allowed():
        raise HTTPException(403, "訪客示範模式已關閉（TEATIME_ALLOW_DEMO_ACTOR=0），不能重設示範資料。")
    if x_teatime_session or x_teatime_teacher.strip() != demo_story.T:
        raise HTTPException(403, "只有訪客「王老師」可以重設示範資料。請登出後用訪客老師登入。")
    with _lock, db_session() as db:
        last, now = demo_story.last_reset(db), utcnow()
        wait = MIN_GAP if body.force else demo_story.AUTO_RESET_AFTER
        if last and now - last < wait:
            return {"reset": False, "lastReset": iso(last),
                    "message": "剛剛才重設過，資料已經是示範劇本的樣子。" if body.force
                    else "10 分鐘內重設過，這次登入不重設（要馬上重設請到「個人檔案」按「重設示範資料」）。"}
        try:
            summary = demo_story.reset(db)
        except Exception as e:  # 重設失敗不要讓登入卡住：回傳原因，前端照樣進入系統
            db.rollback()
            log.exception("重設示範資料失敗")
            raise HTTPException(500, f"重設示範資料失敗：{e}。資料沒有改動，可以再按一次；一直失敗請看 /api/health 資料庫是否正常。")
        log.info("重設王老師示範資料：%s", summary)
        return {"reset": True, "lastReset": iso(utcnow()), "summary": summary,
                "message": f"示範資料已重設：{summary['classes']} 堂課、{summary['assignments']} 份作業、{summary['questions']} 則學生提問。"}
