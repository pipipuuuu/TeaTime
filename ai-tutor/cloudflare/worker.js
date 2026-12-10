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

// ---- 多個 Cloudflare 帳號輪流用（每個帳號每天 10,000 neurons 免費）----
// 順序：這個 Worker 自己的 AI 綁定 → Secret「CF_KEYS」裡的帳號一個一個試 → Gemini 備用。
// CF_KEYS 的寫法：每個帳號一行（或用逗號隔開），「帳號 ID:API Token」，例如
//   0123abcd...:AbCdEf...
//   4567efgh...:GhIjKl...
// 用完的帳號記到台灣早上 8 點（UTC 0 點，額度重置），這段時間直接跳過，不用每次都先撞一次牆。
const spent = new Map(); // 帳號名稱 → 到什麼時候之前不要再試（毫秒）
const nextReset = () => { const d = new Date(); d.setUTCHours(24, 0, 0, 0); return d.getTime(); };
const isQuota = (msg) => /neuron|quota|limit|4006|allocation/i.test(msg);

function accounts(env) {
  const list = [];
  if (env.AI) list.push({ name: "self", run: (input) => env.AI.run(MODEL, input) });
  String(env.CF_KEYS || "").split(/[\n,]+/).map(s => s.trim()).filter(Boolean).forEach((line, i) => {
    const at = line.indexOf(":");
    if (at < 1) return;
    const id = line.slice(0, at).trim(), token = line.slice(at + 1).trim();
    list.push({ name: `key${i + 1}`, run: (input) => runRest(id, token, input) });
  });
  return list;
}

// 用別人帳號的 API Token 呼叫 Workers AI（REST API，結果和 env.AI.run 一樣是 { response, usage }）
async function runRest(accountId, token, input) {
  const res = await fetch(`https://api.cloudflare.com/client/v4/accounts/${accountId}/ai/run/${MODEL}`, {
    method: "POST",
    headers: { "Authorization": `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify(input)
  });
  const json = await res.json().catch(() => null);
  if (!res.ok || !json?.success) {
    const e = json?.errors?.[0];
    throw new Error(`${e?.code || res.status} ${e?.message || "Workers AI REST 失敗"}`);
  }
  return json.result;
}

/** 依序試每個帳號：額度用完就換下一個；其他錯誤（例如 Token 打錯）也換下一個，最後一個的錯誤往外丟 */
async function runAny(env, input) {
  const now = Date.now();
  const list = accounts(env).filter(a => !(spent.get(a.name) > now));
  if (!list.length) throw new Error("4006 所有 Cloudflare 帳號今天的額度都用完了");
  let last;
  for (const a of list) {
    try {
      const out = await a.run(input);
      return { out, account: a.name };
    } catch (err) {
      last = err;
      const msg = String((err && err.message) || err);
      if (isQuota(msg)) spent.set(a.name, nextReset());
    }
  }
  throw last;
}

// 2.5-flash 新帳號已經不能用；Worker 設定裡有 GEMINI_MODEL 就用那個
function geminiModel(env) {
  return env.GEMINI_MODEL || "gemini-3.5-flash-lite";
}

// ---- 多把 Gemini 金鑰輪流用 ----
// GEMINI_API_KEY（原本那把）＋ Secret「GEMINI_KEYS」（同學的，每行一把或用逗號隔開）。
// 一把回 429（額度或每分鐘次數用完）就先跳過 10 分鐘，換下一把；金鑰錯誤（400／403）跳過到明天。
const GEMINI_SKIP_MS = 10 * 60 * 1000;
function geminiKeys(env) {
  const keys = [env.GEMINI_API_KEY, ...String(env.GEMINI_KEYS || "").split(/[\n,]+/)]
    .map(s => (s || "").trim()).filter(Boolean);
  return [...new Set(keys)].map((key, i) => ({ name: i === 0 && env.GEMINI_API_KEY ? "gemini" : `gemini${i + (env.GEMINI_API_KEY ? 0 : 1)}`, key }));
}

async function callGemini(env, system, messages, schema, maxTokens, timeoutMs = 0) {
  const now = Date.now();
  const list = geminiKeys(env).filter(k => !(spent.get(k.name) > now));
  if (!list.length) throw new Error("所有 Gemini 金鑰都暫時用完了");
  let last;
  for (const k of list) {
    try { return await callGeminiOnce(env, k.key, system, messages, schema, maxTokens, timeoutMs); }
    catch (err) {
      last = err;
      if (err.timeout) break; // 太慢不是金鑰的問題，不用換下一把，直接交給 Cloudflare
      const status = err.status || 0;
      if (status === 429) spent.set(k.name, Date.now() + GEMINI_SKIP_MS);
      else if (status === 400 || status === 401 || status === 403) spent.set(k.name, nextReset());
    }
  }
  throw last;
}

async function callGeminiOnce(env, apiKey, system, messages, schema, maxTokens, timeoutMs = 0) {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${geminiModel(env)}:generateContent?key=${apiKey}`;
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
  let res;
  try {
    res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      ...(timeoutMs ? { signal: AbortSignal.timeout(timeoutMs) } : {})
    });
  } catch (err) {
    if (err && (err.name === "TimeoutError" || err.name === "AbortError")) throw Object.assign(new Error(`Gemini 超過 ${timeoutMs / 1000} 秒沒回應`), { timeout: true });
    throw err;
  }
  if (!res.ok) throw Object.assign(new Error(`Gemini API 錯誤 ${res.status}`), { status: res.status });
  const json = await res.json();
  // 回覆可能分成好幾段（parts），只拿第一段會變成半句話；思考過程（thought）不要
  const text = (json.candidates?.[0]?.content?.parts || []).filter(p => !p.thought && p.text).map(p => p.text).join("");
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
      const all = accounts(env), now = Date.now();
      const keys = all.filter(a => a.name !== "self").length;
      const gem = geminiKeys(env);
      const used = [...all, ...gem].filter(a => spent.get(a.name) > now).map(a => a.name);
      return reply({ ok: all.length > 0, model: MODEL, tts, accounts: all.length, geminiKeys: gem.length, spentToday: used,
        message: (env.AI ? "Worker 設定完成，可以使用。" : "找不到 AI 綁定：請在 Worker 設定中新增 Workers AI 綁定，變數名稱填 AI。")
          + (keys ? `另外有 ${keys} 個備用 Cloudflare 帳號（CF_KEYS）。` : "")
          + (gem.length ? `Gemini 備用金鑰 ${gem.length} 把。` : "")
          + (tts ? "雲端語音已設定。" : "雲端語音未設定（會用瀏覽器內建的聲音）。") });
    }
    if (request.method !== "POST") return reply({ error: "請用 POST 呼叫。" }, 405);
    if (new URL(request.url).pathname === "/tts") return speech(request, env, tts);
    if (!accounts(env).length) return reply({ error: "找不到 AI 綁定：請在 Worker 設定中新增 Workers AI 綁定，變數名稱填 AI（或在 Secrets 加 CF_KEYS）。" }, 500);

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

    // prefer: "gemini"：這次先用 Gemini（解釋文法比較準），失敗或太慢（預設 6 秒，可用 GEMINI_TIMEOUT_MS 調）就改用 Cloudflare
    let geminiErr = null;
    if (body.prefer === "gemini" && geminiKeys(env).length) {
      try {
        const result = await callGemini(env, system, clean, schema || null, Math.min(MAX_TOKENS, Number(maxTokens) || 1024), Number(env.GEMINI_TIMEOUT_MS) || 6000);
        return reply({ result, model: geminiModel(env) });
      } catch (gErr) { geminiErr = gErr; }
    }

    try {
      const { out, account } = await runAny(env, input);
      let result = out && out.response;
      if (schema && typeof result === "string") {
        const start = result.indexOf("{"), end = result.lastIndexOf("}");
        try { result = JSON.parse(result.slice(start, end + 1)); }
        catch { return reply({ error: "模型沒有回傳正確格式的 JSON，請再試一次。", raw: result.slice(0, 500) }, 502); }
      }
      if (result == null || result === "") return reply({ error: "模型沒有回應，請再試一次。" }, 502);
      return reply({ result, usage: out.usage || null, model: MODEL, account, ...(geminiErr ? { geminiSkipped: String(geminiErr.message || geminiErr) } : {}) });
    } catch (err) {
      const msg = String((err && err.message) || err);
      if (isQuota(msg)) {
        // 所有 Cloudflare 帳號的額度都用完，自動切換到 Gemini 備用
        if (geminiKeys(env).length && !geminiErr) {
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

// 把一句話切成「英文的部分」和「中文的部分」：兩個字以上的英文片段用英文的聲音念，其他（中文、單一英文字）用中文的聲音念
// （和網頁 index.html 的 speechParts 一樣）
function speechParts(text) {
  const out = [];
  const push = (en, s) => { if (!s.trim()) { if (out.length) out[out.length - 1].text += s; return; }
    const last = out[out.length - 1]; if (last && last.en === en) last.text += s; else out.push({ en, text: s }); };
  const re = /[A-Za-z][A-Za-z0-9'’]*(?:[\s,;:'"’-]+[A-Za-z0-9][A-Za-z0-9'’]*)*[.?!]?/g;
  let at = 0, m;
  while ((m = re.exec(text))) {
    push(false, text.slice(at, m.index));
    push((m[0].match(/[A-Za-z0-9'’]+/g) || []).length >= 2, m[0]);
    at = m.index + m[0].length;
  }
  push(false, text.slice(at));
  return out.length ? out : [{ en: false, text }];
}

// 把一句話轉成語音（mp3），網頁直接播放
async function speech(request, env, configured) {
  if (!configured) return reply({ error: "雲端語音未設定：請在 Worker 的 Secrets 加入 AZURE_SPEECH_KEY 和 AZURE_SPEECH_REGION。" }, 501);
  let body;
  try { body = await request.json(); } catch { return reply({ error: "請求內容不是正確的 JSON。" }, 400); }
  const text = String((body && body.text) || "").trim().slice(0, MAX_TTS_CHARS);
  if (!text) return reply({ error: "沒有要朗讀的文字。" }, 400);
  const esc = s => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const voice = (en, s) => `<voice name="${en ? VOICE_EN : VOICE_ZH}"><prosody rate="${en ? "-5%" : "0%"}">${esc(s)}</prosody></voice>`;
  // lang：en＝整句英文、zh＝整句中文、mix（或沒給）＝中英混合：英文的部分用英文的聲音、中文的部分用中文的聲音，一句都不漏
  const parts = body.lang === "en" ? [{ en: true, text }] : body.lang === "zh" ? [{ en: false, text }] : speechParts(text);
  const ssml = `<speak version="1.0" xmlns="http://www.w3.org/2001/10/synthesis" xml:lang="${parts.every(p => p.en) ? "en-US" : "zh-TW"}">${parts.map(p => voice(p.en, p.text)).join("")}</speak>`;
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
