# ======================================================================
# 檔案：backend-py/routers/agent.py
# 這是什麼：AI 助理的 HTTP API。老師端「AI 助理」頁（AssistantView.jsx）呼叫這裡，這裡再交給 agent/orchestrator.py。
#     POST /api/agent/chat     老師問問題
#     POST /api/agent/approve  老師核准（或拒絕）AI 想做的寫入動作
#     GET  /api/agent/status   現在用哪個 LLM、每個 server 怎麼連的、有幾個工具
#     GET  /api/agent/audit    server 端的稽核紀錄
# 對應課程（PPT）：【第 9 週 P10】身分驗證；【第 9 週 P36】稽核；【第 5 週 P33】誰可以讀稽核日誌（目前沒有限制，見報告建議）
# ======================================================================
"""AI 助理 API。老師端「AI 助理」頁呼叫這裡；這裡再用 MCP client 呼叫各個 MCP server。"""
from typing import Literal, Optional

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel

from agent import assistant, host, llm
from mcp_servers.common import db_session, iso
from mcp_servers.identity import demo_actor_allowed, verify_session
from models import AuditLogEntity

router = APIRouter()


class Actor(BaseModel):
    role: Literal["teacher", "student", "parent"]
    id: str
    student_id: Optional[str] = None
    session: Optional[str] = None  # Google 登入後的登入憑證；有的話以憑證裡的身分為準


class ChatMessage(BaseModel):
    role: Literal["user", "assistant"]
    content: str


class ChatReq(BaseModel):
    message: str
    actor: Actor
    history: list[ChatMessage] = []


class ApproveReq(BaseModel):
    conversation_id: str
    approved: list[str] = []


# 【第 9 週 P10】有 Google 登入憑證就以憑證為準（瀏覽器寫的身分不算數）
def verified_actor(actor: Actor) -> dict:
    """有登入憑證就用憑證裡的身分（並把憑證一起交給 MCP server 再驗一次）；沒有就是訪客示範身分。"""
    if actor.session:
        v = verify_session(actor.session)
        if not v:
            raise HTTPException(401, "登入已經過期，請重新用 Google 登入")
        return {k: v[k] for k in ("role", "id", "student_id") if v.get(k)} | {"session": actor.session}
    if not demo_actor_allowed():
        raise HTTPException(401, "請先用 Google 登入")
    return actor.model_dump(exclude_none=True)


@router.post("/chat")
async def chat(req: ChatReq):
    actor = verified_actor(req.actor)
    if actor["role"] != "teacher":
        raise HTTPException(403, "AI 助理目前只開放給老師")
    if not req.message.strip():
        raise HTTPException(400, "問題不能是空的")
    return await assistant.ask(req.message.strip(), actor, [m.model_dump() for m in req.history])


@router.post("/approve")
async def approve(req: ApproveReq):
    return await assistant.approve(req.conversation_id, req.approved)


@router.get("/status")
def status():
    return {"llm": llm.provider(), "servers": host.transport, "tools": len(host.tools)}


@router.get("/audit")
def audit(limit: int = 100):
    """server 端的稽核紀錄（每一次工具呼叫，不管是誰、從哪個 client 來）。"""
    with db_session() as db:
        rows = db.query(AuditLogEntity).order_by(AuditLogEntity.id.desc()).limit(min(limit, 500)).all()
        return {"logs": [{"id": r.id, "at": iso(r.at), "server": r.server, "tool": r.tool, "role": r.actor_role,
                          "actor": r.actor_id, "ok": r.ok, "approved": r.approved, "code": r.code, "detail": r.detail,
                          "ms": r.ms} for r in rows]}
