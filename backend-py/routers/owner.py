# ======================================================================
# 檔案：backend-py/routers/owner.py
# 這是什麼：一般 REST API（教材庫、智能出題）用來知道「現在是哪位老師」，每位老師只看得到自己的資料。
#          前端在 services/api.js 帶 X-TeaTime-Session（Google 登入憑證）或 X-TeaTime-Teacher（訪客示範）。
# ======================================================================
from fastapi import Header, HTTPException

from mcp_servers.identity import demo_actor_allowed, verify_session


# 現在是哪位老師：Google 登入過的看登入憑證；訪客示範模式才相信瀏覽器帶的老師 id
def current_teacher(x_teatime_session: str = Header(""), x_teatime_teacher: str = Header("")) -> str:
    if x_teatime_session:
        v = verify_session(x_teatime_session)
        if not v:
            raise HTTPException(401, "登入已經過期，請重新用 Google 登入")
        if v.get("role") != "teacher":
            raise HTTPException(403, "教材庫只開放給老師")
        return str(v["id"])
    if demo_actor_allowed() and x_teatime_teacher.strip():
        return x_teatime_teacher.strip()
    raise HTTPException(401, "請先登入")
