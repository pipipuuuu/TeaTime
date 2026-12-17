// ======================================================================
// 檔案：teatime-frontend/src/aiFirst.js
// 這是什麼：老師選的「出題先用哪個 AI」（自動／付費 AI／Gemini／Cloudflare），存在這台瀏覽器。
//          智能出題、課後作業 AI 出題、下課後自動出作業都會帶這個設定給後端；其他 AI 還是會當備用。
//          付費 AI＝老師提供的 atptoken（每天有上限，用不了後端會自動改用免費的 Cloudflare／Gemini）。
// ======================================================================
const KEY = 'teatime.aiFirst';

export const AI_FIRST_OPTIONS = [
    { value: 'auto', label: '自動', hint: '照後端設定' },   // 實際先用哪個，AiFirstPicker 會問後端（/api/ai/status）
    { value: 'atp', label: '付費 AI', hint: '先用老師的付費 AI（品質最好；每天有上限，用不了會自動改用免費的）', paid: true },
    { value: 'gemini', label: 'Gemini', hint: '先用免費的 Gemini，失敗再用 Cloudflare（付費 AI 最後才用）' },
    { value: 'cloudflare', label: 'Cloudflare', hint: '先用免費的 Cloudflare，失敗再用 Gemini（付費 AI 最後才用）' },
];

const NAMES = { atp: '老師的付費 AI', gemini: 'Gemini', cloudflare: 'Cloudflare' };

// 「自動」底下那行說明：後端現在實際先用哪個 AI、付費 AI 今天用了多少
export function autoHint(status) {
    if (!status) return '照後端設定';
    const p = status.paid || {};
    const used = p.configured ? `今天用了 $${Number(p.spent || 0).toFixed(3)}／上限 $${Number(p.cap || 0).toFixed(2)}` : '';
    if (p.configured && p.available) {
        return `照後端設定（目前先用老師的付費 AI ${p.model}，${used}；用不了會自動改用免費的）`;
    }
    if (p.configured) {
        return `照後端設定（付費 AI 現在不能用：${p.reason}；目前先用免費的 ${NAMES[status.main] || status.main}）`;
    }
    return `照後端設定（目前先用 ${NAMES[status.main] || status.main}）`;
}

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
