// ======================================================================
// 檔案：teatime-frontend/src/notify/parentDrafts.js
// 這是什麼：家長報告的「草稿」。老師下課填好課堂回報、但還不想傳，就先存成草稿（記下是哪一天寫的）；
//          之後在「家長通知」那位家長的頁面按「使用」，草稿會放進打字框，老師可以再改，確認後才送出。
// 存放：瀏覽器 localStorage（teatime.parentDrafts），和課後作業草稿一樣還沒搬到 MCP server。
// 對應課程（PPT）：【第 6 週 P9 使用者同意】草稿不會自己送出，一定要老師按送出、再按核准
// ======================================================================
import { useEffect, useState } from 'react';

const K = 'teatime.parentDrafts';
const EVENT = 'teatime:parentDrafts';

const read = () => { try { return JSON.parse(localStorage.getItem(K)) || []; } catch { return []; } };
const write = (all) => {
    try { localStorage.setItem(K, JSON.stringify(all)); } catch { /* 無痕模式：草稿只存在這次畫面 */ }
    window.dispatchEvent(new Event(EVENT));
};

/** 一位學生的家長報告草稿，新的在前面 */
export const parentDraftsOf = (studentId) => read().filter(d => d.studentId === studentId).sort((a, b) => b.createdAt - a.createdAt);

/** 存一份草稿。kind：'class_report'（下課的課堂回報，送出時標「課堂回報」）或 'text'（一般訊息） */
export function saveParentDraft({ studentId, text, kind = 'text', sessionId = null, id = null }) {
    const d = { id: id || 'pd' + Date.now(), studentId, text, kind, sessionId, createdAt: Date.now() };
    write([...read().filter(x => x.id !== d.id), d]);
    return d;
}
export function deleteParentDraft(id) { write(read().filter(x => x.id !== id)); }

/** 「12月9日」 */
export const draftDate = (ms) => { const d = new Date(ms); return `${d.getMonth() + 1}月${d.getDate()}日`; };

export function useParentDrafts(studentId) {
    const [list, setList] = useState(() => parentDraftsOf(studentId));
    useEffect(() => {
        const sync = () => setList(parentDraftsOf(studentId));
        sync();
        window.addEventListener(EVENT, sync);
        window.addEventListener('storage', sync);
        return () => { window.removeEventListener(EVENT, sync); window.removeEventListener('storage', sync); };
    }, [studentId]);
    return list;
}
