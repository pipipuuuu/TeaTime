// ======================================================================
// 檔案：teatime-frontend/src/classroom/answerKey.js
// 這是什麼：備課時，從老師的考卷／詳解版 PDF 自動找出「有哪些大題、每題的題號、答案、題目在第幾頁哪裡」。
// 全部用程式（讀 PDF 裡的文字和位置），不用 AI，所以不花額度、不會亂改老師的詳解。
// 找不準的地方老師在備課畫面點一下就能改；掃描成圖片的 PDF 讀不到文字，就由老師自己填答案卡。
//
// 處理過的排版（測試用的是 10 份康軒題庫光碟題本，國英數自社五科都有）：
//   - 一般橫式考卷：「一、選擇題」「（ C ）1.」「1. … 答案：C」
//   - 直書（國文）：一個字一個字往下排，一行一行由右往左讀；同一頁還可能分上下兩段
//   - 直式紙張分左右兩欄（題庫題本）、橫式紙張一張印兩頁
//   - 答案在題目後面另起一行：「《答案》C」「【答案】C」「答案：C」「答：C」
//   - 題庫題本每題前面有「題號：1501003304 難易度：中 學習內容：A-7-1」這種資料：不是答案，要拿掉
//   - 題庫好幾個單元印在一起，每個單元題號都從 1 開始：分成不同大題（名稱用單元標題＋題型），讓老師挑
//   - 答案集中印在最後：「1.C 2.B 3.D」或「1.(C) 2.(B)」
// ======================================================================

const CN_NUM = '一二三四五六七八九十';
const HEADER = new RegExp(`^([${CN_NUM}]{1,3})\\s*[、.．]\\s*(.*)$`);
// 題號：「1.」「12、」「（ C ）3.」「(B)4.」「（ 像觀摹 ）1.」（改錯題括號裡是答案）
//   題庫題本偶爾少了點：「44題號：1503002240」
const NUMBER = /^\s*(?:[（(]([^)）]{0,16})[)）])?\s*(\d{1,3})\s*(?:[.．、](?!\d)|(?=題號\s*[:：]))/;
const LETTER = /^\s*([A-EＡ-Ｅa-e])\s*$/;
// 題目後面另起一行的答案：《答案》C、【答案】C、[答案] C、答案：C、答：C、Ans: C
const ANSWER_LINE = /^(?:[《【[〔]\s*(?:參考)?答\s*案?\s*[》】\]〕]\s*[:：]?|(?:參考)?答\s*案?\s*[:：]|Ans(?:wer)?\s*[:：.])\s*(.*)$/i;
const ANSWER_INLINE = /[《【[〔]\s*答\s*案\s*[》】\]〕]\s*[:：]?\s*([^\s，。；]+)|答\s*案\s*[:：]\s*[（(]?\s*([A-EＡ-Ｅ])(?![A-Za-z])/;
// 題庫題本的題目資料（不是答案）。從「題號：」開始整串拿掉
const META = /(題號|難易度|學習內容|學習表現|核心素養|知識點|知識類型|主題|出處|配分)\s*[:：]/;
const EXPLAIN = /^(詳解|解析|說明|解題|提示)\s*[:：]/;
const LEADER = /\.{5,}|…{3,}|·{5,}/;                     // 目次的「……12」
// 單元標題（題庫題本每個單元題號重新從 1 開始）
const UNIT = /^(?:CH\s*\d|L\s*\d{1,2}(?!\d)|Lesson\s*\d|Unit\s*\d|第\s*[一二三四五六七八九十\d]+\s*[課章單元回]|自學\s*[一二三四五六七八九十]|\d{1,2}\s*-\s*\d{1,2}(?![\d.]))/i;
// 題型標籤（題庫題本放在每組題目前面的短字，例如「選擇」「文意字彙」「國字及注音」）
const LABEL = /^(?:單選|多選|選擇|是非|填充|配合|題組|閱讀(?:測驗|理解)?|克漏字|文意字彙|字彙|單字|文法|句型|聽力|國字(?:及|與)?注音|字音|字形|字義|注釋|解釋|成語|默寫|改錯|簡答|問答|計算|應用|作圖|非選(?:擇題)?|混合題|素養題)(?:題|測驗)?$/;
// 題組裡的小題：「（）1. (A)…」「(B)2.」（題庫題本一個題號底下有好幾小題）
const SUB = /^\s*[（(]\s*([A-EＡ-Ｅ]?)\s*[)）]\s*(\d{1,2})\s*[.．](?!\d)/;
// 小題的答案：「1. B2. D3. C」「(1)B(2)C」
const SUB_ANSWER = /[（(]?(\d{1,2})\s*[)）.．]\s*([A-EＡ-Ｅ]{1,4})(?![A-Za-z])/g;
// 答案集中印在最後：「1.C 2.B」「1.(C)」「1 C」
const LIST_PAIR = /(?<![\d.])(\d{1,3})\s*[.．、:：]?\s*[（(]?\s*([A-EＡ-Ｅ])\s*[)）]?(?![A-Za-z])/g;

// 粗體字有些 PDF 會把每個字印兩次（「一一、、國國字字」），很多字和下一個字一樣，就把重複的收成一個
export function undouble(text) {
    const t = text.replace(/\s+/g, ' ');
    const chars = [...t];
    if (chars.length < 6) return t;   // 太短的不判斷（「5-Ⅳ-3」的Ⅳ沒讀到變成「5--3」，不能收成「5-3」）
    let same = 0;
    for (let i = 0; i + 1 < chars.length; i++) if (chars[i] === chars[i + 1] && chars[i] !== ' ') same++;
    if (same * 2 < chars.length * 0.5) return t;
    let out = '';
    for (let i = 0; i < chars.length; i++) {
        out += chars[i];
        if (chars[i] === chars[i + 1]) i++;
    }
    return out;
}

const toHalf = (s) => String(s).normalize('NFKC');
/** 單元標題整理成大題名稱：「CH3一元一次方程式3-1代數式的化簡」只留最細的「3-1代數式的化簡」；
 *  英文保留字中間的空白（「L5_What Are You Doing？」→「L5 What Are You Doing？」），中文字中間的空白拿掉 */
function unitName(text) {
    let t = text.replace(/[_＿]/g, ' ').replace(/\s+/g, ' ').trim();
    const sub = t.match(/\d{1,2}\s*-\s*\d{1,2}(?![\d.])/);
    if (sub && sub.index > 0) t = t.slice(sub.index);
    t = t.replace(/(?<=[\u4e00-\u9fff\d])\s+(?=[\u4e00-\u9fff])|(?<=[\u4e00-\u9fff])\s+(?=\d)/g, '');
    return [...t].length > 24 ? [...t].slice(0, 24).join('') + '…' : t;
}
// 題號自然排序：「2」在「10」前面，「1(2)」在「1(1)」後面
const numKey = (n) => { const m = String(n).match(/^(\d+)(?:\((\d+)\))?/); return m ? Number(m[1]) * 1000 + Number(m[2] || 0) : 0; };
const toHalfLetter = (c) => toHalf(c).toUpperCase();

// ---- PDF 文字片段 → 一段一段的文字 ----

/** 這頁是不是直書：照 PDF 裡的順序，單字的下一個字多半在「正下方」而不是「右邊」 */
function isVertical(parts) {
    let down = 0, right = 0;
    for (let i = 0; i + 1 < parts.length; i++) {
        const a = parts[i], b = parts[i + 1];
        if ([...a.text.trim()].length !== 1 || a.rot) continue;
        const dx = b.x - a.x, dy = b.y - a.y;
        if (Math.abs(dx) <= 2 && dy > 0 && dy <= a.h * 1.8) down++;
        else if (Math.abs(dy) <= 2 && dx > 0 && dx <= a.h * 1.8) right++;
    }
    return down >= 20 && down > right * 2;
}

/** 直書：同一個 x 的字由上往下接成一直行；中間空太多就斷開。橫著印的標題（字比較寬）自己一段 */
function verticalSegments(parts) {
    // 兩位數題號有時被 PDF 存成兩個字串（「2」和「4.」並排在同一條基線上），先併回「24.」，
    // 不然「4.」會被分到隔壁那一直行，這一題就找不到
    parts = parts.slice().sort((a, b) => a.y - b.y || a.x - b.x);
    for (let i = 0; i + 1 < parts.length; i++) {
        const a = parts[i], b = parts[i + 1];
        if (a.rot || b.rot || Math.abs(a.y - b.y) > 1 || !/^\d{1,2}$/.test(a.text.trim()) || !/^\d{1,2}\s*[.．、]?$/.test(b.text.trim())) continue;
        const gap = b.x - (a.x + a.w);
        if (gap < -1 || gap > 2) continue;
        parts.splice(i, 2, { ...a, w: b.x + b.w - a.x, text: a.text.trim() + b.text.trim() });
    }
    const cols = [], flat = [], others = [];
    // 先用一般的單一個字定出每一直行的 x（最準），轉 90 度的數字、「12.」這種題號再放進最近的那一行（它們的 x 會偏幾 pt）
    for (const p of parts) {
        // 題號「13.」比一個字寬，但它是直行的一部分；其他比較寬的是橫著印的標題
        if (!p.rot && p.w > p.h * 1.4 && !/^\s*\d{1,3}\s*[.．、]?\s*$/.test(p.text)) { flat.push({ x: p.x, y: p.y - p.h, r: p.x + p.w, b: p.y, text: p.text }); continue; }
        if (p.rot || [...p.text.trim()].length !== 1) { others.push(p); continue; }
        const c = cols.find(c => Math.abs(c.x - p.x) <= Math.max(3.5, p.h * 0.35));
        if (c) c.ps.push(p); else cols.push({ x: p.x, ps: [p] });
    }
    for (const p of others) {
        let best = null;
        for (const c of cols) if (Math.abs(c.x - p.x) <= Math.max(4, p.h * 0.6) && (!best || Math.abs(c.x - p.x) < Math.abs(best.x - p.x))) best = c;
        if (best) best.ps.push(p); else cols.push({ x: p.x, ps: [p] });
    }
    const segs = [];
    for (const c of cols) {
        c.ps.sort((a, b) => a.y - b.y);
        let run = null;
        for (const p of c.ps) {
            // 一般的字：y 是字的底；轉 90 度印的數字（題號 1503002127）：y 是字串的頂，往下長字串寬度那麼長
            const top = p.rot ? p.y : p.y - p.h, bottom = p.rot ? p.y + p.w : p.y;
            if (run && top - run.end < p.h * 1.3) { run.text += p.text; run.end = Math.max(run.end, bottom); run.r = Math.max(run.r, p.x + p.h); }
            else { run = { x: c.x, y: top, end: bottom, r: c.x + p.h, text: p.text }; segs.push(run); }
        }
    }
    return [...segs.map(s => ({ x: s.x, y: s.y, r: s.r, b: s.end, text: s.text, v: true })), ...flat];
}

// pdf.js 的文字片段 → 一段一段的文字（同一行、靠在一起的字併成一段；兩欄排版會分成兩段）
// items：getTextContent().items；pageH、pageW：頁面大小（pt）。回傳 [{ x, y, r, b, text, v? }]，y 從頁面上緣算（pt）
export function segmentsFromItems(items, pageH, pageW = 0) {
    const parts = items.filter(it => it.str && it.str.trim()).map(it => {
        const t = it.transform;
        return { x: t[4], y: pageH - t[5], w: it.width || 0, h: it.height || Math.abs(t[3]) || 10,
            rot: Math.abs(t[1]) > 0.1 || Math.abs(t[2]) > 0.1, text: it.str };
    });
    if (isVertical(parts)) return verticalSegments(parts);
    parts.sort((a, b) => (Math.abs(a.y - b.y) > 3 ? a.y - b.y : a.x - b.x));
    const mid = pageW / 2;
    const segs = [];
    for (const p of parts) {
        const last = segs[segs.length - 1];
        // 靠很近的併起來；括號還沒關（「（」＋「像觀摹」＋「）1.」）也併起來
        const open = last && /[（(][^)）]*$/.test(last.text);
        // 兩欄排版：左欄行尾和右欄行首有時只差幾 pt，跨過頁面中線的就不要併（不然「…the sun is24.題號」會黏在一起）
        const crossesGutter = mid && last && last.x < mid - 20 && p.x >= mid - 20 && p.x - last.r > 3;
        if (last && !crossesGutter && Math.abs(p.y - last.y) <= 3 && (p.x - last.r < 18 || open || /^\s*[)）]/.test(p.text))) {
            last.text += p.text; last.r = Math.max(last.r, p.x + p.w);
        } else segs.push({ x: p.x, y: p.y, r: p.x + p.w, text: p.text });
    }
    return segs.map(({ x, y, r, text }) => ({ x, y, r, b: y, text }));
}

// ---- 閱讀順序 ----

/** 一頁的段落排成閱讀順序，每段加上 col（第幾欄／第幾段） */
function readingOrder(pg) {
    const segs = pg.segs.map(s => ({ r: s.x, b: s.y, ...s }));
    if (!segs.length) return [];
    if (segs.filter(s => s.v).length > segs.length / 2) {
        // 直書：先分上下段（直行在 y 上重疊的算同一段），每段裡由右往左、由上往下
        const bands = [];
        for (const s of segs.filter(s => s.v).sort((a, b) => a.y - b.y)) {
            const band = bands.find(bd => s.y <= bd.end - 3 && s.b >= bd.start + 3);
            if (band) { band.start = Math.min(band.start, s.y); band.end = Math.max(band.end, s.b); }
            else bands.push({ start: s.y, end: s.b });
        }
        bands.sort((a, b) => a.start - b.start);
        const bandOf = s => { const i = bands.findIndex(bd => s.y <= bd.end && s.b >= bd.start); return i >= 0 ? i : bands.filter(bd => bd.end < s.y).length - 0.5; };
        return segs.map(s => ({ ...s, col: bandOf(s) })).sort((a, b) => a.col - b.col || b.x - a.x || a.y - b.y);
    }
    // 橫書：橫式紙張一張印兩頁 → 左右兩半；直式紙張也可能分左右兩欄（很多行從中線右邊開始，幾乎沒有跨過中線的行）
    const mid = pg.w / 2;
    const landscape = pg.w > pg.h * 1.15;
    const rightStarts = segs.filter(s => s.x >= mid - 20).length;
    const crossing = segs.filter(s => s.x < mid - 20 && s.r > mid + 20).length;
    const twoCols = landscape || (segs.length >= 12 && rightStarts >= segs.length * 0.25 && crossing <= segs.length * 0.12);
    return segs.map(s => ({ ...s, col: twoCols && s.x >= mid - 20 ? 1 : 0 }))
        .sort((a, b) => a.col - b.col || (Math.abs(a.y - b.y) > 3 ? a.y - b.y : a.x - b.x));
}

// ---- 答案 ----

/** 「《答案》C」後面的字整理成答案：選擇題回傳字母（可能好幾個，多選題），其他回傳文字 */
function cleanAnswer(raw) {
    let t = toHalf(raw || '').replace(/^[\s:：]+/, '').replace(/[。．.]$/, '').trim();
    t = t.split(/\s*(?:詳解|解析|說明)\s*[:：]/)[0].trim();
    const letters = t.replace(/[\s()（）,，、]/g, '');
    if (/^[A-Ea-e]{1,4}$/.test(letters) && !/[a-z]{2}/.test(t)) return letters.toUpperCase();
    return t;
}
const isLetters = (a) => /^[A-E]{1,4}$/.test(a || '');
// 填充題的答案要短（一個詞、一個數字）；太長的是解釋，留給老師參考
const shortText = (a) => { const s = String(a || ''); return s && (/[一-鿿]/.test(s) ? [...s].length <= 10 : s.length <= 24); };

// 找出答案卡。pages：[{ w, h, segs }]（w、h 是頁面大小 pt）。
// 回傳 sections：[{ name, pages: [第一頁, 最後一頁]（從 1 算）, items: [{ n, type, answer, pos: { page, x, y } }] }]
//   pos 用「頁寬 = 1」的單位（和上課頁的 PageStage 一樣），上課時可以直接跳到那一題
//   from、to：只看第幾頁到第幾頁（從 1 算，一份 PDF 常常好幾課的卷子印在一起）
export function detectAnswerCard(pages, { from = 1, to = pages.length } = {}) {
    const all = [];
    pages.forEach((pg, page) => {
        if (page + 1 < from || page + 1 > to) return;
        for (const s of readingOrder(pg)) all.push({ ...s, page, pw: pg.w });
    });

    // 直書的題庫題本：題號「12.」和後面的「題號：…」有時被拆成兩個直行（x 差幾 pt），併回同一段，不然那題會漏掉
    for (let i = 0; i < all.length; i++) {
        const s = all[i];
        if (!s || !/^\s*\d{1,3}\s*[.．、]\s*$/.test(s.text)) continue;
        const j = all.findIndex((t, k) => t && k !== i && Math.abs(k - i) <= 12 && t.page === s.page
            && new RegExp(`^\\s*${META.source}`).test(t.text) && Math.abs(t.x - s.x) <= 20 && Math.abs(t.y - s.y) <= 24);
        if (j < 0) continue;
        const merged = { ...s, text: s.text.trim() + all[j].text };
        all[Math.min(i, j)] = merged;
        all[Math.max(i, j)] = null;
    }
    for (let i = all.length - 1; i >= 0; i--) if (!all[i]) all.splice(i, 1);

    // 題庫題本：每題都有「題號：1501003304」這種資料。這種檔案只有帶資料的那行才是一題，
    // 其他「1.」開頭的行是題組裡的小題，或詳解裡的「1.由…可知」
    const bank = all.filter(s => NUMBER.test(s.text) && META.test(s.text)).length >= 3;
    const sections = [];
    const listAnswers = [];          // 集中印在最後的答案：[{ n, a }]，照出現的順序
    let cur = null, last = null;     // 目前的大題、最後一題
    // unit、label：目前大題的單元和題型。單元／題型標題先記在 next…，等題號真的重新開始才換大題
    //（題目文字裡剛好有一行「應用」「5-3」，不能就切出一個新大題）
    let unit = '', label = '', nextUnit = '', nextLabel = '', pending = false;
    let explicit = null, forced = true, explaining = false, prevMeta = false;
    const open = () => {
        if (pending) { unit = nextUnit; label = nextLabel; }
        const name = explicit || [unit, label].filter(Boolean).join('・') || '題目';
        cur = { name, unit, items: [], seen: new Set(), lastN: 0, first: null, end: null }; sections.push(cur);
        forced = false; pending = false;
    };

    for (const s of all) {
        const text = undouble(s.text).trim();
        if (!text || LEADER.test(text)) continue;
        // 題庫資料太長，直書時會斷到下一行（「知識類型：詞語」＋「字義」），接在資料後面的短字不是題型標題
        const afterMeta = prevMeta; prevMeta = META.test(text);

        const ans = text.match(ANSWER_LINE);
        if (ans) {
            explaining = false;
            if (!last) continue;
            // 題組的答案「1. B2. D3. C」「(1)B(2)C」：一小題一個答案
            const subs = [...toHalf(ans[1]).matchAll(SUB_ANSWER)];
            if (subs.length >= 2) last.subAns = subs.map(p => p[2].toUpperCase());
            else if (!last.answer) last.answer = cleanAnswer(ans[1]);
            continue;
        }
        if (EXPLAIN.test(text)) { explaining = true; continue; }
        // 答案集中在一起：一行裡有兩組以上「題號＋字母」，而且不是題目（沒有「題號：」）
        const pairs = [...toHalf(text).matchAll(LIST_PAIR)];
        if (pairs.length >= 2 && !META.test(text) && pairs.map(p => p[0]).join('').length >= text.replace(/\s/g, '').length * 0.6) {
            pairs.forEach(p => listAnswers.push({ n: Number(p[1]), a: toHalfLetter(p[2]) }));
            continue;
        }
        const h = text.match(HEADER);
        // 「一、選擇題」：一般考卷的大題（題庫題本題目文字裡的「一、」不算）
        if (h && !NUMBER.test(text) && !bank) {
            explicit = (h[2] || '').replace(/[（(].*$/, '').replace(/\s+/g, '').slice(0, 16) || `第${h[1]}大題`;
            forced = true;
            continue;
        }
        if (UNIT.test(text) && !META.test(text) && !NUMBER.test(text)) {
            nextUnit = unitName(text); nextLabel = ''; pending = true;
            continue;
        }
        if (LABEL.test(text.replace(/\s+/g, '')) && !afterMeta) {
            if (!pending) nextUnit = unit;
            nextLabel = text.replace(/\s+/g, ''); pending = true;
            continue;
        }

        if (bank && !META.test(text)) {
            // 題庫題本：不是一題的開頭。題組的小題記下來，詳解裡的字跳過
            const sub = !explaining && last && text.match(SUB);
            if (sub) last.subs.push(sub[1] ? toHalfLetter(sub[1]) : '');
            else if (!explaining && last && /[（(]\s*[AＡ]\s*[)）]/.test(text) && /[（(]\s*[BＢ]\s*[)）]/.test(text)) last.options = true;
            continue;
        }
        const m = text.match(NUMBER);
        if (!m) {
            if (!last) continue;
            const inl = text.match(ANSWER_INLINE);
            if (inl && !last.answer) last.answer = cleanAnswer(inl[1] || inl[2]);
            if (/[（(]\s*[AＡ]\s*[)）]/.test(text) && /[（(]\s*[BＢ]\s*[)）]/.test(text)) last.options = true;
            continue;
        }
        const n = Number(m[2]);
        if (!n || n > 200) continue;
        explaining = false;
        // 新的大題：剛看到大題／單元／題型標題，或題號又從 1 開始（題庫題本每個單元重新編號）
        //   剛看到的單元／題型標題，要等題號重新開始（或大題還沒有題目）才算數
        if (!cur || forced || (n === 1 && cur.lastN >= 1) || (pending && (n <= cur.lastN || !cur.items.length))) {
            if (pending) explicit = null;
            open();
        } else if (cur.seen.has(n)) continue;   // 同一大題重複出現的題號（例如詳解裡又寫一次「1. (C)…」）
        cur.seen.add(n); cur.lastN = n;
        cur.first ??= s.page; cur.end = s.page;

        const inParen = (m[1] || '').trim();
        // 題號那一行後面的字：拿掉題庫的題目資料（題號：… 難易度：…）
        const meta = text.search(META);
        const rest = (meta >= 0 ? text.slice(m[0].length, meta) : text.slice(m[0].length)).trim();
        let answer = '';
        const letter = inParen.match(LETTER)?.[1];
        if (letter) answer = toHalfLetter(letter);
        else if (inParen && !/^\s*$/.test(inParen)) answer = inParen;              // 改錯題：括號裡是答案
        if (!answer) { const inl = text.match(ANSWER_INLINE); if (inl) answer = cleanAnswer(inl[1] || inl[2]); }
        // 「1.一「ㄇㄟˊ」銅板：枚」：詳解版在最後一個冒號後面寫答案（有題庫資料的行不算）
        let tail = '';
        if (meta < 0) {
            const colon = Math.max(rest.lastIndexOf('：'), rest.lastIndexOf(':'));
            if (colon > 0) tail = rest.slice(colon + 1).replace(/[。．.]$/, '').trim();
        }
        last = { n: String(n), answer, tail, subs: [], subAns: null, options: /[（(]\s*[AＡ]\s*[)）]/.test(text) && /[（(]\s*[BＢ]\s*[)）]/.test(text),
            pos: { page: s.page, x: +(s.x / s.pw).toFixed(4), y: +(s.y / s.pw).toFixed(4) } };
        cur.items.push(last);
    }

    // 答案集中印在最後：補給還沒有答案的題目（同一個題號出現好幾次時，依序給第 1、2…個大題）
    if (listAnswers.length) {
        const used = new Map();
        for (const { n, a } of listAnswers) {
            const k = used.get(n) || 0;
            const targets = sections.filter(sec => sec.items.some(i => Number(i.n) === n));
            const item = targets[k]?.items.find(i => Number(i.n) === n);
            if (item && !item.answer) item.answer = a;
            used.set(n, k + 1);
        }
    }

    // 題型：多數題目的答案是 A～E（或有 (A)(B) 選項）→ 選擇題；答案是短短的字 → 填充題；
    // 其他（答案很長的解釋、作文、沒答案…）→ 老師批改，詳解的字留著給老師參考
    // 題組：答案是「1. B2. D」或小題各自標了答案 → 拆成小題 2(1)、2(2)…，每小題都是選擇題
    for (const sec of sections) {
        sec.items = sec.items.flatMap(i => {
            const subAns = i.subAns || (i.subs.length >= 2 && i.subs.some(Boolean) ? i.subs : null)
                || (String(i.answer).match(/^(?:[（(]\d{1,2}[)）]\s*[A-E]{1,4}\s*){2,}$/) ? [...String(i.answer).matchAll(/[（(]\d{1,2}[)）]\s*([A-E]{1,4})/g)].map(p => p[1]) : null);
            const count = Math.max(subAns?.length || 0, i.subs.length);
            if (count < 2) return [i];
            return Array.from({ length: count }, (_, k) => ({ ...i, n: `${i.n}(${k + 1})`, answer: subAns?.[k] || '', tail: '', options: true, sub: true }));
        });
    }
    const kept = sections.filter(sec => sec.items.length);
    const names = {};
    kept.forEach(sec => { names[sec.name] = (names[sec.name] || 0) + 1; });
    return kept.map(sec => {
        const items = sec.items.map(i => ({ ...i, answer: i.answer || (shortText(i.tail) ? i.tail : '') }));
        const half = items.length / 2;
        const letters = items.filter(i => isLetters(i.answer) || (!i.answer && i.options)).length;
        const subChoice = (i) => i.sub && (isLetters(i.answer) || !i.answer);   // 題組小題一律是選擇題
        const shorts = items.filter(i => i.answer && !isLetters(i.answer) && shortText(i.answer)).length;
        const longs = items.filter(i => i.answer && !shortText(i.answer)).length;
        const openEnded = /注釋|解釋|釋義|翻譯|簡答|問答|申論|作文|寫作|說明/.test(sec.name);
        const type = letters >= half ? 'choice' : openEnded || longs >= half ? 'manual' : shorts >= half ? 'fill' : 'manual';
        const typeOf = (i) => (subChoice(i) ? 'choice' : type);
        const answerOf = (i) => typeOf(i) === 'choice' ? (isLetters(i.answer) ? i.answer : '')
            : type === 'fill' ? (shortText(i.answer) && !isLetters(i.answer) ? i.answer : '')
                : String(i.answer || i.tail || '').slice(0, 40);
        const pageLabel = sec.first === sec.end ? `第${sec.first + 1}頁` : `第${sec.first + 1}–${sec.end + 1}頁`;
        return {
            name: names[sec.name] > 1 ? `${sec.name}（${pageLabel}）` : sec.name,
            unit: sec.unit || '',
            pages: [sec.first + 1, sec.end + 1],
            items: items.slice().sort((a, b) => numKey(a.n) - numKey(b.n)).map(i => ({ n: i.n, type: typeOf(i), answer: answerOf(i), pos: i.pos })),
        };
    });
}

// 兩份 PDF 的結果合併：答案卡的題目以「有答案的那份」（通常是詳解版）為主；位置用詳解版的（上課要跳到詳解）
export function mergeCards(fromKey, fromExam) {
    if (!fromKey?.length) return (fromExam || []).map(s => ({ ...s, items: s.items.map(i => ({ ...i, pos: null })) }));
    return fromKey;
}

// ---- 對答案（上課時老師那邊用，學生拿不到正確答案）----
const norm = (s) => String(s ?? '').normalize('NFKC').replace(/[\s()（）「」。．.]/g, '').toUpperCase();
// 回傳 true／false；老師批改的題目或沒有標準答案的題目回傳 null（等老師按對或錯）
export function checkAnswer(item, given) {
    if (given == null || String(given).trim() === '') return null;
    if (item.type === 'manual' || !String(item.answer || '').trim()) return null;
    if (item.type === 'choice') return norm(given) === norm(item.answer);
    // 填充題：老師可以用「／」或「|」寫好幾個可以接受的答案
    return String(item.answer).split(/[／/|｜]/).map(norm).filter(Boolean).includes(norm(given));
}

export const itemKey = (secIdx, n) => `${secIdx}-${n}`;
