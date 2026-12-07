// ======================================================================
// 檔案：teatime-frontend/src/errors.js
// 這是什麼：把錯誤換成老師看得懂的一句話。程式內部的錯誤（英文、錯誤代碼、Failed to fetch…）不顯示在畫面上，
//          只印在瀏覽器的開發者工具（console），方便我們除錯。
// ======================================================================
const CJK = /[\u4e00-\u9fff]/;
const TECH = /[A-Za-z]{2,}(?:[\s_.:/-]+[A-Za-z]{2,}){3,}|https?:\/\/|Traceback|Error\b|Exception|\{"|\(HTTP \d{3}\)|（\d{3}）/;

export const GENERIC_ERROR = '系統發生問題，請稍後再試。';

/** 我們自己寫給老師看的中文訊息就照用；其他一律換成 fallback */
export function friendlyError(e, fallback = GENERIC_ERROR) {
    const msg = String(e?.message ?? e ?? '').trim();
    if (msg && CJK.test(msg) && !TECH.test(msg)) return msg;
    if (e) console.warn('[TeaTime] 原始錯誤：', e);
    return fallback;
}

/** fetch 連不到伺服器時（TypeError: Failed to fetch）換成中文；按取消（AbortError）照原樣往上丟 */
export function safeFetch(...args) {
    return fetch(...args).catch((e) => {
        if (e?.name === 'AbortError') throw e;
        console.warn('[TeaTime] 連線失敗：', e);
        throw new Error('連不到伺服器，請確認網路連線，或稍後再試。');
    });
}
