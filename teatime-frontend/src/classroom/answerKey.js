// ======================================================================
// 檔案：teatime-frontend/src/classroom/answerKey.js
// 這是什麼：備課時，從老師的考卷／詳解版 PDF 自動找出「有哪些大題、每題的題號、選擇題答案、題目在第幾頁哪裡」。
// 全部用程式（讀 PDF 裡的文字和位置），不用 AI，所以不花額度、不會亂改老師的詳解。
// 找不準的地方老師在備課畫面點一下就能改；掃描成圖片的 PDF 讀不到文字，就由老師自己填答案卡。
// ======================================================================

const CN_NUM = '一二三四五六七八九十';
const HEADER = new RegExp(`^([${CN_NUM}]{1,3})\\s*[、.．]\\s*(.*)$`);
// 題號：「1.」「12、」「（ C ）3.」「(B)4.」「（ 像觀摹 ）1.」（改錯題括號裡是答案）
const NUMBER = /^\s*(?:[（(]([^)）]{0,16})[)）])?\s*(\d{1,3})\s*[.．、](?!\d)/;
const LETTER = /^\s*([A-EＡ-Ｅa-e])\s*$/;
const ANSWER_AFTER = /答\s*案?\s*[:：]\s*[（(]?\s*([A-EＡ-Ｅ])\b/;

// 粗體字有些 PDF 會把每個字印兩次（「一一、、國國字字」），很多字和下一個字一樣，就把重複的收成一個
export function undouble(text) {
    const t = text.replace(/\s+/g, ' ');
    const chars = [...t];
    if (chars.length < 4) return t;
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

const toHalfLetter = (c) => String.fromCharCode(c.charCodeAt(0) >= 0xFF21 ? c.charCodeAt(0) - 0xFEE0 : c.charCodeAt(0)).toUpperCase();

// pdf.js 的文字片段 → 一段一段的文字（同一行、靠在一起的字併成一段；兩欄排版會分成兩段）
// items：getTextContent().items；pageH：頁面高度（pt）。回傳 [{ x, y, text }]，y 從頁面上緣算（pt）
export function segmentsFromItems(items, pageH) {
    const parts = items.filter(it => it.str && it.str.trim())
        .map(it => ({ x: it.transform[4], y: pageH - it.transform[5], w: it.width || 0, text: it.str }))
        .sort((a, b) => (Math.abs(a.y - b.y) > 3 ? a.y - b.y : a.x - b.x));
    const segs = [];
    for (const p of parts) {
        const last = segs[segs.length - 1];
        // 靠很近的併起來；括號還沒關（「（」＋「像觀摹」＋「）1.」）也併起來
        const open = last && /[（(][^)）]*$/.test(last.text);
        if (last && Math.abs(p.y - last.y) <= 3 && (p.x - last.right < 18 || open || /^\s*[)）]/.test(p.text))) {
            last.text += p.text; last.right = Math.max(last.right, p.x + p.w);
        } else segs.push({ x: p.x, y: p.y, right: p.x + p.w, text: p.text });
    }
    return segs.map(({ x, y, text }) => ({ x, y, text }));
}

// 找出答案卡。pages：[{ w, h, segs }]（w、h 是頁面大小 pt）。
// 回傳 sections：[{ name, items: [{ n, type, answer, pos: { page, x, y } }] }]
//   pos 用「頁寬 = 1」的單位（和上課頁的 PageStage 一樣），上課時可以直接跳到那一題
//   from、to：只看第幾頁到第幾頁（從 1 算，一份 PDF 常常好幾課的卷子印在一起）
export function detectAnswerCard(pages, { from = 1, to = pages.length } = {}) {
    // 閱讀順序：頁 → 橫式頁面分左右兩半（一張印兩頁）→ 由上到下 → 由左到右
    const all = [];
    pages.forEach((pg, page) => {
        if (page + 1 < from || page + 1 > to) return;
        const halves = pg.w > pg.h * 1.15 ? 2 : 1;
        for (const s of pg.segs) {
            const half = halves === 2 && s.x > pg.w / 2 ? 1 : 0;
            all.push({ ...s, page, half, pw: pg.w });
        }
    });
    all.sort((a, b) => a.page - b.page || a.half - b.half || (Math.abs(a.y - b.y) > 3 ? a.y - b.y : a.x - b.x));

    const sections = [];
    let cur = null;
    for (const s of all) {
        const text = undouble(s.text).trim();
        const h = text.match(HEADER);
        if (h && !NUMBER.test(text)) {
            const name = (h[2] || '').replace(/[（(].*$/, '').replace(/\s+/g, '').slice(0, 12) || `第${h[1]}大題`;
            cur = { name, page: s.page, items: [], seen: new Set() };
            sections.push(cur);
            continue;
        }
        const m = text.match(NUMBER);
        if (!m) continue;
        const n = Number(m[2]);
        if (!n || n > 150) continue;
        if (!cur) { cur = { name: '題目', page: s.page, items: [], seen: new Set() }; sections.push(cur); }
        if (cur.seen.has(n)) continue; // 同一大題重複出現的題號（例如詳解裡的「1. (C)…」）
        cur.seen.add(n);
        const inParen = (m[1] || '').trim();
        const letter = inParen.match(LETTER)?.[1] || text.match(ANSWER_AFTER)?.[1] || '';
        // 「1.一「ㄇㄟˊ」銅板：枚」：詳解版在最後一個冒號後面寫答案
        const rest = text.slice(m[0].length);
        const colon = Math.max(rest.lastIndexOf('：'), rest.lastIndexOf(':'));
        const tail = colon > 0 ? rest.slice(colon + 1).replace(/[。．.]$/, '').trim() : '';
        cur.items.push({
            n: String(n), letter: letter ? toHalfLetter(letter) : '', paren: letter ? '' : inParen, tail,
            pos: { page: s.page, x: +(s.x / s.pw).toFixed(4), y: +(s.y / s.pw).toFixed(4) },
        });
    }

    // 一個大題裡多數題目有 A～E 答案 → 選擇題；括號裡有字（改錯題）或冒號後面是短答案 → 填充題；
    // 其他（答案很長的解釋、作文…）→ 老師批改，詳解的字留著給老師參考
    const kept = sections.filter(sec => sec.items.length);
    const names = {};
    kept.forEach(sec => { names[sec.name] = (names[sec.name] || 0) + 1; });
    return kept.map(sec => {
        const half = sec.items.length / 2;
        const letters = sec.items.filter(i => i.letter).length;
        const parens = sec.items.filter(i => i.paren).length;
        const shortTails = sec.items.filter(i => i.tail && [...i.tail].length <= 6).length;
        const tails = sec.items.filter(i => i.tail).length;
        const openEnded = /注釋|解釋|釋義|翻譯|簡答|問答|申論|作文|寫作|說明/.test(sec.name);
        const type = letters >= half ? 'choice' : openEnded ? 'manual' : (parens >= half || shortTails >= half) ? 'fill' : 'manual';
        const answerOf = (i) => type === 'choice' ? i.letter
            : type === 'fill' ? (i.paren || ([...i.tail].length <= 6 ? i.tail : ''))
                : (tails >= half ? i.tail.slice(0, 40) : '');
        return {
            name: names[sec.name] > 1 ? `${sec.name}（第${sec.page + 1}頁）` : sec.name,
            items: sec.items.slice().sort((a, b) => a.n - b.n)
                .map(i => ({ n: i.n, type, answer: answerOf(i), pos: i.pos })),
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
