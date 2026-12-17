# ======================================================================
# 檔案：backend-py/agent/llm.py
# 這是什麼：和語言模型（Llama 3.3 70B，Cloudflare Workers AI）溝通的地方。
#          把對話和工具清單交給模型，模型回答「要呼叫哪些工具」或「最後的回答」。
# 兩種接法：
#   1. 原生 function calling（OpenAI SDK 格式，和老師第 12 週範例 code 一樣：chat.completions.create(tools=...)）
#   2. 透過星星助教共用的 Cloudflare Worker：沒有原生工具呼叫，就請模型照 JSON Schema 回「步驟」
# 對應課程（PPT）：
#   【第 7 週 P9】整合方式：Direct model integration ── 把模型的 tool call 對應到 MCP 的 tools/call
#   【第 12 週 P38–P39】LLM 決定要用哪個工具（tool_choice="auto"），並保留 assistant 的 tool_calls 讓第二輪推論有上下文
#   【第 6 週 P6 韌性】模型偶爾回壞掉的 JSON：自動重試，最多 3 次
# ======================================================================
"""AI 助理用的 LLM。回傳「要呼叫哪些工具」或「最後的回答」。

兩種接法（.env 設定）：
  1. 有 CF_ACCOUNT_ID + CF_API_TOKEN（或 AGENT_LLM_BASE_URL + AGENT_LLM_API_KEY）：
     用 OpenAI SDK 的 chat.completions + tools（原生 function calling），模型預設 Llama 3.3 70B（Cloudflare Workers AI）。
  2. 都沒設定：用和星星助教共用的 Cloudflare Worker（不需要金鑰）。Worker 沒有原生 function calling，
     所以請模型照 JSON Schema 回「要呼叫的工具」，效果一樣。
  備用：上面的失敗（例如 Workers AI 今天的免費額度用完）就自動改用 Gemini（有 GEMINI_API_KEY 才會用）。
"""
import asyncio
import json
import logging
import os
from dataclasses import dataclass, field

import requests

from services.ai_service import DEFAULT_WORKER_URL, friendly_ai_error, gemini_keys
from services.text_clean import strip_foreign

log = logging.getLogger(__name__)
CF_MODEL = "@cf/meta/llama-3.3-70b-instruct-fp8-fast"


# 模型要呼叫的一個工具：名稱＋參數
@dataclass
class ToolCall:
    id: str
    name: str        # server__tool
    arguments: dict


@dataclass
class LlmReply:
    content: str = ""
    tool_calls: list[ToolCall] = field(default_factory=list)


class LlmError(Exception):
    pass


GEMINI_OPENAI_URL = "https://generativelanguage.googleapis.com/v1beta/openai/"


def _openai_settings():
    if os.getenv("AGENT_LLM_BASE_URL") and os.getenv("AGENT_LLM_API_KEY"):
        return os.getenv("AGENT_LLM_BASE_URL"), os.getenv("AGENT_LLM_API_KEY"), os.getenv("AGENT_LLM_MODEL", CF_MODEL)
    if os.getenv("CF_ACCOUNT_ID") and os.getenv("CF_API_TOKEN"):
        base = f"https://api.cloudflare.com/client/v4/accounts/{os.getenv('CF_ACCOUNT_ID')}/ai/v1"
        return base, os.getenv("CF_API_TOKEN"), os.getenv("AGENT_LLM_MODEL", CF_MODEL)
    return None


# 【第 6 週 韌性】備用 AI：依序試下去，前一個失敗（額度用完、連不上、回壞掉的 JSON）就換下一個
#   1. .env 有設定的 OpenAI 相容服務（CF_ACCOUNT_ID / AGENT_LLM_*）
#   2. 星星助教共用的 Cloudflare Worker（不需要金鑰）
#   3. Gemini（有 GEMINI_API_KEY 才會用，好幾把就照順序換；走 Gemini 的 OpenAI 相容網址，所以也是原生 function calling）
# AGENT_LLM_FALLBACK=0 可以關掉備用（只用第一個）
def _providers() -> list[tuple[str, callable]]:
    chain = []
    # 0. 老師的付費 AI（atptoken）：有金鑰、今天還沒到每日上限才用（白名單、上限、用量紀錄都在 services/atp.py）
    from services import atp
    if atp.usable("agent") is None and (os.getenv("ATP_AGENT") or "1").strip() != "0":
        chain.append((f"老師的付費 AI（{atp.model_for('agent')}）", _chat_atp))
    s = _openai_settings()
    if s:
        chain.append((f"openai-compatible（{s[2]}）", lambda m, t, s=s: _chat_openai(s, m, t)))
    chain.append(("cloudflare-worker（JSON 模式）", _chat_worker))
    # 好幾把 Gemini 金鑰（GEMINI_API_KEY／GEMINI_API_KEYS，逗號隔開）：一把用完就換下一把
    model = os.getenv("GEMINI_MODEL", "").strip() or "gemini-3.5-flash-lite"   # 2.5-flash 新帳號已經不能用；變數清空也用預設
    for i, key in enumerate(gemini_keys(), 1):
        g = (GEMINI_OPENAI_URL, key, model)
        chain.append((f"gemini 備用（{model}，第 {i} 把金鑰）", lambda m, t, g=g: _chat_openai(g, m, t)))
    if os.getenv("AGENT_LLM_FALLBACK", "1").strip() == "0":
        chain = chain[:1]
    return chain


_last_provider: str | None = None  # 最近一次真的回答的是哪一個（AI 助理的步驟紀錄會顯示）


def provider() -> str:
    return _last_provider or _providers()[0][0]


def _chat_atp(messages, tools) -> LlmReply:
    """付費 AI 的原生 function calling（OpenAI 格式）。不能用、出錯就丟例外，chat() 會換下一個（免費的）"""
    from services import atp
    out = atp.chat("agent", messages, tools=tools or None, max_tokens=2048, temperature=0.2, timeout=90)
    calls = []
    for c in out["tool_calls"]:
        f = c.get("function") or {}
        try:
            args = json.loads(f.get("arguments") or "{}")
        except ValueError:
            args = {}
        calls.append(ToolCall(c.get("id") or f"call_{len(calls) + 1}", f.get("name") or "", args))
    if not out["content"] and not calls:
        raise RuntimeError("付費 AI 回了空的內容")
    return LlmReply(out["content"] or "", calls)


# 對外只有這一個函式：給 messages 和 tools，回 LlmReply（content 或 tool_calls）
async def chat(messages: list[dict], tools: list[dict]) -> LlmReply:
    """messages 用 OpenAI 格式；tools 是 OpenAI function 格式。主要的失敗就自動換備用。"""
    global _last_provider
    errors = []
    for name, fn in _providers():
        try:
            reply = await asyncio.to_thread(fn, messages, tools)
            reply.content = strip_foreign(reply.content)   # 和出題一樣：拿掉混進來的越南文等外文字
            if errors:
                log.warning("LLM 改用備用 %s（前面失敗：%s）", name, "；".join(errors))
            _last_provider = name
            return reply
        except Exception as e:
            log.warning("LLM %s 失敗：%s", name, e)
            errors.append(f"{name}：{e}")
    # 原始錯誤（英文、狀態碼）只寫進後端紀錄；老師看到的是一句看得懂的話
    log.warning("LLM 主要和備用都失敗：%s", "；".join(errors))
    raise LlmError(friendly_ai_error("；".join(e.split("：", 1)[-1] for e in errors)))


def _with_signature(m: dict) -> dict:
    if m.get("role") != "assistant" or not m.get("tool_calls"):
        return m
    calls = [{**c, "extra_content": c.get("extra_content") or
              {"google": {"thought_signature": "skip_thought_signature_validator"}}} for c in m["tool_calls"]]
    return {**m, "tool_calls": calls}


# 【第 12 週 P38】接法 1：原生 function calling（tools=…, tool_choice="auto"）
def _chat_openai(settings, messages, tools) -> LlmReply:
    from openai import OpenAI
    base_url, api_key, model = settings
    client = OpenAI(base_url=base_url, api_key=api_key, timeout=90, max_retries=1)  # 失敗就快點換備用
    extra = {}
    if base_url == GEMINI_OPENAI_URL:
        # Gemini 要求之前的工具呼叫附 thought_signature；前面幾步可能是 Worker 做的（沒有簽章），
        # 用 Google 文件給的「跳過驗證」值補上，兩邊的對話紀錄才能接得起來
        messages = [_with_signature(m) for m in messages]
        extra["reasoning_effort"] = "none"
    resp = client.chat.completions.create(model=model, messages=messages, tools=tools or None, temperature=0.2, **extra)
    msg = resp.choices[0].message
    calls = []
    for c in msg.tool_calls or []:
        try:
            args = json.loads(c.function.arguments or "{}")
        except ValueError:
            args = {}
        calls.append(ToolCall(c.id, c.function.name, args))
    return LlmReply(msg.content or "", calls)


# ---- Worker JSON 模式 ----

# 接法 2 用的 JSON Schema：模型每一步只能回「call_tools」或「answer」兩種格式（結構化輸出）
STEP_SCHEMA = {
    "type": "object",
    "properties": {
        "action": {"type": "string", "enum": ["call_tools", "answer"]},
        "calls": {"type": "array", "items": {"type": "object", "properties": {
            "tool": {"type": "string"}, "arguments_json": {"type": "string"}}, "required": ["tool", "arguments_json"]}},
        "answer": {"type": "string"},
    },
    "required": ["action"],
}


def _params_text(schema: dict) -> str:
    """參數寫成「student_id: string, count?: integer」這種簡短文字。
    不直接貼 JSON Schema：Llama 在 JSON 模式下看到 schema 常常會把它照抄回來，而不是照格式回答。"""
    props, required = schema.get("properties") or {}, set(schema.get("required") or [])
    return ", ".join(f"{k}{'' if k in required else '?'}: {v.get('type', 'string')}" for k, v in props.items()) or "（不用參數）"


STEP_EXAMPLE = json.dumps({"action": "call_tools", "calls": [
    {"tool": "records__get_student_performance", "arguments_json": "{\"student_id\": \"s01\"}"}]}, ensure_ascii=False)


def _repair_json(raw: str):
    """Llama 常把括號配錯（例如 calls 陣列用 }}} 收尾而不是 }]}）：照實際開過的括號把收尾的括號改對、補齊。
    字串裡的內容不動；修不好（例如字串被截斷）就回 None。"""
    out, stack, in_str, esc = [], [], False, False
    for ch in raw:
        if in_str:
            out.append(ch)
            if esc:
                esc = False
            elif ch == "\\":
                esc = True
            elif ch == '"':
                in_str = False
            continue
        if ch == '"':
            in_str = True
        elif ch in "{[":
            stack.append("}" if ch == "{" else "]")
        elif ch in "}]":
            if not stack:
                continue  # 多出來的收尾括號
            ch = stack.pop()
        out.append(ch)
    if in_str:
        return None
    try:
        return json.loads("".join(out) + "".join(reversed(stack)))
    except ValueError:
        return None


# 接法 2：透過 Cloudflare Worker（JSON 模式）
def _chat_worker(messages, tools) -> LlmReply:
    tool_lines = "\n".join(f"- {t['function']['name']}({_params_text(t['function']['parameters'])})：{t['function']['description']}"
                           for t in tools)
    system = messages[0]["content"] + "\n\n可以用的工具（工具名稱(參數，? 代表可省略)：說明）：\n" + tool_lines + (
        "\n\n每一步只回一個 JSON：要查資料就 action=call_tools，calls 放要呼叫的工具（可以一次好幾個），"
        "arguments_json 是參數的 JSON 字串；資料夠了就 action=answer，answer 放給老師的回答。\n"
        f"範例：{STEP_EXAMPLE}\n不要回傳格式說明或 schema 本身。")
    convo = []
    for m in messages[1:]:  # Worker 只收 user / assistant，把工具結果轉成文字
        if m["role"] == "tool":
            convo.append({"role": "user", "content": f"[工具結果 {m.get('name', '')}]\n{m['content']}"})
        elif m["role"] == "assistant" and m.get("tool_calls"):
            convo.append({"role": "assistant", "content": json.dumps(
                {"action": "call_tools", "calls": [{"tool": c["function"]["name"], "arguments_json": c["function"]["arguments"]}
                                                   for c in m["tool_calls"]]}, ensure_ascii=False)})
        else:
            convo.append({"role": m["role"], "content": m["content"] or ""})
    url = (os.getenv("WORKER_URL") or DEFAULT_WORKER_URL).rstrip("/")
    # Llama 偶爾回壞掉的 JSON（Worker 回 502），或只回 schema 本身沒有 action：重試，最多 3 次
    step, status = None, 0
    for _ in range(3):
        resp = requests.post(url, json={"system": system, "messages": convo, "schema": STEP_SCHEMA, "maxTokens": 1500},
                             timeout=120)
        status = resp.status_code
        if status == 200:
            result = resp.json().get("result")
            try:
                step = json.loads(result) if isinstance(result, str) else result
            except ValueError:
                step = None
            if isinstance(step, dict) and step.get("action") in ("call_tools", "answer"):
                break
        elif status == 502:
            # Worker 說 JSON 壞掉時會附上模型原本的回答（raw）：多半只是括號配錯，修好就能用，不用整個重來
            try:
                body = resp.json()
            except ValueError:
                body = {}
            raw = body.get("raw") or ""
            # 沒有模型的回答、只有原因（例如「Workers AI 額度已用完，Gemini 備用也失敗：…429」）：重試也一樣，
            # 直接把原因往上丟，老師才會看到「今天的 AI 免費額度用完了」，不是「AI 暫時沒有回應」（12/17 線上實測）
            if not raw.strip() and body.get("error"):
                raise LlmError(str(body["error"]))
            step = _repair_json(raw)
            if isinstance(step, dict) and step.get("action") in ("call_tools", "answer"):
                break
            # 模型直接回一段文字、沒有包成 JSON（查完資料後很常這樣）：那段文字就是給老師的回答，
            # 不要當成失敗（以前重試 3 次都一樣，老師只看到「AI 暫時沒有回應」）
            if raw.strip() and not raw.lstrip().startswith(("{", "[")):
                step = {"action": "answer", "answer": raw.strip()}
                break
        else:
            try:  # Worker 會附上中文原因（例如 429＝今天的免費額度用完）
                why = resp.json().get("error") or ""
            except ValueError:
                why = ""
            raise LlmError(why or f"Worker 回應 HTTP {status}")
        step = None
    if step is None:
        raise LlmError(f"Worker 回應 HTTP {status}" if status != 200 else "Worker 回傳的不是正確格式的 JSON，請再試一次")
    if step.get("action") == "call_tools" and step.get("calls"):
        calls = []
        for i, c in enumerate(step["calls"]):
            try:
                args = json.loads(c.get("arguments_json") or "{}")
            except ValueError:
                args = {}
            calls.append(ToolCall(f"w{i}", c.get("tool", ""), args if isinstance(args, dict) else {}))
        return LlmReply("", calls)
    return LlmReply(step.get("answer") or "", [])
