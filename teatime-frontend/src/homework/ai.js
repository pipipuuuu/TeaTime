// ======================================================================
// 檔案：teatime-frontend/src/homework/ai.js
// 這是什麼：老師端「發布作業」用的 AI：依教材出 5 題、規劃學生寫錯時星星助教要怎麼教。
//          經過後端 /api/ai/json（和智能出題同一套）：用 .env 設定的 Worker、Cloudflare 沒額度自動換 Gemini、錯誤是中文。
// 對應課程（PPT）：【期末報告 System 1 / System 2】strictChecks()：sys2 模式才跑程式檢查，方便 demo 兩者的差別
// ======================================================================
// System 1／System 2 的模式設定還是讀星星助教的 config.js。
import { safeFetch } from '../errors.js';
import { callTool } from '../mcp/client.js';
import { getAiFirst } from '../aiFirst.js';
import { str, arr, QUESTIONS_SCHEMA, QUESTIONS_SYSTEM, PLANS_SCHEMA, PLANS_SYSTEM, normalizeQuestions, answerText, missingFocus, coversItem, focusItems, focusOwner, questionPlan, planNote } from './prompts.js';

let cfgPromise = null;

/** 讀 /ai-tutor/config.js（window.TUTOR_CONFIG），空白的欄位用預設值 */
function config() {
    if (!cfgPromise) {
        cfgPromise = new Promise((resolve) => {
            const done = () => {
                const raw = Object.fromEntries(Object.entries(window.TUTOR_CONFIG || {}).filter(([, v]) => v !== ''));
                resolve({ mode: 'sys1', ...raw });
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

// 最近一次是哪一個 AI 回答的（cloudflare／gemini）：課後出題交給「另一個」AI 驗證（交叉驗證，和智能出題一樣）
let lastProvider = '';
export const lastMadeBy = () => lastProvider;

// AI 偶爾會回傳解析不了的 JSON（後端回 502），最多重試三次；額度用完、連不上（503）就直接告訴老師
export async function askWorker({ system, content, schema, maxTokens = 2048, onRetry }) {
    for (let attempt = 1; ; attempt++) {
        let res;
        try {
            res = await safeFetch('/api/ai/json', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ system, content, schema, maxTokens, aiFirst: getAiFirst() }),
            });
        } catch (e) {
            // 連線斷掉（網路閃斷、後端剛好在部署換版本）：等一下再試，最多 3 次；老師按取消（AbortError）就不試
            if (e?.name === 'AbortError' || attempt >= 3) throw e;
            onRetry?.(attempt + 1);
            await new Promise(r => setTimeout(r, attempt * 3000));
            continue;
        }
        const data = await res.json().catch(() => null);
        const formatError = res.status === 502 || (res.ok && (typeof data?.result !== 'object' || data.result === null));
        if (formatError && attempt < 3) { onRetry?.(attempt + 1); continue; }
        if (!res.ok) throw new Error(data?.detail || 'AI 暫時沒有回應，請稍後再試。');
        if (typeof data?.result !== 'object' || data.result === null) throw new Error('AI 沒有回傳正確的格式，請再試一次');
        lastProvider = data.provider || '';
        return data.result;
    }
}

export class MismatchError extends Error {}

// 教材只有目錄（或幾乎沒有文字）：AI 不是出不了題，就是亂出「第幾頁」這種題目，先擋下來說清楚
// 判斷：幾乎每一行都是「標題＋頁碼」或只有頁碼，或去掉數字後字太少
export function thinMaterialReason(text) {
    const lines = String(text || '').split(/\n+/).map(l => l.trim()).filter(Boolean);
    const words = String(text || '').replace(/[\d\s.,，。、:：()（）\-–—]/g, '');
    const pageLike = lines.filter(l => /^\d{1,3}$/.test(l) || /\S\s*\.{0,}\s*\d{1,3}$/.test(l)).length;
    if (/目\s*[次錄]/.test(text) && lines.length >= 4 && pageLike / lines.length > 0.5) return '這份教材看起來只有目錄，沒有課文內容';
    if (words.length < 120) return '這份教材讀得到的文字太少';
    return '';
}

// 英文科：每次出題時在使用者訊息再提醒一次用英文出題。只寫在 system prompt 時，教材或教學重點是中文的話，AI 常常還是用中文出
const englishNote = (subject) => /英/.test(subject || '') ? '這是英文科：題目和選項請用英文出，解析用繁體中文。考單字的填充題例外：出成翻譯題（給中文寫英文，或給英文寫中文）。題目要交代清楚情境，學生看不到課本的圖和對話。\n' : '';

// 上一輪被審查退回的題目和原因（協調器重出時才有）：請出題代理不要再犯
const feedbackNote = (fb) => (arr(fb).length ? `\n上一次出的這些題目被審查退回了，這次不要再出一樣的，也不要犯同樣的錯：\n${arr(fb).map(t => `- ${t}`).join('\n')}\n` : '');


// 以前出給這位學生的題目（最多 30 題）：請 AI 不要再出一樣的
const avoidNote = (avoid) => (arr(avoid).length ? `\n以前已經出給這位學生的題目（這次不要出一樣或幾乎一樣的）：\n${arr(avoid).slice(0, 30).map(t => `- ${t}`).join('\n')}\n` : '');

/** 只請 AI 出缺的教學重點（每一項一題），換掉「不是哪一項唯一一題」的題目（題數最多的那一項優先），總題數不變 */
async function fillMissing(questions, miss, ask, focus) {
    const extra = await ask(`\n\n（系統檢查：上面的題目沒有考到教學重點裡的「${miss.join('」「')}」。這次只要出 ${miss.length} 題，每一項各一題，只考「${miss.join('」「')}」，point 的開頭寫這題考的是哪一項。）`);
    const out = [...questions];
    for (const item of miss) {
        const add = extra.questions.find(q => coversItem(q, item));
        if (!add) continue;
        // 可以換掉的：沒有被分給任何一項的題目（拿掉它，其他項目還是都有題目考）。
        // 依知識點的開頭（「單字：…」的「單字」）分組，從題數最多的那組換最後一題
        const owner = focusOwner(out, focusItems(focus));
        const groups = new Map();
        out.forEach((q, i) => { if (owner[i] >= 0) return; const k = String(q.point || '').split(/[：:]/)[0]; groups.set(k, [...(groups.get(k) || []), i]); });
        const biggest = [...groups.values()].sort((x, y) => y.length - x.length)[0];
        if (biggest) out[biggest[biggest.length - 1]] = add; else out.push(add);
    }
    return out;
}

// 108 課綱學習內容（教育部的代碼，例如 N-7-3）：和智能出題一樣，每題標出考哪一條。
// 清單由 Question Bank MCP 依科目和教材挑出（syllabus_candidates，不用 AI）；AI 只能從清單裡選，程式再核對一次，不是清單裡的就不標
// 每一題多一個 source（教材原句，source.js 會在教材裡核對、算出第幾頁）；有課綱清單時再多一個 syllabus
const ITEM = QUESTIONS_SCHEMA.properties.questions.items;
const withItemProps = (extra) => ({ ...QUESTIONS_SCHEMA, properties: { ...QUESTIONS_SCHEMA.properties, questions: { ...QUESTIONS_SCHEMA.properties.questions,
    items: { ...ITEM, required: [...ITEM.required, ...Object.keys(extra)], properties: { ...ITEM.properties, ...extra } } } } });
const GEN_SCHEMA = withItemProps({ source: { type: 'string' } });
const SYL_SCHEMA = withItemProps({ source: { type: 'string' }, syllabus: { type: 'string' } });
/** AI 抄的教材原句先記著（畫面顯示前由 source.js 核對） */
const attachSource = (questions, rawQs) => questions.map((q, i) => (str(rawQs[i]?.source) ? { ...q, source: { quote: str(rawQs[i].source) } } : q));
async function syllabusFor(subject, material) {
    try {
        const r = await callTool('questions', 'syllabus_candidates', { subject: subject || '', text: String(material || '').slice(0, 6000), limit: 30 });
        return r?.supported ? arr(r.entries) : [];
    } catch { return []; } // 查不到課綱清單也照樣出題，只是不標代碼
}
const sylNote = (list) => !list.length ? '' :
    `\n【108 課綱學習內容清單】每一題的 syllabus 填這題考的是清單裡哪一條的代碼（一字不差，例如 ${list[0].code}），只能用清單裡的代碼，不可以自己編；對不上就填空字串。\n`
    + list.map(e => `${e.code}：${e.text}`).join('\n') + '\n';
/** AI 填的代碼要在清單裡才算數（全形 Ⅳ 和半形 IV 都接受） */
const attachSyllabus = (questions, rawQs, list) => {
    const byCode = new Map(list.map(e => [e.code, e]));
    return questions.map((q, i) => {
        const e = byCode.get(str(rawQs[i]?.syllabus).replace(/IV/g, 'Ⅳ').replace(/\s/g, ''));
        return e ? { ...q, syllabus: { code: e.code, text: e.text } } : q;
    });
};

/** 依教材和教學重點出 5 題；教學重點在教材裡找不到時丟 MismatchError（不出題）。avoid：以前出過的題目 */
export async function generateQuestions({ subject, focus, material, avoid, feedback }, onRetry) {
    const thin = thinMaterialReason(material);
    if (thin) throw new Error(`${thin}，沒辦法出題。請換一份有課文內容的教材（例如那一章的重點整理），再到「管理學生 → 課後作業」重新出題。`);
    const syl = await syllabusFor(subject, material);
    const content = `科目：${subject}\n${englishNote(subject)}老師說明的今天教學重點：${focus}\n${avoidNote(avoid)}${feedbackNote(feedback)}今天的教材：\n<material>\n${material}\n</material>${sylNote(syl)}`;
    // 出題表只給第一次出題用；補題時只出缺的那幾項，不要再照 5 題的表
    const plan = planNote(questionPlan(focus, subject));
    const ask = async (extra = '') => {
        const raw = await askWorker({ system: QUESTIONS_SYSTEM, schema: syl.length ? SYL_SCHEMA : GEN_SCHEMA, onRetry, content: content + (extra || plan) });
        if (raw?.mismatch === true || raw?.mismatch === 'true') throw new MismatchError(str(raw.mismatchReason) || '今天的教學重點在教材裡找不到對應的內容');
        const res = normalizeQuestions(raw);
        if (!res.questions.length) {
            // AI 沒出題但有寫原因（只是 mismatch 沒填對）：照原因告訴老師
            if (str(raw?.mismatchReason)) throw new MismatchError(str(raw.mismatchReason));
            throw new Error('AI 沒有產生任何題目。可能是教材裡和教學重點有關的內容太少，請確認教材後再出一次');
        }
        // normalizeQuestions 會去掉沒有題目的項目，這裡用同樣的條件對齊，代碼才不會標到別題
        const rawQs = arr(raw?.questions).filter(q => str(q?.q));
        const qs = attachSource(res.questions, rawQs);
        return { ...res, questions: syl.length ? attachSyllabus(qs, rawQs, syl) : qs };
    };
    let res = await ask();
    // 【System 2】程式檢查教學重點的每一項都有考到（老師寫「文法、單字」，AI 常常只出單字）。
    // 沒考到就直接補：只請 AI 出缺的那幾項，換掉題數最多那一項的最後幾題，總題數不變。
    // 補不到（例如教材裡真的沒有文法）才留給畫面上的系統檢查提醒老師。
    if (await strictChecks()) {
        const miss = missingFocus(res.questions, focus);
        if (miss.length) {
            onRetry?.('coverage');
            try { res = { ...res, questions: await fillMissing(res.questions, miss, ask, focus) }; }
            catch { /* 補題失敗就用原本的題目，畫面上的系統檢查會提醒老師 */ }
        }
    }
    return { title: res.title || `${subject} 課後練習`, questions: res.questions, madeBy: lastMadeBy() };
}

/**
 * 【System 2】系統檢查出問題的題目，直接請出題代理照問題清單改好（不是整題退回重出）。
 * items：[{ q（原本的題目）, issues（系統檢查列出的問題）}]，回傳改好的題目（順序、題數和 items 一樣；AI 少回的那題是 null）
 */
export async function repairQuestions({ subject, focus, material, items }) {
    const content = `科目：${subject}\n${englishNote(subject)}老師說明的今天教學重點：${focus}\n今天的教材：\n<material>\n${material}\n</material>\n\n`
        + `（這次不是重新出題：下面 ${items.length} 題被系統檢查出問題，請逐題改好。問題清單的每一點都要解決；`
        + `可以改題目、選項、答案、解析，必要時整題換掉，但要考同一個知識點。依原本的順序回傳 ${items.length} 題，mismatch 填 false，mismatchReason 和 title 給空字串。）\n\n`
        + items.map((it, k) => `第 ${k + 1} 題（原本的題目）：${JSON.stringify({ type: it.q.type, q: it.q.q, options: it.q.options, answer: it.q.answer, accept: it.q.accept, explain: it.q.explain, point: it.q.point })}\n系統檢查的問題：\n${it.issues.map(t => `- ${t}`).join('\n')}`).join('\n\n');
    const raw = await askWorker({ system: QUESTIONS_SYSTEM, schema: GEN_SCHEMA, content });
    const rawQs = arr(raw?.questions).filter(q => str(q?.q));
    const fixed = attachSource(normalizeQuestions(raw).questions, rawQs);
    // 課綱代碼沿用原本的題目（考的是同一個知識點）
    return items.map((it, k) => (fixed[k] ? { ...fixed[k], ...(it.q.syllabus ? { syllabus: it.q.syllabus } : {}), ...(fixed[k].source ? {} : it.q.source ? { source: it.q.source } : {}) } : null));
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
