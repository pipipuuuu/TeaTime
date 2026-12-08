// ======================================================================
// 檔案：teatime-frontend/src/classroom/streamPolyfill.js
// 這是什麼：讓 iPad／iPhone 的 Safari 也能讀 PDF 的文字。
// pdf.js 讀文字時寫 `for await (const x of stream)`，但 Safari 的 ReadableStream 還不能這樣一段一段讀，
// 會出現「undefined is not a function (near '...e of t...')」。這裡補上同樣的功能（瀏覽器本來就有的話什麼都不做）。
// 主畫面和 pdf.js 的背景 worker（pdfWorker.js）都會載入這個檔案。
// ======================================================================
const RS = globalThis.ReadableStream;
if (RS && typeof RS.prototype[Symbol.asyncIterator] !== 'function') {
    const values = function ({ preventCancel = false } = {}) {
        const reader = this.getReader();
        let finished = false;
        const finish = () => { finished = true; try { reader.releaseLock(); } catch { /* 已經放開了 */ } };
        return {
            async next() {
                if (finished) return { done: true, value: undefined };
                const r = await reader.read();
                if (r.done) finish();
                return r;
            },
            // 迴圈中途 break／出錯：照標準的做法取消資料流
            async return(value) {
                if (!finished) {
                    if (!preventCancel) await reader.cancel(value).catch(() => {});
                    finish();
                }
                return { done: true, value };
            },
            [Symbol.asyncIterator]() { return this; },
        };
    };
    if (typeof RS.prototype.values !== 'function') RS.prototype.values = values;
    RS.prototype[Symbol.asyncIterator] = values;
}
