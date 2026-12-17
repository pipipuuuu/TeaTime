# ======================================================================
# 檔案：backend-py/services/atp.py
# 這是什麼：老師提供的付費 AI（atptoken.ai，一把金鑰可以叫很多家的模型）。
#   老師的規則：不可以用中國大陸的模型（Qwen、DeepSeek、GLM、Kimi、MiniMax…）、從最便宜的開始用、只能用在專題、經費有限。
#   所以這裡管四件事：
#     1. 模型白名單：只允許下面 PRICES 列的美國模型；中國大陸模型的名字一律拒絕（就算 .env 設了也不叫）。
#     2. 每日花費上限（ATP_DAILY_USD，預設 1 美元）：今天花超過就不用付費 AI，自動改用免費的 Cloudflare／Gemini。
#     3. 用量紀錄：每次呼叫照回應的 usage 算錢，記進資料庫 ai_usage（健康檢查頁顯示今天用了多少）。
#     4. 錯誤：402 點數用完 → 1 小時內不再叫（不重試）；403 模型沒開通 → 那個模型 1 小時內不再叫。
#   一定送 stream: false（atptoken 預設是 true，和 OpenAI 相反）；思考調到最低（思考的字也算錢）。
#   入口依模型不同（打錯回 422）：gpt 走 /v1/chat/completions、claude 走 /v1/messages、gemini 走 /v1/models/{模型}:generateContent。
#   健康檢查頁不可以呼叫這裡的 chat（每 60 秒叫一次會一直花錢），只能看 status()。
# ======================================================================
import logging
import os
import re
import threading
import time
from datetime import datetime, timedelta, timezone
from typing import Dict, List, Optional, Tuple

import requests

logger = logging.getLogger(__name__)

TW = timezone(timedelta(hours=8))

# 白名單＋價格（USD／每百萬 token：輸入、輸出）。2026-12-17 照 atptoken 價格表抄的；換模型前先確認價格。
# 都是美國公司的模型，而且是最便宜的幾個。不在這裡的模型一律不叫（避免不小心用到貴 100 倍的旗艦模型）。
PRICES: Dict[str, Tuple[float, float]] = {
    "gpt-6-luna": (0.10, 0.50),              # OpenAI
    "claude-haiku-5-5": (0.10, 0.50),        # Anthropic（輸入超過 10 萬 token 那一次整次 5 倍價，見 cost()）
    "gpt-5.6-luna": (0.20, 1.20),            # OpenAI
    "gemini-3-5-flash-lite": (0.30, 2.50),   # Google
}
# 中國大陸的模型（老師規定專題完全不能用）：名字裡有這些字就拒絕
CHINA = re.compile(r"qwen|deepseek|glm|zhipu|kimi|moonshot|minimax|seedance|doubao|ernie|hunyuan|baichuan|yi-large|step-\d", re.I)

# 每個用途用哪個模型（可以在 .env 改，但只能改成白名單裡的）。驗算和出題要不同公司，驗算才是獨立的。
ROLES = {
    "gen": ("ATP_MODEL", "gpt-6-luna"),                     # 出題、成效分析、家長報告
    "verify": ("ATP_VERIFY_MODEL", "claude-haiku-5-5"),     # 驗算（和出題不同公司）
    "review": ("ATP_REVIEW_MODEL", "gemini-3-5-flash-lite"),  # 國文逐一選項複審、題組洩題、重複檢查（免費 Gemini 沒額度時才用）
    "agent": ("ATP_AGENT_MODEL", "gpt-6-luna"),             # AI 助理
}
ROLE_NAMES = {"gen": "出題", "verify": "驗算", "review": "複審", "agent": "AI 助理"}

BLOCK_SECONDS = 3600  # 402（點數用完）、403（模型沒開通）之後多久不再叫


class AtpError(Exception):
    """kind：nokey 沒設金鑰／model 模型不合規定／budget 今天上限到了／credit 點數用完(402)／
    forbidden 模型沒開通(403)／rate 太頻繁(429)／error 其他"""
    def __init__(self, kind: str, msg: str, wait: float = 0):
        super().__init__(msg)
        self.kind, self.wait = kind, wait


def key() -> str:
    return (os.getenv("ATP_API_KEY") or "").strip()


def base_url() -> str:
    return (os.getenv("ATP_BASE_URL") or "https://api.atptoken.ai/v1").rstrip("/")


def daily_cap() -> float:
    try:
        return max(0.0, float(os.getenv("ATP_DAILY_USD") or "1"))
    except ValueError:
        return 1.0


def model_for(role: str) -> str:
    env, default = ROLES.get(role, ROLES["gen"])
    return (os.getenv(env) or "").strip() or default


def model_problem(model: str) -> Optional[str]:
    """模型合不合規定；合規定回 None"""
    if CHINA.search(model or ""):
        return f"「{model}」是中國大陸的模型，老師規定專題不可以用"
    if model not in PRICES:
        return f"「{model}」不在白名單（{'、'.join(PRICES)}），怕用到貴的模型，不叫"
    return None


def cost(model: str, prompt_tokens: int, completion_tokens: int) -> float:
    """這次呼叫花了幾美元"""
    pin, pout = PRICES.get(model, (0.0, 0.0))
    if model.startswith("claude-haiku-5") and prompt_tokens > 100_000:   # Haiku 5.5：輸入超過 10 萬 token 整次 5 倍價
        pin, pout = pin * 5, pout * 5
    return (prompt_tokens * pin + completion_tokens * pout) / 1_000_000


def today() -> str:
    return datetime.now(TW).strftime("%Y-%m-%d")


# ── 狀態（這台伺服器記憶體裡；用量本身記在資料庫）──────────────────────────
_lock = threading.Lock()
_blocked: Dict[str, Tuple[float, str]] = {}   # "*"＝整把金鑰（402）或模型名稱（403）→ (到什麼時候, 原因)
_spent_cache: Tuple[str, float, float] = ("", 0.0, 0.0)   # (日期, 金額, 查資料庫的時間)
_last_error: Optional[str] = None
_no_effort: set = set()   # 不接受 reasoning_effort 的模型（拒絕過一次就不再送）
_no_format: set = set()   # 不接受 response_format 的模型


def _block(what: str, why: str, seconds: int = BLOCK_SECONDS) -> None:
    _blocked[what] = (time.time() + seconds, why)


def _block_reason(model: str) -> Optional[str]:
    now = time.time()
    for what in ("*", model):
        until, why = _blocked.get(what, (0, ""))
        if until > now:
            return why
    return None


def spent_today(fresh: bool = False) -> float:
    """今天（台灣時間）付費 AI 已經花了幾美元。資料庫最多 10 秒查一次（線上可能有好幾台伺服器，都記在同一個資料庫）"""
    global _spent_cache
    day, usd, at = _spent_cache
    if not fresh and day == today() and time.time() - at < 10:
        return usd
    try:
        from sqlalchemy import func
        from database import SessionLocal
        from models import AiUsageEntity
        db = SessionLocal()
        try:
            micros = db.query(func.coalesce(func.sum(AiUsageEntity.usd_micros), 0)).filter(AiUsageEntity.day == today()).scalar()
        finally:
            db.close()
        # PostgreSQL 的 SUM 回傳 Decimal（SQLite 回 int）：一定轉成 float，不然和 float 相加會 TypeError
        # （12/18 線上實測：每一次出題都因為這行失敗）
        usd = float(micros or 0) / 1_000_000
    except Exception as e:   # 查不到就照記憶體裡的數字（不要因為查不到就放行無限花）
        logger.warning("查付費 AI 今天用量失敗：%s", e)
        usd = usd if day == today() else 0.0
    _spent_cache = (today(), usd, time.time())
    return usd


def _record(model: str, role: str, pt: int, ct: int, usd: float) -> None:
    global _spent_cache
    with _lock:
        day, spent, at = _spent_cache
        _spent_cache = (today(), float(spent if day == today() else 0.0) + float(usd), at)
    try:
        from database import SessionLocal
        from models import AiUsageEntity
        db = SessionLocal()
        try:
            db.add(AiUsageEntity(day=today(), model=model, role=role, prompt_tokens=pt, completion_tokens=ct,
                                 usd_micros=round(usd * 1_000_000)))
            db.commit()
        finally:
            db.close()
    except Exception as e:
        logger.warning("付費 AI 用量沒記到資料庫（金額已算進這台伺服器的今日用量）：%s", e)


def usable(role: str) -> Optional[str]:
    """這個用途現在能不能用付費 AI；能用回 None，不能用回原因（給 last_error、健康檢查頁）"""
    if not key():
        return "沒有設定 ATP_API_KEY"
    model = model_for(role)
    why = model_problem(model) or _block_reason(model)
    if why:
        return why
    if spent_today() >= daily_cap():
        return f"今天付費 AI 已經用了 ${spent_today():.3f}，到每日上限 ${daily_cap():.2f}，明天再用（先用免費的）"
    return None


def family(model: str) -> str:
    """atptoken 依模型分三種入口（打錯會回 422）：Claude 走 Anthropic 格式、Gemini 走 Gemini 格式、其他走 OpenAI 格式"""
    return "anthropic" if model.startswith("claude-") else "gemini" if model.startswith("gemini-") else "openai"


def _request(fam: str, model: str, messages: List[dict], max_tokens: int, temperature: float,
             json_mode: bool, tools: Optional[list], images: Optional[list] = None) -> Tuple[str, dict]:
    """組出這一種入口的網址和內容（都一定送 stream: false；思考預設關掉）"""
    system = "\n\n".join(m["content"] for m in messages if m.get("role") == "system" and m.get("content"))
    convo = [m for m in messages if m.get("role") != "system"]
    # 思考強度：預設 low。實測（12/17，gpt-6-luna）：送 none／minimal 反而轉到會思考的版本，
    # 出題一次思考 2,000～5,000 token（佔輸出 83%）；送 low 完全沒有思考、輸出也最短
    effort = (os.getenv("ATP_REASONING") or "low").strip()
    if fam == "openai":
        payload: dict = {"model": model, "stream": False, "messages": messages,
                         "max_completion_tokens": max_tokens, "temperature": temperature}
        if effort and model not in _no_effort:
            payload["reasoning_effort"] = effort
        # 不送 response_format：實測（12/17）gpt-6-luna 開 JSON 模式，平台在背後多塞約 4,400 個輸入 token
        # （一句話從 39 變 4,459，貴 70 倍）。我們的提示詞已經要求回 JSON，回來也會自己挑出 JSON，不需要它
        if tools:
            payload["tools"], payload["tool_choice"] = tools, "auto"
        return f"{base_url()}/chat/completions", payload
    if fam == "anthropic":   # Anthropic 格式：不送 thinking 就不會思考
        # 不送 temperature：實測 claude-haiku-5-5 回 400「does not support non-default temperature」
        payload = {"model": model, "stream": False, "max_tokens": max_tokens,
                   "messages": [{"role": "assistant" if m["role"] == "assistant" else "user", "content": m.get("content") or ""}
                                for m in convo]}
        if system:
            payload["system"] = system
        return f"{base_url()}/messages", payload
    gen: dict = {"maxOutputTokens": max_tokens, "temperature": temperature}   # Gemini 格式
    if json_mode:
        gen["responseMimeType"] = "application/json"
    if effort in ("none", "low", "minimal") and model not in _no_effort:   # Gemini：thinkingBudget 0 實測沒有思考
        gen["thinkingConfig"] = {"thinkingBudget": 0}
    payload = {"contents": [{"role": "model" if m["role"] == "assistant" else "user", "parts": [{"text": m.get("content") or ""}]}
                            for m in convo], "generationConfig": gen}
    if images and payload["contents"]:   # 看圖：圖片放在最後一則使用者訊息的文字前面（和免費 Gemini 的做法一樣）
        payload["contents"][-1]["parts"] = ([{"inline_data": {"mime_type": im.get("mime") or "image/jpeg", "data": im["data"]}}
                                             for im in images] + payload["contents"][-1]["parts"])
    if system:
        payload["systemInstruction"] = {"parts": [{"text": system}]}
    return f"{base_url()}/models/{model}:generateContent", payload


def _text_of(content) -> str:
    """OpenAI 格式的 message.content 可能是字串，也可能是分段的列表（開了思考的模型常回
    [{"type": "reasoning", …}, {"type": "text", "text": "…"}]）。只取文字段，思考的內容不要。
    以前直接當字串用，列表一來就 'list' object has no attribute 'strip'，整份出題變成「系統發生問題」"""
    if isinstance(content, str):
        return content
    if isinstance(content, list):
        out = []
        for p in content:
            if isinstance(p, str):
                out.append(p)
            elif isinstance(p, dict) and p.get("type", "text") in ("text", "output_text") and isinstance(p.get("text"), str):
                out.append(p["text"])
        return "".join(out)
    return ""


def _parse(fam: str, data: dict) -> Tuple[str, list, int, int, int]:
    """回傳 (文字, 工具呼叫, 輸入 token, 輸出 token（含思考）, 思考 token)"""
    if fam == "anthropic":
        text = "".join(b.get("text") or "" for b in data.get("content") or [] if isinstance(b, dict) and b.get("type") == "text")
        u = data.get("usage") or {}
        pt = int(u.get("input_tokens") or 0) + int(u.get("cache_read_input_tokens") or 0) + int(u.get("cache_creation_input_tokens") or 0)
        return text, [], pt, int(u.get("output_tokens") or 0), 0
    if fam == "gemini":
        parts = (((data.get("candidates") or [{}])[0].get("content") or {}).get("parts")) or []
        text = "".join(p.get("text") or "" for p in parts if isinstance(p, dict) and not p.get("thought"))
        u = data.get("usageMetadata") or {}
        think = int(u.get("thoughtsTokenCount") or 0)
        return text, [], int(u.get("promptTokenCount") or 0), int(u.get("candidatesTokenCount") or 0) + think, think
    msg = ((data.get("choices") or [{}])[0].get("message")) or {}
    u = data.get("usage") or {}
    think = int(((u.get("completion_tokens_details") or {}).get("reasoning_tokens")) or 0)
    return _text_of(msg.get("content")), msg.get("tool_calls") or [], int(u.get("prompt_tokens") or 0), int(u.get("completion_tokens") or 0), think


def chat(role: str, messages: List[dict], *, max_tokens: int = 2048, temperature: float = 0.3,
         json_mode: bool = False, tools: Optional[list] = None, timeout: int = 180,
         images: Optional[list] = None) -> dict:
    """呼叫一次付費 AI。回傳 {"content", "tool_calls", "model", "usd", ...}；不能用或失敗丟 AtpError。
    images：看圖（[{mime, data(base64)}]，附在最後一則使用者訊息前面），只有 Gemini 系列可以（讀課本裡的圖）。"""
    global _last_error
    model = model_for(role)
    why = usable(role)
    if why:
        kind = ("nokey" if not key() else "model" if model_problem(model) else "budget" if "上限" in why
                else "forbidden" if _block_reason(model) and not _block_reason("*") else "credit")
        raise AtpError(kind, why)
    fam = family(model)
    if tools and fam != "openai":
        raise AtpError("model", f"「{model}」在這裡不能用工具呼叫（AI 助理請用 gpt 系列）")
    if images and fam != "gemini":
        raise AtpError("model", f"「{model}」在這裡不能看圖（看圖請用 gemini 系列）")
    headers = {"Authorization": f"Bearer {key()}", "x-api-key": key(), "x-goog-api-key": key(),
               "anthropic-version": "2023-06-01", "Content-Type": "application/json"}
    for _ in range(3):   # 只為了拿掉模型不收的欄位再送；其他錯誤不在這裡重試
        url, payload = _request(fam, model, messages, max_tokens, temperature, json_mode, tools, images)
        try:
            resp = requests.post(url, json=payload, headers=headers, timeout=timeout)
        except Exception as e:
            _last_error = f"連不到付費 AI：{type(e).__name__}"
            raise AtpError("error", _last_error)
        text = resp.text[:400]
        low = text.lower()
        if resp.status_code == 400 and model not in _no_effort and ("reasoning" in low or "thinking" in low):
            _no_effort.add(model)
            logger.warning("付費 AI %s 不收關掉思考的參數，改不送", model)
            continue
        if resp.status_code == 400 and json_mode and model not in _no_format and ("response_format" in text or "json" in low):
            _no_format.add(model)
            continue
        break
    if resp.status_code == 402:
        _block("*", "老師的付費 AI 點數用完了（402），請通知老師；先用免費的 Cloudflare／Gemini")
        _last_error = _blocked["*"][1]
        logger.error("付費 AI 點數用完（402）：%s", text)
        raise AtpError("credit", _last_error)
    if resp.status_code == 403:
        _block(model, f"老師的付費 AI 沒有開通「{model}」（403），請改 .env 的模型或請老師開通")
        _last_error = _blocked[model][1]
        logger.error("付費 AI 模型沒開通（403）：%s", text)
        raise AtpError("forbidden", _last_error)
    if resp.status_code == 429:
        try:
            wait = float(resp.headers.get("Retry-After") or 30)
        except ValueError:
            wait = 30
        _last_error = f"付費 AI 太頻繁或暫時沒有容量（429），{int(wait)} 秒後再試"
        raise AtpError("rate", _last_error, wait=wait)
    if resp.status_code == 401:
        _block("*", "付費 AI 金鑰錯誤或停用了（401）：檢查 ATP_API_KEY 有沒有貼完整（atp- 開頭）")
        _last_error = _blocked["*"][1]
        raise AtpError("credit", _last_error)
    if resp.status_code == 400 and ("555420" in text or "independently manages" in text):
        # 實測（12/17）：atptoken 把 Claude 轉到 Azure，偶爾被 Anthropic 拒絕。不收費，但每題都撞會很慢：這個模型先停 10 分鐘
        _block(model, f"「{model}」這次被平台拒絕（Claude 走 Azure 的存取問題），10 分鐘內先用別的 AI", 600)
        _last_error = _blocked[model][1]
        logger.warning("付費 AI %s 被拒絕（Azure 存取）：%s", model, text[:200])
        raise AtpError("forbidden", _last_error)
    if resp.status_code != 200:
        _last_error = f"付費 AI 錯誤（{resp.status_code}）：{text[:150]}"
        logger.error("付費 AI 錯誤 %d：%s", resp.status_code, text)
        raise AtpError("error", _last_error)
    try:
        data = resp.json()
    except ValueError:
        _last_error = "付費 AI 回的不是 JSON（可能收到串流格式）"
        raise AtpError("error", _last_error)
    try:
        content, calls, pt, ct, thinking = _parse(fam, data)
    except Exception as e:   # 回應格式和預期不一樣：當作這次不能用（改用免費的），不要讓整份出題當掉
        _last_error = f"付費 AI 回應的格式看不懂（{type(e).__name__}）"
        logger.error("付費 AI 回應格式看不懂：%s：%s", e, text)
        raise AtpError("error", _last_error)
    usd = cost(model, pt, ct)
    _record(model, role, pt, ct, usd)
    logger.info("付費 AI %s（%s）：輸入 %d、輸出 %d（思考 %d）token，$%.5f；今天共 $%.4f",
                model, ROLE_NAMES.get(role, role), pt, ct, thinking, usd, spent_today())
    _last_error = None
    return {"content": content, "tool_calls": calls, "model": model, "usd": usd,
            "prompt_tokens": pt, "completion_tokens": ct, "reasoning_tokens": thinking}


def status() -> dict:
    """健康檢查頁用：不呼叫付費 AI，只看設定和今天的用量紀錄"""
    models = {role: model_for(role) for role in ROLES}
    return {"configured": bool(key()), "models": models,
            "bad_models": {r: model_problem(m) for r, m in models.items() if model_problem(m)},
            "spent": spent_today(fresh=True) if key() else 0.0, "cap": daily_cap(),
            "blocked": _block_reason("*"), "last_error": _last_error}
