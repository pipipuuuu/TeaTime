// ======================================================================
// 檔案：teatime-frontend/components/examLayoutCore.js
// 這是什麼：考卷排版的「規則」（不含畫面）：紙張、字型、題號樣式、版型快選、題目分大題，以及匯出 Typst（PDF）的程式碼。
//   畫面上的預覽、列印、Typst、Word 都照這裡的規則排，才會長得一樣。
//   沒有用到 React，可以直接用 node 測（例如產生 Typst 程式碼丟去編譯）。
// ======================================================================

// ── 紙張、字型、樣式選項 ───────────────────────────────────────────────
// mm：直向的寬×高。typst：Typst 的紙張名稱（B4 是學校段考常用的 JIS B4）
export const PAPER_SIZES = [
    { value: 'a4',        label: 'A4（210×297mm）',            mm: [210, 297],     typst: 'a4' },
    { value: 'b4',        label: 'B4（257×364mm・段考常用）',    mm: [257, 364],     typst: 'jis-b4' },
    { value: 'a3',        label: 'A3（297×420mm）',            mm: [297, 420],     typst: 'a3' },
    { value: 'b5',        label: 'B5（176×250mm）',            mm: [176, 250],     typst: 'iso-b5' },
    { value: 'us-letter', label: 'Letter（216×279mm）',        mm: [215.9, 279.4], typst: 'us-letter' },
];
/** 這份設定的紙張實際寬、高（mm），已考慮直向／橫向 */
export function pageSizeMm(s) {
    const p = PAPER_SIZES.find(x => x.value === s.paper) || PAPER_SIZES[0];
    const [w, h] = p.mm;
    return s.orientation === 'landscape' ? [h, w] : [w, h];
}

// css：預覽用；typst：匯出 PDF 用（第一個找不到就用下一個，雲端主機上有 Noto CJK）
export const FONTS = [
    { value: '"KaiTi", serif',                   label: '標楷體',
      css: '"標楷體", "DFKai-SB", "BiauKai", "KaiTi", serif',   typst: '"DFKai-SB", "BiauKai", "AR PL UKai TW", "Noto Serif CJK TC"' },
    { value: '"SimSun", serif',                  label: '新細明體',
      css: '"新細明體", "PMingLiU", "SimSun", serif',          typst: '"PMingLiU", "AR PL UMing TW", "Noto Serif CJK TC"' },
    { value: '"Microsoft JhengHei", sans-serif', label: '微軟正黑體',
      css: '"Microsoft JhengHei", "Noto Sans TC", sans-serif', typst: '"Microsoft JhengHei", "Noto Sans CJK TC"' },
    { value: '"Noto Serif CJK TC", serif',       label: 'Noto Serif TC（明體）',
      css: '"Noto Serif CJK TC", "Noto Serif TC", serif',      typst: '"Noto Serif CJK TC"' },
    { value: '"Noto Sans CJK TC", sans-serif',   label: 'Noto Sans TC（黑體）',
      css: '"Noto Sans CJK TC", "Noto Sans TC", sans-serif',   typst: '"Noto Sans CJK TC"' },
    { value: '"Arial", sans-serif',              label: 'Arial（英文）',
      css: 'Arial, "Microsoft JhengHei", sans-serif',          typst: '"Arial", "Liberation Sans", "Noto Sans CJK TC"' },
];
const fontOf = (v) => FONTS.find(f => f.value === v) || FONTS[0];
export const previewFont = (v) => fontOf(v).css;

export const FONT_SIZES    = ['10pt', '11pt', '12pt', '13pt', '14pt', '16pt'];
export const LINE_SPACINGS = [
    { value: '1.0', label: '1.0（緊湊）' },
    { value: '1.2', label: '1.2（稍緊）' },
    { value: '1.5', label: '1.5（標準）' },
    { value: '2.0', label: '2.0（寬鬆）' },
];
export const NUMBERING_STYLES = [
    { value: '1.',   label: '1. 2. 3.' },
    { value: '（）1.', label: '（　）1.　選擇題前留答案括號' },
    { value: '一、', label: '一、二、三、' },
    { value: '(1)',  label: '(1) (2) (3)' },
];
export const OPTION_STYLES = [
    { value: '(A)', label: '(A)(B)(C)(D)' },
    { value: 'A.',  label: 'A. B. C. D.' },
    { value: 'A)',  label: 'A) B) C) D)' },
    { value: '①',  label: '①②③④' },
];
// 0 = 自動：選項短就一行排四個，中等排兩個，長的一行一個（和出版社段考卷一樣）
export const OPTION_COLUMNS = [
    { value: 0, label: '自動' },
    { value: 1, label: '1 欄' },
    { value: 2, label: '2 欄' },
    { value: 4, label: '4 欄' },
];
export const QUESTION_SPACINGS = [
    { value: 6,  label: '緊湊（6pt）' },
    { value: 10, label: '標準（10pt）' },
    { value: 16, label: '寬鬆（16pt）' },
    { value: 24, label: '很寬（24pt）' },
];
export const OPEN_QUESTION_LINES = [
    { value: 0, label: '不留' },
    { value: 2, label: '2 行' },
    { value: 4, label: '4 行（標準）' },
    { value: 6, label: '6 行（寬鬆）' },
    { value: 8, label: '8 行（計算題）' },
];

export const TYPE_ORDER         = ['single', 'multiple', 'fill', 'calculation', 'short'];
// 考卷的大題順序：題組自己一個大題，排在選擇題後面（照出版社段考卷：一、選擇 二、題組 三、非選）
export const SECTION_ORDER      = ['single', 'multiple', 'group', 'fill', 'calculation', 'short'];
export const TYPE_SECTION_NAMES = {
    single: '單選題', multiple: '多選題', group: '題組',
    fill: '填充題', calculation: '計算題', short: '簡答題',
};
export const CN_SECTION_NUMS = ['一', '二', '三', '四', '五', '六', '七', '八', '九', '十'];
export const TYPE_LABELS = {
    single: '單選題', multiple: '多選題',
    fill: '填充題', calculation: '計算題', short: '簡答題',
};

export const LS_KEY       = 'teatime_export_settings';
export const TEMPLATE_KEY = 'teatime_templates';
export const COLUMN_GAP_MM = 8;   // 雙欄排版兩欄中間的距離

export const DEFAULT_SETTINGS = {
    paper: 'a4', orientation: 'portrait',
    marginTop: 20, marginBottom: 20, marginLeft: 20, marginRight: 20,
    font: '"KaiTi", serif', fontSize: '12pt', lineSpacing: '1.5',
    schoolName: '', examTitle: '測驗題目卷',
    subject: '', grade: '', date: '',
    showClassName: true, showSeatNo: true, showStudentName: true, showTotalScore: false,
    headerLine: true,
    numberingStyle: '1.', questionStartNumber: 1,
    optionStyle: '(A)', optionColumns: 0, optionIndentMm: 8, questionSpacingPt: 10,
    sectionTitle: '',
    autoSections: true,
    openQuestionLines: 4,
    showPoints: false, pointsPerQuestion: 5,
    pointsPerType: { single: 5, multiple: 8, fill: 5, calculation: 15, short: 10 },
    showAnswerKey: false, answerKeyPosition: 'inline', footerNote: '',
    showPageNumber: true, pageNumberAlign: 'center',
    twoColumnLayout: false,
};

// 版型快選：只改版面（紙張、欄數、字級…），學校名稱和試卷標題不動
export const PRESETS = [
    { id: 'quiz', name: '一般小考', desc: 'A4 直式・單欄・選項自動排',
      patch: { paper: 'a4', orientation: 'portrait', twoColumnLayout: false, fontSize: '12pt', lineSpacing: '1.5',
               marginTop: 20, marginBottom: 20, marginLeft: 20, marginRight: 20,
               numberingStyle: '1.', optionStyle: '(A)', optionColumns: 0, questionSpacingPt: 10, openQuestionLines: 4 } },
    { id: 'midterm', name: '段考卷', desc: 'B4 橫式・左右兩欄・（　）答案括號',
      patch: { paper: 'b4', orientation: 'landscape', twoColumnLayout: true, fontSize: '12pt', lineSpacing: '1.5',
               marginTop: 15, marginBottom: 15, marginLeft: 15, marginRight: 15,
               numberingStyle: '（）1.', optionStyle: '(A)', optionColumns: 0, questionSpacingPt: 10, openQuestionLines: 4 } },
    { id: 'compact', name: '省紙雙欄', desc: 'A4 直式・兩欄・字小行距緊',
      patch: { paper: 'a4', orientation: 'portrait', twoColumnLayout: true, fontSize: '11pt', lineSpacing: '1.2',
               marginTop: 15, marginBottom: 15, marginLeft: 15, marginRight: 15,
               numberingStyle: '1.', optionStyle: '(A)', optionColumns: 0, questionSpacingPt: 6, openQuestionLines: 2 } },
    { id: 'large', name: '大字版', desc: '14pt・行距寬・一行一個選項',
      patch: { paper: 'a4', orientation: 'portrait', twoColumnLayout: false, fontSize: '14pt', lineSpacing: '2.0',
               marginTop: 20, marginBottom: 20, marginLeft: 20, marginRight: 20,
               numberingStyle: '1.', optionStyle: '(A)', optionColumns: 1, questionSpacingPt: 16, openQuestionLines: 6 } },
    { id: 'worksheet', name: '作業單', desc: '留大作答區・計算題 8 行',
      patch: { paper: 'a4', orientation: 'portrait', twoColumnLayout: false, fontSize: '12pt', lineSpacing: '1.5',
               marginTop: 20, marginBottom: 20, marginLeft: 20, marginRight: 20,
               numberingStyle: '1.', optionColumns: 0, questionSpacingPt: 16, openQuestionLines: 8 } },
];
/** 目前的設定是不是剛好等於某個版型快選（畫面上標示「使用中」） */
export const presetMatches = (s, p) => Object.entries(p.patch).every(([k, v]) => s[k] === v);

// ── 共用工具函式 ──────────────────────────────────────────────────────────
const isChoice = (t) => t === 'single' || t === 'multiple';
/** 題號：「（）1.」樣式只在選擇題前面留答案括號，其他題型照「1.」 */
export function formatNumber(style, n, qType = 'single') {
    if (style === '一、') {
        const cn = ['一','二','三','四','五','六','七','八','九','十',
            '十一','十二','十三','十四','十五','十六','十七','十八','十九','二十'];
        return (cn[n - 1] || n) + '、';
    }
    if (style === '(1)') return `(${n})`;
    if (style === '（）1.') return isChoice(qType) ? `（${'　'.repeat(2)}）${n}.` : `${n}.`;   // 括號裡兩個全形空格，留給學生寫答案
    return `${n}.`;
}

export function formatOptLabel(style, index) {
    const letter = String.fromCharCode(65 + index);
    if (style === 'A)')  return `${letter})`;
    if (style === '(A)') return `(${letter})`;
    if (style === '①')  return ['①','②','③','④','⑤','⑥','⑦','⑧'][Math.min(index, 7)];
    return `${letter}.`;
}

export function stripOptLabel(text) {
    if (!text) return '';
    return String(text)
        .replace(/^[①②③④⑤⑥⑦⑧]\s*/u, '')
        .replace(/^[(（][A-Za-z][)）]\s*/, '')
        .replace(/^[A-Za-z][.)、]\s*/, '')
        .trim();
}

/** 選項一行排幾個。cols：設定值（0 = 自動）；lineChars：一行大約放得下幾個中文字 */
export function resolveOptionColumns(cols, options, lineChars) {
    const n = options?.length || 0;
    if (!n) return 1;
    if (cols) return Math.min(cols, n);
    // 英數字大約半個中文字寬；再加上「(A) 」和欄距大約 3 個字
    const len = (o) => [...stripOptLabel(o)].reduce((k, ch) => k + (/[\x20-\x7e]/.test(ch) ? 0.55 : 1), 0) + 3;
    const longest = Math.max(...options.map(len));
    if (n >= 4 && longest * 4 <= lineChars) return 4;
    if (longest * 2 <= lineChars) return 2;
    return 1;
}

export function extractContent(exam) {
    const c = exam?.content || {};
    const type = exam?.questionType ?? c.type ?? 'single';
    // 確保陣列欄位一律是陣列（舊版資料或 AI 輸出格式不一致時可能為字串）
    const toArray = (v) => Array.isArray(v) ? v : (v ? [v] : []);
    return {
        type,
        stem:          exam?.stemText        ?? c.stem        ?? c.question ?? c['題幹'] ?? c['題目'] ?? '',
        options:       toArray(exam?.optionsData  ?? c.options  ?? c.choices ?? c['選項']),
        answer:        exam?.answerText      ?? c.answer      ?? c.correct_answer ?? c['答案'] ?? '',
        answers:       toArray(exam?.answersData  ?? c.answers),
        explanation:   exam?.explanationText ?? c.explanation ?? c['解析']  ?? c['解說'] ?? '',
        solutionSteps: String(c.solution_steps ?? ''),
        modelAnswer:   String(c.model_answer   ?? ''),
        scoringPoints: toArray(c.scoring_points),
        figure:        (c.figure && c.figure.image) || '',   // 讀圖出題：從教材裁下來的圖（data URL）
        syllabusCode:  (c.syllabus && c.syllabus.code) || '',   // 這題考哪一條 108 課綱學習內容（例如 Db-Ⅳ-1）
        syllabusText:  (c.syllabus && c.syllabus.text) || '',
        figureW:       (c.figure && c.figure.w) || 0,        // 圖的像素大小（Typst 匯出要用）
        figureH:       (c.figure && c.figure.h) || 0,
        // 題組：同一組小題共用的題材（智能出題的「題組」大題）。沒印出來的話小題會缺條件，學生沒辦法作答
        groupId:       c.group_id      ?? '',
        groupContext:  c.group_context ?? '',
        groupOrder:    Number(c.group_order) || 0,
        // 自然科：考卷照智能出題設定的大題分（實驗／數據題組、非選擇題…），題材裡用「｜」寫的數據排成表格
        subject:       exam?.subject ?? '',
        sectionTitle:  String(c.section_title ?? ''),
        sectionOrder:  Number(c.section_order) || 0,
    };
}

/** 一題的答案文字（教師版、答案表用） */
export function answerOf(q) {
    const list = q.answers?.length ? q.answers : (q.answer ? [q.answer] : []);
    if (q.questionType === 'short') return q.modelAnswer || list.join('；');
    if (q.questionType === 'calculation') return q.answer || '';
    return list.join(q.questionType === 'fill' ? '；' : '、');
}

// 題目附圖（讀圖出題）：段考卷的圖大約 2～4.5 公分高、最寬 6～7 公分，所以限制在 6.5 × 4.5 公分內，等比例縮放
export const FIGURE_MAX_MM = { w: 65, h: 45 };

// ── 題組：題材印在第一個小題前面 ─────────────────────────────────────────
const groupInfo = (x) => ('groupId' in x ? x : extractContent(x));

/** 同一組的小題排在一起（照小題順序），題材才能只印一次、接在小題前面。其他題目順序不變。 */
export function keepGroupsTogether(list) {
    const out = [], used = new Set();
    list.forEach((item, i) => {
        if (used.has(i)) return;
        const gid = groupInfo(item).groupId;
        if (!gid) { used.add(i); out.push(item); return; }
        list.map((x, j) => [x, j])
            .filter(([x, j]) => !used.has(j) && groupInfo(x).groupId === gid)
            .sort((a, b) => groupInfo(a[0]).groupOrder - groupInfo(b[0]).groupOrder)
            .forEach(([x, j]) => { used.add(j); out.push(x); });
    });
    return out;
}

// ── 自然科：大題照出題時的設定、數據排成表格（其他科目照舊）─────────────────
export const isScience = (subject) => /自然|理化|物理|化學|生物|地科|地球科學/.test(subject || '');
const sectionInfo = (x) => ('sectionTitle' in x ? x : extractContent(x));

/** 自然科的考卷：照智能出題設定的大題分（例如「實驗／數據題組」「非選擇題」），不是照題型併成「單選題」「題組」「簡答題」。
 *  選的題目不全是自然科、或有舊題目沒記大題，就回傳 null（照題型分） */
export function scienceSections(list) {
    if (!list.length || !list.every(x => isScience(sectionInfo(x).subject) && sectionInfo(x).sectionTitle.trim())) return null;
    const keys = [];
    for (const x of list) {
        const { sectionOrder, sectionTitle } = sectionInfo(x);
        const k = `${sectionOrder}|${sectionTitle.trim()}`;
        if (!keys.some(o => o.k === k)) keys.push({ k, order: sectionOrder, title: sectionTitle.trim() });
    }
    keys.sort((a, b) => a.order - b.order);
    const together = keepGroupsTogether(list);
    return keys.map(({ k, title }) => ({
        type: `sec:${k}`,
        name: title.replace(/^[一二三四五六七八九十]+[、．.]\s*/, ''),   // 「二、實驗／數據題組」→ 重新編號
        items: together.filter(x => `${sectionInfo(x).sectionOrder}|${sectionInfo(x).sectionTitle.trim()}` === k),
    })).filter(g => g.items.length);
}

/** 自然科題材裡用「｜」分欄的數據（兩行以上連在一起）拆成表格；沒有表格回傳 null。
 *  回傳 [{ text }, { rows: [[...], ...] }, ...]，第一列是欄名 */
export function splitDataTable(text) {
    const lines = String(text || '').split('\n');
    const parts = [];
    let buf = [], rows = [];
    const flushText = () => { if (buf.join('').trim()) parts.push({ text: buf.join('\n').trim() }); buf = []; };
    const flushRows = () => {
        if (rows.length >= 2) { flushText(); parts.push({ rows }); }
        else buf.push(...rows.map(r => r.join('｜')));
        rows = [];
    };
    for (const line of lines) {
        if (/[｜|]/.test(line) && line.split(/[｜|]/).length >= 2) rows.push(line.split(/[｜|]/).map(c => c.trim()));
        else { flushRows(); buf.push(line); }
    }
    flushRows(); flushText();
    return parts.some(p => p.rows) ? parts : null;
}

/** 題目在考卷上屬於哪個大題：題組的小題一律放「題組」大題（不能混在單選題裡，小題離開題材就沒辦法作答），其他照題型 */
export function sectionKey(e) {
    const c = groupInfo(e);
    return c.groupId ? 'group' : (e.questionType ?? c.type ?? 'single');
}

/** items[i] 是一組題組的第一個小題時，回傳要印在它前面的題材，照出版社段考卷的寫法：
 *  「小胖準備了大鼓及蠟燭進行實驗……請回答第 3～4 題：」→ { text }。不是第一個小題就回傳 null。num 是 items[i] 的題號。 */
export function groupIntroAt(items, i, num) {
    const cur = groupInfo(items[i]);
    if (!cur.groupId || !String(cur.groupContext).trim()) return null;
    if (i > 0 && groupInfo(items[i - 1]).groupId === cur.groupId) return null;
    let n = 1;
    while (i + n < items.length && groupInfo(items[i + n]).groupId === cur.groupId) n++;
    const range = n > 1 ? `第 ${num}～${num + n - 1} 題` : `第 ${num} 題`;
    // AI 寫的題材有時自己結尾就是「請回答下列問題」：拿掉，改成寫明題號
    const context = String(cur.groupContext).trim().replace(/[，,。]?\s*請?(?:依據?[^，。]{0,8})?回答下列[^。：:]{0,6}[：:。]?\s*$/, '');
    const end = /[。！？!?」）)]$/.test(context) ? '' : '。';
    const sci = isScience(cur.subject);
    // 自然科題材最後一行是數據表：「請回答…」另起一行，不要黏在表格最後一格
    const text = sci && /[｜|]/.test(context.split('\n').pop()) ? `${context}\n請回答${range}：` : `${context}${end}請回答${range}：`;
    return { text, parts: sci ? splitDataTable(text) : null };
}

/** 不自動分大題時的標題（沒填就不印） */
export function buildSectionTitle(s) {
    return s.sectionTitle?.trim() || '';
}

export function groupByType(exams) {
    const sci = scienceSections(exams);
    if (sci) return sci;
    exams = keepGroupsTogether(exams);
    return SECTION_ORDER
        .map(type => ({ type, items: exams.filter(e => sectionKey(e) === type) }))
        .filter(g => g.items.length > 0);
}

/** 每種題型一題幾分（大題標題、總分計算用） */
export function pointsOf(s, qType) {
    const pts = s.pointsPerType || DEFAULT_SETTINGS.pointsPerType;
    return pts[qType] ?? s.pointsPerQuestion ?? 5;
}

/**
 * 考卷的大題和題目（預覽、列印、Typst 共用，題號和大題標題才會一致）
 * 回傳 [{ type, title, items: [{ ...題目內容, questionType, num, intro }] }]
 */
export function layoutGroups(settings, exams) {
    const questions = keepGroupsTogether(exams).map(e => {
        const c = extractContent(e);
        return { id: e.id, ...c, questionType: e?.questionType ?? c.type ?? 'single' };
    });
    const groups = settings.autoSections
        ? (scienceSections(questions)
           || SECTION_ORDER.map(t => ({ type: t, items: questions.filter(q => sectionKey(q) === t) })).filter(g => g.items.length))
        : [{ type: null, items: questions }];
    let n = settings.questionStartNumber || 1;
    return groups.map((g, gi) => {
        const items = g.items.map(q => ({ ...q, num: n++ }));
        const p = items[0] ? pointsOf(settings, items[0].questionType) : 0;
        const title = g.type
            ? `${CN_SECTION_NUMS[gi] || gi + 1}、${g.name || TYPE_SECTION_NAMES[g.type]}${settings.showPoints && p ? `（每題 ${p} 分）` : ''}`
            : buildSectionTitle(settings);
        return { type: g.type, title, items: items.map((q, i) => ({ ...q, intro: groupIntroAt(items, i, q.num) })) };
    }).filter(g => g.items.length);
}

/** 答案表（教師版「最後附答案」）：短答案排成表格，長的（簡答、計算）一題一行 */
export function answerTable(groups) {
    const all = groups.flatMap(g => g.items);
    const short = [], long = [];
    for (const q of all) {
        const a = answerOf(q);
        const item = { num: q.num, answer: a || '—', explanation: q.explanation, steps: q.questionType === 'calculation' ? q.solutionSteps : '' };
        ([...(a || '')].length <= 8 && !item.steps ? short : long).push(item);
    }
    return { short, long, explained: all.filter(q => q.explanation).map(q => ({ num: q.num, text: q.explanation })) };
}

// 沒選題目時，預覽用的範例題目（只看版面用，不會被匯出）
export const SAMPLE_EXAMS = [
    { id: 'sample-single', questionType: 'single',
      stemText: '下列關於牛頓第一運動定律（慣性定律）的敘述，何者正確？',
      optionsData: ['物體在外力作用下，速度不會改變', '若無外力作用，靜止的物體將保持靜止狀態',
                    '物體受到的合力越大，加速度越小', '兩物體互相施力，作用力必小於反作用力'],
      answerText: 'B', explanationText: '慣性定律指出：若無外力（或合力為零），物體將維持原本的運動狀態不變。' },
    { id: 'sample-single-2', questionType: 'single',
      stemText: '「春眠不覺曉，處處聞啼鳥。」這兩句詩描寫的是哪一個季節？',
      optionsData: ['春天', '夏天', '秋天', '冬天'], answerText: 'A' },
    { id: 'sample-multiple', questionType: 'multiple',
      stemText: '下列哪些行為符合「永續發展」的精神？（多選）',
      optionsData: ['使用可再生能源取代化石燃料', '大量開採森林以促進經濟成長', '推廣垃圾分類與資源回收', '發展綠色建築降低碳排放'],
      answersData: ['A', 'C', 'D'] },
    { id: 'sample-fill', questionType: 'fill',
      stemText: '孟子曰：「___則得之，___則失之。」說明人的善心要主動追求才能保有。',
      answersData: ['求', '舍'], explanationText: '出自《孟子・告子上》。' },
    { id: 'sample-calculation', questionType: 'calculation',
      stemText: '一列火車以時速 90 公里行駛，請問它每秒行駛幾公尺？（1 小時 ＝ 3600 秒）',
      answerText: '25 公尺', content: { solution_steps: '90 公里 ＝ 90000 公尺\n90000 ÷ 3600 ＝ 25（公尺／秒）' } },
    { id: 'sample-short', questionType: 'short',
      stemText: '請說明「溫室效應」的成因，並舉出兩種主要溫室氣體及其來源。',
      content: { model_answer: '大氣中的溫室氣體吸收地表放出的熱，使地表溫度上升。例如二氧化碳（燃燒化石燃料）、甲烷（畜牧業、垃圾掩埋）。' } },
];

// ======================================================================
// Typst（PDF）匯出
//   每一題包成不能拆開的一塊（breakable: false）：換頁時整題移到下一頁，不會題目在這頁、選項在下一頁。
//   大題標題、題組題材設成 sticky：一定和下一題放在同一頁，不會孤零零留在頁尾。
// ======================================================================

// Typst 的特殊符號要跳脫，不然會被當成排版指令（填充題的 ___、網址的 // 都會出事）
export const tx = (v) => String(v ?? '').replace(/[\\#$*_<>@`[\]~/]/g, ch => '\\' + ch);
const BLANK = '#box(width: 3.5em, stroke: (bottom: 0.5pt), outset: (bottom: 1.5pt))[]';
/** 多行文字 → Typst：換行保留、___ 變成填空線；行首的「1.」「-」「=」不要被當成清單或標題 */
export function tyText(v) {
    return String(v ?? '').split(/\r?\n/).map(line => {
        let out = line.split(/_{3,}/).map(tx).join(BLANK);
        if (/^\s*(?:[-+=]|\d+[.)])/.test(line)) out = '#""' + out;
        return out;
    }).join(' \\\n');
}
const tyStr = (v) => String(v).replace(/\\/g, '\\\\').replace(/"/g, '\\"');

// 讀圖出題的附圖：圖片包在 SVG 裡直接寫進程式碼，複製到 typst.app 也看得到圖（需要 Typst 0.13 以上）
function typstFigure(src, w, h) {
    if (!src || !src.startsWith('data:image/')) return '';
    const W = w || 400, H = h || 300;   // 舊題目沒記大小：用 4:3 的框，圖會等比例縮在裡面
    const svg = `<svg xmlns='http://www.w3.org/2000/svg' xmlns:xlink='http://www.w3.org/1999/xlink' width='${W}' height='${H}' viewBox='0 0 ${W} ${H}'>`
        + `<image width='${W}' height='${H}' preserveAspectRatio='xMidYMid meet' xlink:href='${src}'/></svg>`;
    const size = (w && h && W / H > FIGURE_MAX_MM.w / FIGURE_MAX_MM.h) ? `width: ${FIGURE_MAX_MM.w / 10}cm` : `height: ${FIGURE_MAX_MM.h / 10}cm`;
    return `pad(left: 1.5em, image(bytes("${tyStr(svg)}"), format: "svg", ${size}))`;
}

function tyAnswer(q) {
    const ans = answerOf(q);
    const parts = [`text(weight: "bold")[${ans ? `${q.questionType === 'short' ? '參考答案' : '答案'}：${tyText(ans)}` : '答案：（尚無答案）'}]`];
    if (q.questionType === 'calculation' && q.solutionSteps) parts.push(`text(size: 0.9em)[${tyText(q.solutionSteps)}]`);
    if (q.questionType === 'short' && q.scoringPoints?.length) parts.push(`text(size: 0.9em)[評分要點：${tyText(q.scoringPoints.join('；'))}]`);
    if (q.explanation) parts.push(`text(size: 0.9em, fill: luma(70))[解析：${tyText(q.explanation)}]`);
    return `block(stroke: (left: 1.5pt + rgb("#9CB39E")), inset: (left: 6pt, y: 2pt), text(fill: rgb("#2d6a4f"), stack(spacing: 0.35em, ${parts.join(', ')})))`;
}

export function generateTypstCode(s, exams) {
    const paper = PAPER_SIZES.find(p => p.value === s.paper) || PAPER_SIZES[0];
    const [pageW] = pageSizeMm(s);
    const cols = s.twoColumnLayout ? 2 : 1;
    const fontPt = parseFloat(s.fontSize) || 12;
    const ls = parseFloat(s.lineSpacing) || 1.5;
    const teacher = !!s.showAnswerKey;
    const answersAtEnd = teacher && s.answerKeyPosition === 'end';
    const colW = (pageW - s.marginLeft - s.marginRight - (cols - 1) * COLUMN_GAP_MM) / cols;
    const indent = s.optionIndentMm ?? 8;
    const lineChars = (colW - indent) / (fontPt * 0.3528);

    // ── 頁首 ──
    const meta = [s.subject && `科目：${s.subject}`, s.grade && `年級：${s.grade}`, s.date && `日期：${s.date}`].filter(Boolean).join('　　　');
    const fields = [s.showClassName && '班級：＿＿＿＿', s.showSeatNo && '座號：＿＿', s.showStudentName && '姓名：＿＿＿＿＿＿',
        s.showTotalScore && '總分：＿＿＿＿'].filter(Boolean).join('　　');
    const head = [
        s.schoolName && `align(center, text(size: 14pt)[${tx(s.schoolName)}])`,
        `align(center, text(size: 16pt, weight: "bold")[${tx(s.examTitle || '測驗題目卷')}${teacher ? '#text(size: 11pt, fill: rgb("#5E8A62"))[（教師版）]' : ''}])`,
        meta && `align(center, text(size: 10pt)[${tx(meta)}])`,
        s.headerLine && 'line(length: 100%, stroke: 0.5pt)',
        fields && !teacher && `text(size: 10pt)[${tx(fields)}]`,
        'line(length: 100%, stroke: 0.5pt)',
    ].filter(Boolean);
    const headBlock = `block(width: 100%, below: 0.8em, stack(spacing: 0.45em, ${head.join(',\n    ')}))`;

    // ── 題目 ──
    const groups = layoutGroups(s, exams);
    const out = [];
    groups.forEach((g, gi) => {
        if (g.title) out.push(`#block(above: ${gi > 0 ? 14 : 2}pt, below: 6pt, sticky: true)[#text(weight: "bold")[${tx(g.title)}]]`);
        g.items.forEach((q, i) => {
            const sp = (gi > 0 || i > 0) ? (s.questionSpacingPt ?? 10) : 4;
            if (q.intro?.parts) {   // 自然科：題材裡的數據排成表格
                q.intro.parts.forEach((p, k) => out.push(p.rows
                    ? `#block(above: ${k ? 4 : sp}pt, below: 0.45em, sticky: true, align(center, table(columns: ${Math.max(...p.rows.map(r => r.length))}, inset: 4pt, stroke: 0.5pt, align: center + horizon, ${p.rows.flatMap((r, ri) => r.map(c => ri ? `[${tyText(c)}]` : `[#text(weight: "bold")[${tyText(c)}]]`)).join(', ')})))`
                    : `#block(above: ${k ? 4 : sp}pt, below: 0.45em, sticky: true)[${tyText(p.text)}]`));
            } else if (q.intro) out.push(`#block(above: ${sp}pt, below: 0.45em, sticky: true)[${tyText(q.intro.text)}]`);
            const label = (!s.autoSections && q.questionType !== 'single') ? tx(`【${TYPE_LABELS[q.questionType] || q.questionType}】`) : '';
            const parts = [`grid(columns: (auto, 1fr), column-gutter: 0.3em, [${tx(formatNumber(s.numberingStyle, q.num, q.questionType))}], [${label}${q.stem ? tyText(q.stem) : '（無題幹）'}])`];
            const fig = typstFigure(q.figure, q.figureW, q.figureH);
            if (fig) parts.push(fig);
            if (isChoice(q.questionType) && q.options.length) {
                const n = resolveOptionColumns(s.optionColumns, q.options, lineChars);
                const cells = q.options.map((o, j) => `[${tx(formatOptLabel(s.optionStyle, j))} ${tyText(stripOptLabel(o))}]`);
                parts.push(`pad(left: ${indent}mm, grid(columns: (${Array(n).fill('1fr').join(', ')}${n === 1 ? ',' : ''}), row-gutter: 0.45em, column-gutter: 1em, ${cells.join(', ')}))`);
            }
            if ((q.questionType === 'calculation' || q.questionType === 'short') && !teacher && s.openQuestionLines > 0) {
                parts.push(`block(width: 100%, height: ${(s.openQuestionLines * 1.6).toFixed(1)}em, stroke: 0.5pt + luma(190), radius: 2pt, inset: 5pt, text(size: 0.85em, fill: luma(170))[${q.questionType === 'calculation' ? '解題過程與答案' : '請作答於此'}])`);
            }
            if (teacher && !answersAtEnd) parts.push(tyAnswer(q));
            // 很長的題目（比一頁還長）只好讓它跨頁，其他一律整題不拆開
            const breakable = [...String(q.stem)].length > 700;
            out.push(`#block(breakable: ${breakable}, above: ${sp}pt, below: 0pt, width: 100%, stack(spacing: 0.45em,\n  ${parts.join(',\n  ')}))`);
        });
    });
    if (!groups.length) out.push('請從左邊「選題目」勾選要排進考卷的題目。');

    if (answersAtEnd && groups.length) {
        const { short, long, explained } = answerTable(groups);
        out.push('#pagebreak(weak: true)', '#block(below: 8pt, sticky: true)[#text(size: 13pt, weight: "bold")[參考答案]]');
        if (short.length) out.push(`#grid(columns: (${Array(cols === 2 ? 4 : 5).fill('1fr').join(', ')}), row-gutter: 0.6em, column-gutter: 0.8em, ${short.map(a => `[${a.num}. ${tyText(a.answer)}]`).join(', ')})`);
        long.forEach(a => out.push(`#block(above: 8pt, breakable: true)[${a.num}. ${tyText(a.answer)}${a.steps ? ` \\\n#text(size: 0.9em)[${tyText(a.steps)}]` : ''}]`));
        if (explained.length) {
            out.push('#block(above: 14pt, below: 6pt, sticky: true)[#text(weight: "bold")[解析]]');
            explained.forEach(e => out.push(`#block(above: 6pt)[#text(size: 0.92em)[${e.num}. ${tyText(e.text)}]]`));
        }
    }

    // ── 頁尾：備註、頁碼 ──
    const pn = s.showPageNumber ? '第 #counter(page).display() 頁／共 #counter(page).final().first() 頁' : '';
    const align = s.pageNumberAlign || 'center';
    const cell = (where) => {
        const txt = [where === 'left' && s.footerNote ? tx(s.footerNote) : '', where === align ? pn : ''].filter(Boolean).join('　');
        return `align(${where}, [${txt}])`;
    };
    const footer = (s.showPageNumber || s.footerNote)
        ? `footer: context text(size: 9pt, fill: luma(120), grid(columns: (1fr, 1fr, 1fr), ${cell('left')}, ${cell('center')}, ${cell('right')})),`
        : '';
    const header = `header: context { if counter(page).get().first() > 1 { text(size: 8pt, fill: luma(150))[${tx(s.examTitle || '測驗題目卷')}（續）] } },`;

    return `// TeaTime 自動產生的考卷排版（Typst ${'>'}= 0.13）。可以複製到 typst.app 自己再改。
#set page(
  paper: "${paper.typst}", flipped: ${s.orientation === 'landscape'},
  margin: (top: ${s.marginTop}mm, bottom: ${s.marginBottom}mm, left: ${s.marginLeft}mm, right: ${s.marginRight}mm),
  columns: ${cols},
  ${header}
  ${footer}
)
#set columns(gutter: ${COLUMN_GAP_MM}mm)
#set text(font: (${fontOf(s.font).typst}), size: ${fontPt}pt, lang: "zh", region: "tw")
#set par(leading: ${Math.max(0.3, ls - 0.55).toFixed(2)}em, justify: false)

// ── 頁首 ──
${cols > 1 ? `#place(top, scope: "parent", float: true, clearance: 0.6em, ${headBlock})` : `#${headBlock}`}

// ── 題目 ──
${out.join('\n')}
`;
}
