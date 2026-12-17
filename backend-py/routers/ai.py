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

import os
import requests

from services.ai_service import AIService, friendly_ai_error, gemini_keys

router = APIRouter()
logger = logging.getLogger(__name__)


class JsonReq(BaseModel):
    system: str = ""
    content: str
    json_schema: Optional[dict] = Field(default=None, alias="schema")
    maxTokens: int = 2048
    aiFirst: Optional[str] = None   # 先用哪個 AI：atp（老師的付費 AI）／gemini／cloudflare；不填或 auto 照 .env

    model_config = {"populate_by_name": True}


def _gemini_schema(s):
    """Gemini 的 responseSchema 不接受 additionalProperties，拿掉（其他欄位照舊）"""
    if isinstance(s, dict):
        return {k: _gemini_schema(v) for k, v in s.items() if k != "additionalProperties"}
    if isinstance(s, list):
        return [_gemini_schema(v) for v in s]
    return s


@router.get("/status")
def ai_status():
    """出題畫面「先用哪個 AI」顯示用：現在實際先用哪個 AI、老師的付費 AI 今天用了多少。
    不呼叫任何 AI、不花錢（只看設定和資料庫的用量紀錄）。"""
    from services import atp
    ai = AIService()
    why = atp.usable("gen") if atp.key() else "沒有設定"
    st = atp.status()
    main = ai.provider if (ai.provider != "atp" or why is None) else ai.free_first
    return {"main": main, "free_first": ai.free_first,
            "paid": {"configured": st["configured"], "available": why is None, "reason": why or "",
                     "model": st["models"]["gen"], "spent": round(st["spent"], 4), "cap": st["cap"]}}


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
    # provider：這次是哪一個 AI 回答的（課後出題的驗證代理要用「另一個」AI 驗，和智能出題一樣交叉驗證）
    return {"result": data, "provider": ai.last_provider}


# 給負責部署的人看：Gemini 為什麼不能用（讀圖出題只能用 Gemini）。每把金鑰各問一句很短的話，
# 只顯示金鑰最後 4 碼，不會露出金鑰本身。網址：/api/ai/gemini-status
_WHY = {401: "金鑰錯誤或沒有權限", 403: "金鑰錯誤、沒有權限，或這把金鑰沒開 Gemini API",
        404: "模型名稱不對（GEMINI_MODEL）", 429: "今天的免費額度用完了（或太頻繁）",
        400: "請求被拒（金鑰格式不對，或伺服器所在地區不能用 Gemini）"}


@router.get("/gemini-status")
def gemini_status():
    model = os.getenv("GEMINI_MODEL", "").strip() or "gemini-3.5-flash-lite"
    url = f"https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent"
    keys = gemini_keys()
    out = []
    for i, key in enumerate(keys, 1):
        try:
            r = requests.post(url, timeout=20, headers={"Content-Type": "application/json", "x-goog-api-key": key},
                              json={"contents": [{"role": "user", "parts": [{"text": "回覆 OK"}]}],
                                    "generationConfig": {"maxOutputTokens": 5}})
            ok = r.status_code == 200
            why = "可以用" if ok else _WHY.get(r.status_code, f"Google 回應 {r.status_code}")
            if not ok:
                try:   # Google 自己的英文原因（不含金鑰）
                    why += "：" + str(r.json().get("error", {}).get("message", ""))[:160]
                except Exception:
                    pass
        except Exception as e:
            ok, why = False, f"連不到 Google（{type(e).__name__}）"
        out.append({"key": f"第 {i} 把（…{key[-4:]}）", "ok": ok, "status": why})
    return {"model": model, "keys": len(keys), "results": out,
            "summary": ("沒有設定 GEMINI_API_KEY" if not keys else
                        "Gemini 可以用" if any(x["ok"] for x in out) else "所有 Gemini 金鑰都不能用，讀圖出題會失敗")}
