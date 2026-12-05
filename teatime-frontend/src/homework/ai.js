// ======================================================================
// 檔案：teatime-frontend/src/homework/ai.js
// 這是什麼：老師端「發布作業」用的 AI：依教材出 5 題、規劃學生寫錯時星星助教要怎麼教。
//          直接呼叫 Cloudflare Worker（和星星助教共用），不經過 MCP。
// 對應課程（PPT）：【期末報告 System 1 / System 2】strictChecks()：sys2 模式才跑程式檢查，方便 demo 兩者的差別
// ======================================================================
// 發布作業時呼叫 AI 出題：和星星助教用同一個 Cloudflare Worker（Workers AI），設定也讀星星助教的 config.js。
import { str, arr, QUESTIONS_SCHEMA, QUESTIONS_SYSTEM, PLANS_SCHEMA, PLANS_SYSTEM, normalizeQuestions, answerText } from './prompts.js';

const DEFAULT_WORKER = 'https://tutor.sapple0403.workers.dev';
let cfgPromise = null;

/** 讀 /ai-tutor/config.js（window.TUTOR_CONFIG），空白的欄位用預設值 */
function config() {
    if (!cfgPromise) {
        cfgPromise = new Promise((resolve) => {
            const done = () => {
                const raw = Object.fromEntries(Object.entries(window.TUTOR_CONFIG || {}).filter(([, v]) => v !== ''));
                resolve({ workerUrl: DEFAULT_WORKER, mode: 'sys1', ...raw });
            };
            if (window.TUTOR_CONFIG) return done();
            const s = document.createElement('script');
            s.src = '/ai-tutor/config.js';
            s.onload = done;
            s.onerror = done;
            document.head.append(s);
        });
    }
    return cfgPromise;
}

/** sys2 模式才跑「系統檢查」（課程的 System 1／System 2 對照） */
export async function strictChecks() {
    return (await config()).mode === 'sys2';
}

// Llama 偶爾會回傳解析不了的 JSON，有 schema 的請求最多重試三次
async function askWorker({ system, content, schema, maxTokens = 2048, onRetry }) {
    const { workerUrl } = await config();
    for (let attempt = 1; ; attempt++) {
        const res = await fetch(workerUrl, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ system, messages: [{ role: 'user', content }], schema, maxTokens }),
        }).catch(() => null);
        if (!res) throw new Error('連不到 AI（Cloudflare Worker），請確認網路連線');
        const data = await res.json().catch(() => null);
        const formatError = (res.status === 502 && /JSON/.test(data?.error || '')) || (res.ok && (typeof data?.result !== 'object' || data.result === null));
        if (formatError && attempt < 3) { onRetry?.(attempt + 1); continue; }
        if (!res.ok || !data || data.error) throw new Error((data?.error || `AI 回應錯誤（${res.status}）`).replace(/[。.]$/, ''));
        if (typeof data.result !== 'object' || data.result === null) throw new Error('AI 沒有回傳正確的格式，請再試一次');
        return data.result;
    }
}

export class MismatchError extends Error {}

/** 依教材和教學重點出 5 題；教學重點在教材裡找不到時丟 MismatchError（不出題） */
export async function generateQuestions({ subject, focus, material }, onRetry) {
    const raw = await askWorker({
        system: QUESTIONS_SYSTEM, schema: QUESTIONS_SCHEMA, onRetry,
        content: `科目：${subject}\n老師說明的今天教學重點：${focus}\n今天的教材：\n<material>\n${material}\n</material>`,
    });
    if (raw?.mismatch === true) throw new MismatchError(str(raw.mismatchReason) || '今天的教學重點在教材裡找不到對應的內容');
    const res = normalizeQuestions(raw);
    if (!res.questions.length) throw new Error('AI 沒有產生任何題目，請再試一次');
    return { title: res.title || `${subject} 課後練習`, questions: res.questions };
}

/** 每一題學生寫錯時，星星助教要怎麼教 */
export async function generatePlans({ subject, focus, material, questions }, onRetry) {
    const raw = await askWorker({
        system: PLANS_SYSTEM, schema: PLANS_SCHEMA, onRetry,
        content: `科目：${subject}\n老師說明的今天教學重點：${focus}\n教材：\n<material>\n${material.slice(0, 6000)}\n</material>\n\n題目：\n` +
            questions.map((q, i) => `${i + 1}. ${q.q}\n   正確答案：${answerText(q)}\n   知識點：${q.point}`).join('\n'),
    });
    const plans = arr(raw?.plans).map(p => ({ remind: str(p?.remind), guide: str(p?.guide), check: str(p?.check) }));
    return questions.map((_, i) => plans[i] || { remind: '', guide: '', check: '' });
}
