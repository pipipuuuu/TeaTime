"""AI 助理用的 LLM。回傳「要呼叫哪些工具」或「最後的回答」。

兩種接法（.env 設定）：
  1. 有 CF_ACCOUNT_ID + CF_API_TOKEN（或 AGENT_LLM_BASE_URL + AGENT_LLM_API_KEY）：
     用 OpenAI SDK 的 chat.completions + tools（原生 function calling），模型預設 Llama 3.3 70B（Cloudflare Workers AI）。
  2. 都沒設定：用和星星助教共用的 Cloudflare Worker（不需要金鑰）。Worker 沒有原生 function calling，
     所以請模型照 JSON Schema 回「要呼叫的工具」，效果一樣。
"""
import asyncio
import json
import logging
import os
from dataclasses import dataclass, field

import requests

from services.ai_service import DEFAULT_WORKER_URL

log = logging.getLogger(__name__)
CF_MODEL = "@cf/meta/llama-3.3-70b-instruct-fp8-fast"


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


def _openai_settings():
    if os.getenv("AGENT_LLM_BASE_URL") and os.getenv("AGENT_LLM_API_KEY"):
        return os.getenv("AGENT_LLM_BASE_URL"), os.getenv("AGENT_LLM_API_KEY"), os.getenv("AGENT_LLM_MODEL", CF_MODEL)
    if os.getenv("CF_ACCOUNT_ID") and os.getenv("CF_API_TOKEN"):
        base = f"https://api.cloudflare.com/client/v4/accounts/{os.getenv('CF_ACCOUNT_ID')}/ai/v1"
        return base, os.getenv("CF_API_TOKEN"), os.getenv("AGENT_LLM_MODEL", CF_MODEL)
    return None


def provider() -> str:
    s = _openai_settings()
    return f"openai-compatible（{s[2]}）" if s else "cloudflare-worker（JSON 模式）"


async def chat(messages: list[dict], tools: list[dict]) -> LlmReply:
    """messages 用 OpenAI 格式；tools 是 OpenAI function 格式。"""
    settings = _openai_settings()
    try:
        if settings:
            return await asyncio.to_thread(_chat_openai, settings, messages, tools)
        return await asyncio.to_thread(_chat_worker, messages, tools)
    except LlmError:
        raise
    except Exception as e:
        log.warning("LLM 呼叫失敗：%s", e)
        raise LlmError("AI 暫時連不上語言模型，請確認網路，或 .env 裡的 LLM 設定（見 .env.example）") from e


def _chat_openai(settings, messages, tools) -> LlmReply:
    from openai import OpenAI
    base_url, api_key, model = settings
    client = OpenAI(base_url=base_url, api_key=api_key, timeout=90)
    resp = client.chat.completions.create(model=model, messages=messages, tools=tools or None, temperature=0.2)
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
        elif status != 502:
            break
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
