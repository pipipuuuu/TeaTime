// ======================================================================
// 檔案：teatime-frontend/src/homework/source.js
// 這是什麼：標出每一題是從教材的哪裡出的（第幾頁＋教材原句）。
//          出題時 AI 抄一句教材原文（source）；程式再到教材裡找這一句，找得到才算數，順便算出在第幾頁。
//          AI 沒抄、抄錯（教材裡找不到），或老師自己加的題目：改用正確答案在教材裡找出現的那一行，標「推測」。
// 對應課程（PPT）：【System 2】AI 說的出處不直接相信，要由程式在教材裡核對
// ======================================================================

const flat = (s) => String(s || '').normalize('NFKC').toLowerCase().replace(/[^a-z0-9一-鿿]/g, '');
const PAGE_MARK = /^【第 (\d+) 頁】$/;

/** 在教材裡找一段文字，回傳 { page }（找到但不知道頁碼時 page 是 null）；找不到回 null */
function locate(text, material, pages) {
    const key = flat(text);
    if (key.length < 4) return null;
    if (pages?.texts?.length) {
        const i = pages.texts.findIndex(t => flat(t).includes(key));
        if (i >= 0) return { page: i + 1 };
    }
    let page = null;
    for (const part of String(material || '').split(/(【第 \d+ 頁】)/)) {
        const m = part.match(PAGE_MARK);
        if (m) { page = Number(m[1]); continue; }
        if (flat(part).includes(key)) return { page };
    }
    return null;
}

/** 一題的出處：{ page, quote, guessed }；完全找不到回 null */
export function sourceOf(q, material, pages) {
    const quote = String(q?.source?.quote || '').trim();
    if (quote) {
        const at = locate(quote, material, pages);
        if (at) return { page: at.page, quote, guessed: false };
    }
    // 用正確答案找；太短的答案（例如 is、5）到處都有，不拿來找
    const ans = q?.type === 'choice' ? q.options?.[q.answer] : q?.accept?.[0];
    const key = flat(ans);
    if (key.length < 3) return null;
    let page = null;
    for (const raw of String(material || '').split(/\n+/)) {
        const line = raw.trim(), m = line.match(PAGE_MARK);
        if (m) { page = Number(m[1]); continue; }
        if (!flat(line).includes(key)) continue;
        const short = line.length > 80 ? line.slice(0, 80) + '…' : line;
        return { page: locate(line, null, pages)?.page ?? page, quote: short, guessed: true };
    }
    return null;
}
