// ======================================================================
// 檔案：teatime-frontend/src/aiFirst.js
// 這是什麼：老師選的「出題先用哪個 AI」（自動／Gemini／Cloudflare），存在這台瀏覽器。
//          智能出題、課後作業 AI 出題、下課後自動出作業都會帶這個設定給後端；另一個 AI 還是會當備用。
// ======================================================================
const KEY = 'teatime.aiFirst';

export const AI_FIRST_OPTIONS = [
    { value: 'auto', label: '自動', hint: '照後端設定（目前先用 Cloudflare）' },
    { value: 'gemini', label: 'Gemini', hint: '先用 Gemini，失敗再用 Cloudflare' },
    { value: 'cloudflare', label: 'Cloudflare', hint: '先用 Cloudflare，失敗再用 Gemini' },
];

export function getAiFirst() {
    try {
        const v = localStorage.getItem(KEY);
        return AI_FIRST_OPTIONS.some(o => o.value === v) ? v : 'auto';
    } catch {
        return 'auto';
    }
}

export function setAiFirst(value) {
    try { localStorage.setItem(KEY, value); } catch { /* 無痕模式存不了：這次照選的用，下次回到自動 */ }
}
