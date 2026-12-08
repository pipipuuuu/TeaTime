# ======================================================================
# 檔案：backend-py/routers/ai.py
# 這是什麼：前端要「直接問 AI、拿回 JSON」時用的 API（目前是學生作業的 AI 出題、規劃教學方式）。
#          走和智能出題同一套 AIService：用 .env 的 Worker、Cloudflare 沒額度自動換 Gemini、錯誤是中文。
# ======================================================================
import json
import logging
from typing import Optional

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, Field

from services.ai_service import AIService, friendly_ai_error

router = APIRouter()
logger = logging.getLogger(__name__)


class JsonReq(BaseModel):
    system: str = ""
    content: str
    json_schema: Optional[dict] = Field(default=None, alias="schema")
    maxTokens: int = 2048
    aiFirst: Optional[str] = None   # 先用哪個 AI：gemini／cloudflare；不填或 auto 照 .env

    model_config = {"populate_by_name": True}


def _gemini_schema(s):
    """Gemini 的 responseSchema 不接受 additionalProperties，拿掉（其他欄位照舊）"""
    if isinstance(s, dict):
        return {k: _gemini_schema(v) for k, v in s.items() if k != "additionalProperties"}
    if isinstance(s, list):
        return [_gemini_schema(v) for v in s]
    return s


@router.post("/json")
def ask_json(req: JsonReq):
    ai = AIService()   # 每次請求各自一份（最近一次錯誤不會和別人的混在一起）；額度冷卻是大家共用的
    ai.choose_first(req.aiFirst)
    raw = ai._complete(req.system, req.content, _gemini_schema(req.json_schema), max(256, min(req.maxTokens, 8192)),
                       temperature=0.4, timeout=90)
    if not raw:
        logger.warning("AI（/api/ai/json）失敗：%s", ai.last_error)
        raise HTTPException(status_code=503, detail=friendly_ai_error(ai.last_error))
    try:
        data = json.loads(AIService._pick_json(raw))
    except ValueError:
        data = None
    if not isinstance(data, dict):
        logger.warning("AI（/api/ai/json）回傳格式不對：%s", raw[:300])
        raise HTTPException(status_code=502, detail="AI 沒有回傳正確的格式，請再試一次")
    return {"result": data}
