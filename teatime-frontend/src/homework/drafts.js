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

const K_DRAFTS = 'teatime.homeworkDrafts';
export const DRAFTS_EVENT = 'teatime:drafts';

const read = () => { try { return JSON.parse(localStorage.getItem(K_DRAFTS)) || []; } catch { return []; } };
const write = (all) => {
    try { localStorage.setItem(K_DRAFTS, JSON.stringify(all)); } catch { /* 無痕模式：草稿就只存在這次畫面 */ }
    window.dispatchEvent(new Event(DRAFTS_EVENT));
};

// 出題中途關掉頁面，草稿會一直停在 generating：超過 3 分鐘就當作中斷，讓老師自己按出題
// （sys2 會多跑驗證和退回重出，最久要 3～4 分鐘，所以抓 6 分鐘）
const STALE_MS = 6 * 60 * 1000;
const fixStale = (d) => (d.status === 'generating' && Date.now() - d.createdAt > STALE_MS
    ? { ...d, status: 'error', error: '出題中斷（出題時頁面被關掉了），請打開後按「AI 依教材出題」' } : d);
export const draftsOf = (studentId) => read().filter(d => d.studentId === studentId).map(fixStale).sort((a, b) => b.createdAt - a.createdAt);
// 首頁「今天」的待辦：所有學生的草稿
export const allDrafts = () => read().map(fixStale).sort((a, b) => b.createdAt - a.createdAt);
export function saveDraft(d) { write([...read().filter(x => x.id !== d.id), d]); }
export function deleteDraft(id) { write(read().filter(x => x.id !== id)); }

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
export async function createDraftAfterClass({ studentId, studentName, sessionId, classId, subject, focus, materialId, materialTitle, materialText }) {
    // 同一堂課只出一份（下課按了好幾次、或重新整理後又按一次，都不會多出一樣的草稿）
    if (sessionId && read().some(x => x.sessionId === sessionId)) return;
    const d = {
        id: 'd' + Date.now(), studentId, studentName, sessionId, classId, createdAt: Date.now(),
        subject, focus: (focus || '').trim(), materialId: materialId || null, fileName: materialTitle || '',
        material: '', questions: [], plans: [], title: '', status: 'generating', error: '',
    };
    if (!d.focus) { saveDraft({ ...d, status: 'needFocus' }); return; }
    if (!materialId) { saveDraft({ ...d, status: 'error', error: '這堂課沒有選教材' }); return; }
    saveDraft(d);
    try {
        let text = '';
        try {
            const full = await MaterialService.getMaterialContent(materialId); // 雲端教材也讀得到全文
            text = full.content || '';
            d.fileName = full.filename || d.fileName;
        } catch { text = materialText || ''; } // 讀不到全文就用上課畫面上那份
        if (!text.trim()) throw new Error('這份教材讀不到文字（可能是掃描的圖片 PDF）');
        d.material = text;
        // sys1：直接用 AI 的題目。sys2：交給協調器（出題 → MCP 驗證 → 沒過的退回重出），審查結果和每一輪紀錄一起存進草稿
        const strict = await strictChecks();
        const q = strict
            ? await coordinateQuestions({ subject, focus: d.focus, material: text, materialId })
            : await generateQuestions({ subject, focus: d.focus, material: text });
        const plans = await generatePlans({ subject, focus: d.focus, material: text, questions: q.questions });
        saveDraft({ ...d, title: q.title, questions: q.questions, plans, status: 'ready',
            review: q.review || null, reviewLog: q.log || [] });
    } catch (e) {
        const msg = e instanceof MismatchError ? `教學重點和教材對不上：${friendlyError(e)}` : (friendlyError(e, '出題失敗'));
        saveDraft({ ...d, status: 'error', error: msg });
    }
}
