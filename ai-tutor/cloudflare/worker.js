// ======================================================================
// 檔案：ai-tutor/cloudflare/worker.js
// 這是什麼：部署在 Cloudflare 的 AI 後端（tutor.sapple0403.workers.dev）。星星助教、老師端出題、AI 助理（JSON 模式）都打這裡。
//          呼叫 Workers AI 的 Llama 3.3 70B（和課堂 Lab 用同一個模型），另外有 Azure 語音合成。
// 對應課程（PPT）：【第 12 週 P20】模型在雲端（HTTPS API），MCP server 在本機（STDIO）── 兩條路徑分開
// ======================================================================
// 課後 AI 助教：Cloudflare Worker 後端
// 網頁把提示詞和對話送到這裡，這裡呼叫 Workers AI（Llama），再把結果回傳給網頁。
// 需要在 Worker 的設定中加入一個 Workers AI 綁定，變數名稱為 AI。

const MODEL = "@cf/meta/llama-3.3-70b-instruct-fp8-fast";
const MAX_TOKENS = 2048;           // 單次回覆的上限，避免一次用掉太多免費額度
const MAX_INPUT_CHARS = 60000;     // 單次請求的字數上限（教材加對話）

// 雲端語音（Azure AI Speech）。金鑰和區域放在 Worker 的 Secrets：AZURE_SPEECH_KEY、AZURE_SPEECH_REGION（例如 eastasia）
const VOICE_ZH = "zh-TW-HsiaoYuNeural";   // 台灣口音、年輕女生的聲音
const VOICE_EN = "en-US-AnaNeural";       // 英文句子用的童聲
const MAX_TTS_CHARS = 400;                // 單句朗讀的字數上限，保護每月免費額度

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type"
};

function reply(obj, status = 200) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { ...CORS, "Content-Type": "application/json; charset=utf-8" }
  });
}

// 2.5-flash 新帳號已經不能用；Worker 設定裡有 GEMINI_MODEL 就用那個
function geminiModel(env) {
  return env.GEMINI_MODEL || "gemini-3.5-flash-lite";
}

async function callGemini(env, system, messages, schema, maxTokens) {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${geminiModel(env)}:generateContent?key=${env.GEMINI_API_KEY}`;
  const body = {
    system_instruction: { parts: [{ text: system }] },
    contents: messages.map(m => ({
      role: m.role === "assistant" ? "model" : "user",
      parts: [{ text: m.content }]
    })),
    generationConfig: { maxOutputTokens: maxTokens, temperature: 0.7 }
  };
  if (schema) {
    body.generationConfig.responseMimeType = "application/json";
    body.generationConfig.responseSchema = schema;
  }
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body)
  });
  if (!res.ok) throw new Error(`Gemini API 錯誤 ${res.status}`);
  const json = await res.json();
  const text = json.candidates?.[0]?.content?.parts?.[0]?.text;
  if (!text) throw new Error("Gemini 沒有回傳內容");
  if (schema) {
    try { return JSON.parse(text); }
    catch {
      const s = text.indexOf("{"), e = text.lastIndexOf("}");
      return JSON.parse(text.slice(s, e + 1));
    }
  }
  return text;
}

export default {
  async fetch(request, env) {
    if (request.method === "OPTIONS") return new Response(null, { headers: CORS });

    // 直接用瀏覽器打開網址時，回報設定是否正確
    const tts = !!(env.AZURE_SPEECH_KEY && env.AZURE_SPEECH_REGION);
    if (request.method === "GET") {
      return reply({ ok: !!env.AI, model: MODEL, tts, message: (env.AI ? "Worker 設定完成，可以使用。" : "找不到 AI 綁定：請在 Worker 設定中新增 Workers AI 綁定，變數名稱填 AI。") + (tts ? "雲端語音已設定。" : "雲端語音未設定（會用瀏覽器內建的聲音）。") });
    }
    if (request.method !== "POST") return reply({ error: "請用 POST 呼叫。" }, 405);
    if (new URL(request.url).pathname === "/tts") return speech(request, env, tts);
    if (!env.AI) return reply({ error: "找不到 AI 綁定：請在 Worker 設定中新增 Workers AI 綁定，變數名稱填 AI。" }, 500);

    let body;
    try { body = await request.json(); } catch { return reply({ error: "請求內容不是正確的 JSON。" }, 400); }
    const { system, messages, schema, maxTokens } = body || {};
    if (typeof system !== "string" || !Array.isArray(messages) || !messages.length) {
      return reply({ error: "缺少 system 或 messages。" }, 400);
    }
    const clean = messages
      .filter(m => m && (m.role === "user" || m.role === "assistant") && typeof m.content === "string")
      .map(m => ({ role: m.role, content: m.content }));
    const size = system.length + clean.reduce((n, m) => n + m.content.length, 0);
    if (size > MAX_INPUT_CHARS) return reply({ error: `內容太長（${size} 字），請縮短教材後再試。` }, 413);

    // Workers AI 的強制 JSON 模式在這個模型上很慢又常失敗，所以改成在指示裡附上格式，回來後再取出 JSON
    const instructions = schema
      ? system + "\n\nReply with only one JSON object that follows this JSON Schema. No markdown, no code fences, no other text.\n" + JSON.stringify(schema)
      : system;
    const input = {
      messages: [{ role: "system", content: instructions }, ...clean],
      max_tokens: Math.min(MAX_TOKENS, Number(maxTokens) || 1024)
    };

    try {
      const out = await env.AI.run(MODEL, input);
      let result = out && out.response;
      if (schema && typeof result === "string") {
        const start = result.indexOf("{"), end = result.lastIndexOf("}");
        try { result = JSON.parse(result.slice(start, end + 1)); }
        catch { return reply({ error: "模型沒有回傳正確格式的 JSON，請再試一次。", raw: result.slice(0, 500) }, 502); }
      }
      if (result == null || result === "") return reply({ error: "模型沒有回應，請再試一次。" }, 502);
      return reply({ result, usage: out.usage || null, model: MODEL });
    } catch (err) {
      const msg = String((err && err.message) || err);
      if (/neuron|quota|limit|4006/i.test(msg)) {
        // Workers AI 額度用完，自動切換到 Gemini 備用
        if (env.GEMINI_API_KEY) {
          try {
            const result = await callGemini(env, system, clean, schema || null, Math.min(MAX_TOKENS, Number(maxTokens) || 1024));
            return reply({ result, model: geminiModel(env) });
          } catch (gErr) {
            return reply({ error: "Workers AI 額度已用完，Gemini 備用也失敗：" + String((gErr && gErr.message) || gErr) }, 502);
          }
        }
        return reply({ error: "今天的 Workers AI 免費額度已用完，台灣時間早上 8 點會重置。" }, 429);
      }
      return reply({ error: "Workers AI 發生錯誤：" + msg }, 502);
    }
  }
};

// 把一句話轉成語音（mp3），網頁直接播放
async function speech(request, env, configured) {
  if (!configured) return reply({ error: "雲端語音未設定：請在 Worker 的 Secrets 加入 AZURE_SPEECH_KEY 和 AZURE_SPEECH_REGION。" }, 501);
  let body;
  try { body = await request.json(); } catch { return reply({ error: "請求內容不是正確的 JSON。" }, 400); }
  const text = String((body && body.text) || "").trim().slice(0, MAX_TTS_CHARS);
  if (!text) return reply({ error: "沒有要朗讀的文字。" }, 400);
  const en = body.lang === "en";
  const esc = text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const ssml = `<speak version="1.0" xmlns="http://www.w3.org/2001/10/synthesis" xml:lang="${en ? "en-US" : "zh-TW"}"><voice name="${en ? VOICE_EN : VOICE_ZH}"><prosody rate="${en ? "-5%" : "0%"}">${esc}</prosody></voice></speak>`;
  let res;
  try {
    res = await fetch(`https://${env.AZURE_SPEECH_REGION}.tts.speech.microsoft.com/cognitiveservices/v1`, {
      method: "POST",
      headers: {
        "Ocp-Apim-Subscription-Key": env.AZURE_SPEECH_KEY,
        "Content-Type": "application/ssml+xml",
        "X-Microsoft-OutputFormat": "audio-24khz-48kbitrate-mono-mp3",
        "User-Agent": "after-class-tutor"
      },
      body: ssml
    });
  } catch (err) { return reply({ error: "連不到 Azure 語音服務：" + String((err && err.message) || err) }, 502); }
  if (!res.ok) {
    const why = res.status === 401 ? "金鑰或區域不對" : res.status === 429 ? "這個月的免費額度用完了，或請求太頻繁" : "錯誤代碼 " + res.status;
    return reply({ error: "Azure 語音服務失敗：" + why }, res.status === 429 ? 429 : 502);
  }
  return new Response(res.body, { headers: { ...CORS, "Content-Type": "audio/mpeg", "Cache-Control": "no-store" } });
}
