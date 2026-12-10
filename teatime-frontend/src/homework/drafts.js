// ======================================================================
// 檔案：teatime-frontend/src/homework/drafts.js
// 這是什麼：「下課自動產生課後複習草稿」。老師按下課後，系統用這堂課的教材＋上課備忘錄寫的
//          「今天的教學重點」在背景出題、規劃教法，存成草稿；老師在管理學生 →「課後作業」
//          檢查、修改、設定開放時間後才發布（human-in-the-loop，草稿不會自己發給學生）。
// 存放：瀏覽器 localStorage（teatime.homeworkDrafts），和作業一樣還沒搬到 MCP server。
// 對應課程（PPT）：【第 11 週 P41 協調者】下課這個事件觸發「出題 → 規劃教法」兩步；
//          【期末 System 2】出題後一樣跑 HomeworkPublish 的系統檢查，老師審過才發布
// ======================================================================
import { MaterialService } from '../../services/api.js';
import { generateQuestions, generatePlans, MismatchError, strictChecks } from './ai.js';
import { coordinateQuestions } from './coordinator.js';
import { friendlyError } from '../errors.js';
import { getActor } from '../mcp/client.js';

const K_DRAFTS = 'teatime.homeworkDrafts';
export const DRAFTS_EVENT = 'teatime:drafts';

const read = () => { try { return JSON.parse(localStorage.getItem(K_DRAFTS)) || []; } catch { return []; } };
const write = (all) => {
    try { localStorage.setItem(K_DRAFTS, JSON.stringify(all)); } catch { /* 無痕模式：草稿就只存在這次畫面 */ }
    window.dispatchEvent(new Event(DRAFTS_EVENT));
};

// 出題中途關掉頁面，草稿會一直停在 generating：超過 3 分鐘就當作中斷，讓老師自己按出題
// （sys2 會多跑驗證和自動修改，最久約 1～2 分鐘，抓 6 分鐘保險）
const STALE_MS = 6 * 60 * 1000;
const fixStale = (d) => (d.status === 'generating' && Date.now() - d.createdAt > STALE_MS
    ? { ...d, status: 'error', error: '出題中斷（出題時頁面被關掉了），請打開後按「AI 依教材出題」' } : d);
// 草稿存在這台電腦的瀏覽器：記下是哪位老師出的，換別的老師登入就看不到（舊草稿沒記，交給畫面用學生名單過濾）
const mineOnly = (d) => !d.teacherId || d.teacherId === getActor()?.id;
export const draftsOf = (studentId) => read().filter(d => d.studentId === studentId && mineOnly(d)).map(fixStale).sort((a, b) => b.createdAt - a.createdAt);
// 首頁「今天」的待辦：所有學生的草稿
export const allDrafts = () => read().filter(mineOnly).map(fixStale).sort((a, b) => b.createdAt - a.createdAt);
export function saveDraft(d) { write([...read().filter(x => x.id !== d.id), d]); }
export function deleteDraft(id) { write(read().filter(x => x.id !== id)); }

// ---- 出題範圍：只出「這堂課真的有上到的頁面」 ----
// 上課時一頁累計停留滿 60 秒（或老師在那頁畫過筆記）才算有上到；快速翻過去的不算
export const COVERED_MS = 60_000;
const MIN_RANGE_CHARS = 120; // 選到的頁面字太少（例如都是圖），就改用整份教材

/** 把選到的頁面（0 起算）接成出題用的文字，每頁前面標頁碼 */
export function rangeText(pages, selected = pages?.selected) {
    if (!pages?.texts?.length || !selected?.length) return '';
    return [...selected].sort((a, b) => a - b)
        .map(i => (pages.texts[i] || '').trim() ? `【第 ${i + 1} 頁】\n${pages.texts[i].trim()}` : '')
        .filter(Boolean).join('\n\n');
}
export const rangeUsable = (t) => (t || '').replace(/\s|【第 \d+ 頁】/g, '').length >= MIN_RANGE_CHARS;

/** 「第 1–2、5 頁」這種寫法（selected 0 起算） */
export function rangeLabel(selected = []) {
    const s = [...new Set(selected)].sort((a, b) => a - b).map(i => i + 1);
    const parts = [];
    for (let i = 0; i < s.length; i++) {
        let j = i;
        while (j + 1 < s.length && s[j + 1] === s[j] + 1) j++;
        parts.push(i === j ? `${s[i]}` : `${s[i]}–${s[j]}`);
        i = j;
    }
    return parts.length ? `第 ${parts.join('、')} 頁` : '';
}

/** 依草稿的 pages 決定出題用的教材文字：有上到的頁面夠用就用那幾頁，否則整份 */
export function questionMaterial(full, pages, selected = pages?.selected) {
    const t = rangeText(pages, selected);
    return rangeUsable(t) ? t : full;
}

export const DRAFT_STATUS = {
    generating: ['AI 出題中…', 'bg-[#8299A8]/15 text-[#8299A8]'],
    ready: ['待老師確認', 'bg-[#E5D298]/30 text-[#9A6B2F]'],
    needFocus: ['缺教學重點', 'bg-[#BA8781]/15 text-[#BA8781]'],
    error: ['出題失敗', 'bg-[#BA8781]/15 text-[#BA8781]'],
};

/**
 * 下課時呼叫（不用等它）：讀教材全文 → 依教學重點出 5 題 → 規劃每題教法 → 存成「待老師確認」草稿。
 * 沒寫教學重點就不出題（AI 會亂猜重點），草稿標成 needFocus 讓老師補寫。
 */
export async function createDraftAfterClass({ studentId, studentName, sessionId, classId, subject, focus, materialId, materialTitle, materialText, pages }) {
    // 同一堂課只出一份（下課按了好幾次、或重新整理後又按一次，都不會多出一樣的草稿）
    if (sessionId && read().some(x => x.sessionId === sessionId)) return;
    const d = {
        id: 'd' + Date.now(), teacherId: getActor()?.id || '', studentId, studentName, sessionId, classId, createdAt: Date.now(),
        subject, focus: (focus || '').trim(), materialId: materialId || null, fileName: materialTitle || '',
        material: '', questions: [], plans: [], title: '', status: 'generating', error: '',
        // 上課偵測到的頁面：{ total, texts[], minutes{頁:分}, ink[], selected[] }（頁碼 0 起算）
        pages: pages?.texts?.length ? pages : null,
    };
    if (!d.focus) { saveDraft({ ...d, status: 'needFocus' }); return; }
    if (!materialId) { saveDraft({ ...d, status: 'error', error: '這堂課沒有選教材' }); return; }
    saveDraft(d);
    try {
        let text = '', textErr = '';
        try {
            const full = await MaterialService.getMaterialContent(materialId); // 雲端教材也讀得到全文
            text = full.content || '';
            if (!text.trim() && full.textError) throw new Error(full.textError);
            d.fileName = full.filename || d.fileName;
        } catch (e) { text = materialText || ''; textErr = e?.message || ''; } // 讀不到全文就用上課畫面上那份
        if (!text.trim()) throw new Error(textErr || '這份教材讀不到文字（可能是掃描的圖片 PDF）');
        d.material = text; // 發布給學生的是整份（星星助教要有整章的知識）
        const src = questionMaterial(text, d.pages); // 出題只用有上到的頁面
        // sys1：直接用 AI 的題目。sys2：交給協調器（照出題表出題 → MCP 驗證 → 有問題的直接改一次），審查結果和每一輪紀錄一起存進草稿
        const strict = await strictChecks();
        const q = strict
            ? await coordinateQuestions({ subject, focus: d.focus, material: src, materialId })
            : await generateQuestions({ subject, focus: d.focus, material: src });
        const plans = await generatePlans({ subject, focus: d.focus, material: src, questions: q.questions });
        saveDraft({ ...d, title: q.title, questions: q.questions, plans, status: 'ready',
            review: q.review || null, reviewLog: q.log || [], fixes: q.fixes || [], madeBy: q.madeBy || '' });
    } catch (e) {
        const msg = e instanceof MismatchError ? `教學重點和教材對不上：${friendlyError(e)}` : (friendlyError(e, '出題失敗'));
        saveDraft({ ...d, status: 'error', error: msg });
    }
}
