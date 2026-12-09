// ======================================================================
// 檔案：teatime-frontend/components/examLayoutShared.jsx
// 這是什麼：考卷排版共用的設定和元件（紙張大小、字型、題號樣式、預覽），EditorView 和 TemplateEditorView 都用。
// ======================================================================
/**
 * Shared constants, utilities, and UI/preview components for the exam layout system.
 * Used by both EditorView and TemplateEditorView.
 */
import React, { useState, useRef, useLayoutEffect } from 'react';
import { ChevronDown, ChevronUp } from 'lucide-react';

// ── 常數 ─────────────────────────────────────────────────────────────────
export const PAPER_SIZES = [
    { value: 'a4',        label: 'A4（210×297mm）' },
    { value: 'a3',        label: 'A3（297×420mm）' },
    { value: 'b5',        label: 'B5（176×250mm）' },
    { value: 'us-letter', label: 'Letter（216×279mm）' },
];
export const FONTS = [
    { value: '"KaiTi", serif',                   label: '標楷體' },
    { value: '"SimSun", serif',                  label: '新細明體' },
    { value: '"Microsoft JhengHei", sans-serif', label: '微軟正黑體' },
    { value: '"Noto Serif CJK TC", serif',       label: 'Noto Serif TC（明體）' },
    { value: '"Noto Sans CJK TC", sans-serif',   label: 'Noto Sans TC（黑體）' },
    { value: '"Arial", sans-serif',              label: 'Arial（英文）' },
];
export const FONT_SIZES    = ['10pt','11pt','12pt','13pt','14pt','16pt'];
export const LINE_SPACINGS = [
    { value: '1.0', label: '1.0（緊湊）' },
    { value: '1.2', label: '1.2（稍緊）' },
    { value: '1.5', label: '1.5（標準）' },
    { value: '2.0', label: '2.0（雙行距）' },
];
export const NUMBERING_STYLES = [
    { value: '1.',   label: '阿拉伯數字　1. 2. 3.' },
    { value: '一、', label: '中文數字　一、二、三、' },
    { value: '(1)',  label: '括號數字　(1)(2)(3)' },
];
export const OPTION_STYLES = [
    { value: 'A.',  label: 'A. B. C. D.' },
    { value: 'A)',  label: 'A) B) C) D)' },
    { value: '(A)', label: '(A)(B)(C)(D)' },
    { value: '①',  label: '①②③④' },
];
export const OPTION_COLUMNS = [
    { value: 1, label: '1 欄（每行一個）' },
    { value: 2, label: '2 欄（每行兩個）' },
    { value: 4, label: '4 欄（每行四個）' },
];
export const QUESTION_SPACINGS = [
    { value: 6,  label: '緊湊（6pt）' },
    { value: 10, label: '標準（10pt）' },
    { value: 16, label: '寬鬆（16pt）' },
    { value: 24, label: '很寬（24pt）' },
];
export const OPEN_QUESTION_LINES = [
    { value: 0, label: '無（緊湊）' },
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
export const CN_SECTION_NUMS = ['一', '二', '三', '四', '五', '六'];
export const TYPE_LABELS = {
    single: '單選題', multiple: '多選題',
    fill: '填充題', calculation: '計算題', short: '簡答題',
};

export const LS_KEY       = 'teatime_export_settings';
export const TEMPLATE_KEY = 'teatime_templates';

export const DEFAULT_SETTINGS = {
    paper: 'a4', orientation: 'portrait',
    marginTop: 25, marginBottom: 25, marginLeft: 30, marginRight: 25,
    font: '"KaiTi", serif', fontSize: '12pt', lineSpacing: '1.5',
    schoolName: '', examTitle: '測驗題目卷',
    subject: '', grade: '', date: '',
    showClassName: true, showSeatNo: true, showStudentName: true, showTotalScore: false,
    headerLine: true,
    numberingStyle: '1.', questionStartNumber: 1,
    optionStyle: 'A.', optionColumns: 1, optionIndentMm: 10, questionSpacingPt: 10,
    sectionTitle: '',
    autoSections: true,
    openQuestionLines: 4,
    showPoints: false, pointsPerQuestion: 5,
    pointsPerType: { single: 5, multiple: 8, fill: 5, calculation: 15, short: 10 },
    showAnswerKey: false, footerNote: '',
    showPageNumber: false, pageNumberAlign: 'center',
    twoColumnLayout: false,
};

// ── 共用工具函式 ──────────────────────────────────────────────────────────
export function formatNumber(style, n) {
    if (style === '一、') {
        const cn = ['一','二','三','四','五','六','七','八','九','十',
            '十一','十二','十三','十四','十五','十六','十七','十八','十九','二十'];
        return (cn[n - 1] || n) + '、';
    }
    if (style === '(1)') return `(${n})`;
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
    return text
        .replace(/^[①②③④⑤⑥⑦⑧]\s*/u, '')
        .replace(/^\([A-Za-z]\)\s*/, '')
        .replace(/^[A-Za-z][.)、]\s*/, '')
        .trim();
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
    };
}

// 題目附圖（讀圖出題）：放在題幹下面、選項上面（和段考卷一樣）。
// 段考卷的圖大約 2～4.5 公分高、最寬 6～7 公分，所以限制在 6.5 × 4.5 公分內，等比例縮放
export const FIGURE_MAX_MM = { w: 65, h: 45 };
export function QuestionFigure({ src, baseFontPx = 14, mmPx = (mm) => mm * 3.7795 }) {
    if (!src) return null;
    return (
        <div style={{ margin: `${baseFontPx * 0.3}px 0 ${baseFontPx * 0.3}px`, paddingLeft: baseFontPx * 1.5 }}>
            <img src={src} alt="題目附圖"
                 style={{ maxWidth: mmPx(FIGURE_MAX_MM.w), maxHeight: mmPx(FIGURE_MAX_MM.h),
                          width: 'auto', height: 'auto', display: 'block' }} />
        </div>
    );
}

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
    return { text: `${context}${end}請回答${range}：` };
}

/** 題組題材（預覽、列印共用）：一段文字接在小題前面，和出版社段考卷一樣 */
export function GroupIntro({ intro, baseFontPx, ptPx }) {
    if (!intro) return null;
    return (
        <p style={{ margin: `0 0 ${ptPx(3)}px`, fontSize: baseFontPx, whiteSpace: 'pre-wrap',
            breakInside: 'avoid', pageBreakInside: 'avoid' }}>
            {intro.text}
        </p>
    );
}

export function previewFont(font) {
    if (!font) return '"標楷體", serif';
    if (font.includes('KaiTi') || font.includes('楷'))   return '"標楷體", serif';
    if (font.includes('SimSun') || font.includes('明'))  return '"新細明體", "SimSun", serif';
    if (font.includes('Microsoft JhengHei') || font.includes('正黑'))
        return '"Microsoft JhengHei", "Noto Sans TC", sans-serif';
    if (font.includes('Noto Serif')) return '"Noto Serif CJK TC", serif';
    if (font.includes('Noto Sans'))  return '"Noto Sans CJK TC", sans-serif';
    if (font.includes('Arial'))      return 'Arial, sans-serif';
    return '"標楷體", serif';
}

export function buildSectionTitle(s) {
    if (s.sectionTitle?.trim()) return s.sectionTitle.trim();
    let base = '第一部分：單選題';
    if (s.showPoints && s.pointsPerQuestion > 0) base += `（每題 ${s.pointsPerQuestion} 分）`;
    return base;
}

export function groupByType(exams) {
    exams = keepGroupsTogether(exams);
    return SECTION_ORDER
        .map(type => ({ type, items: exams.filter(e => sectionKey(e) === type) }))
        .filter(g => g.items.length > 0);
}

// ── 設定面板 UI 元件 ──────────────────────────────────────────────────────
export function Section({ title, icon: Icon, children, defaultOpen = true }) {
    const [open, setOpen] = useState(defaultOpen);
    return (
        <div className="border border-[#E8E6E1] rounded-xl overflow-hidden">
            <button
                onClick={() => setOpen(!open)}
                className="w-full flex items-center justify-between px-4 py-3 bg-[#F4F4F1] hover:bg-[#ECEAE6] transition-colors focus:outline-none focus-visible:ring-1 focus-visible:ring-[#8299A8]/40"
            >
                <div className="flex items-center gap-2 text-sm font-sans font-medium text-[#5D5963]">
                    <Icon className="w-4 h-4 text-[#8299A8]" />
                    {title}
                </div>
                {open
                    ? <ChevronUp className="w-4 h-4 text-[#B3B0A6]" />
                    : <ChevronDown className="w-4 h-4 text-[#B3B0A6]" />
                }
            </button>
            {open && <div className="p-4 space-y-3 bg-white">{children}</div>}
        </div>
    );
}

export function FieldLabel({ children }) {
    return <label className="text-xs text-[#8299A8] font-sans block mb-1">{children}</label>;
}

export function Select({ value, onChange, children, className = '' }) {
    return (
        <select
            className={`w-full border border-[#B3B0A6] rounded px-2 py-1.5 text-xs font-sans focus:outline-none focus:border-[#8299A8] bg-white ${className}`}
            value={value}
            onChange={e => onChange(e.target.value)}
        >
            {children}
        </select>
    );
}

export function InputRow({ label, children }) {
    return (
        <div className="flex items-center gap-2">
            <label className="text-xs text-[#8299A8] font-sans w-14 flex-shrink-0">{label}</label>
            {children}
        </div>
    );
}

export function NumberInput({ value, onChange, min = 0, max = 100, unit = 'mm' }) {
    return (
        <div className="flex items-center gap-1">
            <input
                type="number" min={min} max={max}
                className="w-16 border border-[#B3B0A6] rounded px-2 py-1 text-xs font-sans focus:outline-none focus:border-[#8299A8] bg-white"
                value={value}
                onChange={e => onChange(Number(e.target.value))}
            />
            <span className="text-xs text-[#B3B0A6] font-sans">{unit}</span>
        </div>
    );
}

export function CheckRow({ checked, onChange, label, accent = 'accent-[#8299A8]', labelClass = '' }) {
    return (
        <label className={`flex items-center gap-2 text-xs font-sans cursor-pointer ${labelClass || 'text-[#5D5963]'}`}>
            <input type="checkbox" checked={checked} onChange={e => onChange(e.target.checked)} className={accent} />
            {label}
        </label>
    );
}

// ── 預覽子元件 ────────────────────────────────────────────────────────────
// 教師版（勾了「附解答」）：題目下方顯示答案、解析；沒有答案的題目（例如範例的計算題）就顯示「（尚無答案）」
export function PreviewAnswer({ q, baseFontPx, ptPx }) {
    const list = (q.answers?.length ? q.answers : (q.answer ? [q.answer] : []));
    const answer = q.questionType === 'short' ? q.modelAnswer
        : q.questionType === 'calculation' ? (q.answer || '')
        : list.join(q.questionType === 'fill' ? '；' : '、');
    const extra = q.questionType === 'calculation' ? q.solutionSteps : '';
    return (
        <div style={{ marginTop: ptPx(4), paddingLeft: ptPx(10), borderLeft: `${ptPx(2)}px solid #9CB39E`, color: '#2d6a4f' }}>
            <p style={{ margin: `0 0 ${ptPx(2)}px`, fontSize: baseFontPx, fontWeight: 'bold' }}>
                {answer ? `${q.questionType === 'short' ? '參考答案' : '答案'}：${answer}` : '答案：（尚無答案）'}
            </p>
            {extra && <p style={{ margin: `0 0 ${ptPx(2)}px`, fontSize: baseFontPx * 0.9, whiteSpace: 'pre-wrap' }}>{extra}</p>}
            {q.explanation && <p style={{ margin: 0, fontSize: baseFontPx * 0.9, color: '#555' }}>解析：{q.explanation}</p>}
            {q.syllabusCode && <p style={{ margin: `${ptPx(2)}px 0 0`, fontSize: baseFontPx * 0.8, color: '#8A8790' }}>
                課綱：{q.syllabusCode} {q.syllabusText}</p>}
        </div>
    );
}
export function PreviewOptions({ options, settings, baseFontPx, mmPx }) {
    if (!options || options.length === 0) return null;
    const indent = mmPx(settings.optionIndentMm || 10);
    const cols   = settings.optionColumns || 1;

    if (cols === 1) {
        return options.map((opt, i) => (
            <p key={i} style={{ margin: 0, paddingLeft: indent, fontSize: baseFontPx }}>
                {formatOptLabel(settings.optionStyle, i)}&nbsp;{stripOptLabel(opt)}
            </p>
        ));
    }

    const rows = [];
    for (let r = 0; r < options.length; r += cols) {
        const cells = [];
        for (let c = 0; c < cols && r + c < options.length; c++) {
            const idx = r + c;
            cells.push(
                <div key={c} style={{ flex: 1, minWidth: 0, overflow: 'hidden' }}>
                    {formatOptLabel(settings.optionStyle, idx)}&nbsp;{stripOptLabel(options[idx])}
                </div>
            );
        }
        rows.push(
            <div key={r} style={{ display: 'flex', paddingLeft: indent, fontSize: baseFontPx, gap: 4 }}>
                {cells}
            </div>
        );
    }
    return rows;
}

export function FillPreview({ stem, baseFontPx }) {
    const parts = stem.split('___');
    return (
        <p style={{ margin: 0, fontSize: baseFontPx }}>
            {parts.map((part, i) => (
                <React.Fragment key={i}>
                    {part}
                    {i < parts.length - 1 && (
                        <span style={{
                            display: 'inline-block', width: '4em',
                            borderBottom: '1px solid #555',
                            verticalAlign: 'bottom', margin: '0 2px',
                        }} />
                    )}
                </React.Fragment>
            ))}
        </p>
    );
}

export function AnswerBox({ label = '作答區', lines = 4, baseFontPx, ptPx }) {
    return (
        <div style={{
            marginTop: ptPx(4),
            border: '1px solid #ccc', borderRadius: 4,
            padding: `${ptPx(4)}px ${ptPx(6)}px`,
            minHeight: baseFontPx * lines * 1.6,
            color: '#bbb', fontSize: baseFontPx * 0.9,
        }}>
            {label}
        </div>
    );
}

// ── 主預覽元件（Word 式：頁首 / 題目區 / 頁尾 三區，每頁一致）─────────
export function ExamPreview({ settings, selectedExams }) {
    const SCALE  = 0.68;
    const PAGE_W = 794;
    const PAGE_H = 1123;
    const pageH  = PAGE_H * SCALE;
    const pageW  = PAGE_W * SCALE;

    const mmPx = (mm) => mm * 3.7795 * SCALE;
    const ptPx = (pt) => pt * 1.3333 * SCALE;

    const baseFontPt = parseFloat(settings.fontSize) || 12;
    const baseFontPx = ptPx(baseFontPt);
    const fontFamily = previewFont(settings.font);
    const lineH      = parseFloat(settings.lineSpacing) || 1.5;
    const secTitle   = buildSectionTitle(settings);

    // 頁尾高度 = 下邊距（讓頁尾剛好坐落在邊距內）
    const FOOTER_H = mmPx(settings.marginBottom);

    // 量測 refs：分別量測頁首高度、題目總高度
    const headerMeasureRef  = useRef(null);
    const contentMeasureRef = useRef(null);
    const [headerH,   setHeaderH]   = useState(150);
    // 每一頁從題目區的哪個高度開始。換頁時整題（含附圖）移到下一頁，不會一題被切成兩半（和 Word、列印一樣）
    const [pageStarts, setPageStarts] = useState([0]);
    const pageCount = pageStarts.length;

    useLayoutEffect(() => {
        const hEl = headerMeasureRef.current;
        const cEl = contentMeasureRef.current;
        if (!hEl || !cEl) return;
        const hh = hEl.scrollHeight;
        const ch = cEl.scrollHeight;
        const areaH = Math.max(1, pageH - hh - FOOTER_H);
        const base = cEl.getBoundingClientRect().top;
        const starts = [0];
        let cur = 0;
        cEl.querySelectorAll('[data-qblock]').forEach(el => {
            const r = el.getBoundingClientRect();
            const top = r.top - base, bottom = r.bottom - base;
            while (bottom - cur > areaH) {
                // 放不下：這題比一頁短就整題換到下一頁（大題標題跟著走），比一頁還長才只好切開
                let next = cur + areaH;
                if (bottom - top <= areaH && top > cur) {
                    const head = el.dataset.first ? el.parentElement.querySelector('[data-qhead]') : null;
                    const headTop = head ? head.getBoundingClientRect().top - base : top;
                    next = headTop > cur ? headTop : top;
                }
                starts.push(next);
                cur = next;
            }
        });
        while (ch - cur > areaH) { cur += areaH; starts.push(cur); }
        if (hh !== headerH) setHeaderH(hh);
        if (starts.join() !== pageStarts.join()) setPageStarts(starts);
    });

    // 每頁可用題目高度（一致，用於 translateY 計算）
    const contentAreaH = Math.max(1, pageH - headerH - FOOTER_H);

    // ── 資料準備 ──────────────────────────────────────────────────────
    const studentFields = [
        settings.showClassName   && '班級：＿＿＿＿',
        settings.showSeatNo      && '座號：＿＿',
        settings.showStudentName && '姓名：＿＿＿＿＿＿',
        settings.showTotalScore  && '總分：＿＿＿＿',
    ].filter(Boolean);

    const metaItems = [
        settings.subject && `科目：${settings.subject}`,
        settings.grade   && `年級：${settings.grade}`,
        settings.date    && `日期：${settings.date}`,
    ].filter(Boolean);

    const questions = keepGroupsTogether(selectedExams).map(exam => ({
        id: exam.id,
        ...extractContent(exam),
        questionType: exam?.questionType ?? extractContent(exam).type ?? 'single',
    }));

    const groups = settings.autoSections
        ? SECTION_ORDER
            .map(t => ({ type: t, items: questions.filter(q => sectionKey(q) === t) }))
            .filter(g => g.items.length > 0)
        : [{ type: null, items: questions }];

    let _qNum = settings.questionStartNumber || 1;
    const groupsWithNums = groups.map(group => ({
        ...group,
        items: group.items.map(q => ({ ...q, _qNum: _qNum++ })),
    }));

    // ── 共用樣式 ──────────────────────────────────────────────────────
    const hPad = {
        paddingLeft:  mmPx(settings.marginLeft),
        paddingRight: mmPx(settings.marginRight),
    };
    const hrStyle = { margin: `${ptPx(2)}px 0`, border: 'none', borderTop: `${SCALE}px solid #888` };

    // ── 頁首 JSX（僅第 1 頁有實際內容，後續頁保留等高空白）─────────────
    const headerJSX = (
        <div style={{
            paddingTop: mmPx(settings.marginTop),
            paddingBottom: ptPx(6),
            ...hPad,
            fontFamily, fontSize: baseFontPx, lineHeight: lineH,
            boxSizing: 'border-box', width: pageW,
        }}>
            {settings.schoolName && (
                <p style={{ textAlign: 'center', fontSize: ptPx(14), margin: 0, lineHeight: 1.4 }}>
                    {settings.schoolName}
                </p>
            )}
            <p style={{ textAlign: 'center', fontWeight: 'bold', fontSize: ptPx(16), margin: `${ptPx(1)}px 0` }}>
                {settings.examTitle || '測驗題目卷'}
                {settings.showAnswerKey && (
                    <span style={{ fontSize: ptPx(11), color: '#9CB39E', marginLeft: ptPx(8) }}>（教師版）</span>
                )}
            </p>
            {metaItems.length > 0 && (
                <p style={{ textAlign: 'center', fontSize: ptPx(10), margin: `${ptPx(1)}px 0` }}>
                    {metaItems.join('　　　　')}
                </p>
            )}
            {settings.headerLine && <hr style={hrStyle} />}
            {studentFields.length > 0 && !settings.showAnswerKey && (
                <p style={{ fontSize: ptPx(10), margin: `${ptPx(2)}px 0` }}>
                    {studentFields.join('　　')}
                </p>
            )}
            <hr style={hrStyle} />
        </div>
    );

    // ── 題目 JSX（流動跨頁，橫向留邊距即可）──────────────────────────
    const buildQuestionsJSX = () => (
        <div style={{
            ...hPad, paddingTop: ptPx(6),
            fontFamily, fontSize: baseFontPx, lineHeight: lineH,
            boxSizing: 'border-box', width: pageW,
        }}>
            {questions.length === 0 ? (
                <>
                    <p style={{ fontWeight: 'bold', fontSize: baseFontPx, margin: `0 0 ${ptPx(3)}px` }}>
                        {secTitle}
                    </p>
                    <p style={{ color: '#bbb', fontSize: baseFontPx }}>（請從左側選擇題目）</p>
                </>
            ) : groupsWithNums.map((group, gIdx) => (
                <div key={gIdx}>
                    {settings.autoSections && group.type ? (
                        <p data-qhead="1" style={{ fontWeight: 'bold', fontSize: baseFontPx,
                            margin: `${gIdx > 0 ? ptPx(10) : 0}px 0 ${ptPx(4)}px` }}>
                            {CN_SECTION_NUMS[gIdx] || (gIdx + 1)}、{TYPE_SECTION_NAMES[group.type]}
                            {settings.showPoints && group.items[0]?.points
                                ? `（每題 ${group.items[0].points} 分）` : ''}
                        </p>
                    ) : (
                        <p data-qhead="1" style={{ fontWeight: 'bold', fontSize: baseFontPx, margin: `0 0 ${ptPx(3)}px` }}>
                            {secTitle}
                        </p>
                    )}
                    {group.items.map((q, i) => {
                        const spacing = (gIdx > 0 || i > 0) ? ptPx(settings.questionSpacingPt || 10) : 0;
                        return (
                            <div key={q.id} data-qblock="1" data-first={i === 0 ? '1' : undefined} style={{ marginTop: spacing }}>
                                <GroupIntro intro={groupIntroAt(group.items, i, q._qNum)} baseFontPx={baseFontPx} ptPx={ptPx} />
                                <p style={{ margin: 0, fontSize: baseFontPx }}>
                                    <span style={{ userSelect: 'none' }}>
                                        {formatNumber(settings.numberingStyle, q._qNum)}&nbsp;
                                    </span>
                                    {q.questionType && q.questionType !== 'single' && !settings.autoSections && (
                                        <span style={{
                                            fontSize: baseFontPx * 0.82, color: '#8299A8',
                                            border: '1px solid #8299A8', borderRadius: 3,
                                            padding: '1px 4px', marginRight: 4, userSelect: 'none',
                                        }}>
                                            {TYPE_LABELS[q.questionType]}
                                        </span>
                                    )}
                                    {q.questionType === 'fill'
                                        ? null
                                        : (q.stem || <span style={{ color: '#ccc', fontStyle: 'italic' }}>（內容不完整）</span>)
                                    }
                                </p>
                                {q.questionType !== 'fill' && <QuestionFigure src={q.figure} baseFontPx={baseFontPx} mmPx={mmPx} />}
                                {q.questionType === 'fill' && q.stem ? (
                                    <><FillPreview stem={q.stem} baseFontPx={baseFontPx} /><QuestionFigure src={q.figure} baseFontPx={baseFontPx} mmPx={mmPx} /></>
                                ) : (q.questionType === 'calculation' || q.questionType === 'short') ? (
                                    settings.openQuestionLines > 0 && !settings.showAnswerKey
                                        ? <AnswerBox
                                            label={q.questionType === 'calculation' ? '解題過程與答案' : '請作答於此'}
                                            lines={settings.openQuestionLines}
                                            baseFontPx={baseFontPx} ptPx={ptPx}
                                          />
                                        : null
                                ) : (
                                    <PreviewOptions options={q.options} settings={settings}
                                        baseFontPx={baseFontPx} mmPx={mmPx} />
                                )}
                                {settings.showAnswerKey && <PreviewAnswer q={q} baseFontPx={baseFontPx} ptPx={ptPx} />}
                            </div>
                        );
                    })}
                </div>
            ))}
        </div>
    );

    return (
        <div className="h-full overflow-y-auto bg-[#C8C5BE] py-6 px-4">
            {/* ── 隱藏量測：頁首高度 ── */}
            <div style={{ position: 'fixed', top: 0, left: '-9999px', width: pageW,
                opacity: 0, pointerEvents: 'none', zIndex: -1 }}>
                <div ref={headerMeasureRef}>{headerJSX}</div>
            </div>
            {/* ── 隱藏量測：題目總高度 ── */}
            <div style={{ position: 'fixed', top: 0, left: '-9999px', width: pageW,
                opacity: 0, pointerEvents: 'none', zIndex: -1 }}>
                <div ref={contentMeasureRef}>{buildQuestionsJSX()}</div>
            </div>

            {/* ── 可見頁面（Word 式，三區結構）── */}
            <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 16 }}>
                {Array.from({ length: pageCount }, (_, pageIdx) => (
                    <div key={pageIdx} style={{
                        width: pageW, height: pageH,
                        background: 'white',
                        boxShadow: '0 4px 24px rgba(0,0,0,0.18)',
                        overflow: 'hidden', position: 'relative', flexShrink: 0,
                    }}>
                        {/* ▌區域 1：頁首（高度 headerH，所有頁一致）*/}
                        <div style={{ height: headerH, overflow: 'hidden', flexShrink: 0 }}>
                            {pageIdx === 0 ? headerJSX : (
                                // 後續頁：簡化頁首，標題靠頂對齊，分隔線貼底
                                <div style={{ height: headerH, fontFamily, position: 'relative' }}>
                                    <div style={{
                                        paddingTop: mmPx(settings.marginTop),
                                        paddingLeft: mmPx(settings.marginLeft),
                                        paddingRight: mmPx(settings.marginRight),
                                    }}>
                                        <span style={{ fontSize: ptPx(9), color: '#bbb' }}>
                                            {settings.examTitle || '測驗題目卷'}（續）
                                        </span>
                                    </div>
                                    <div style={{
                                        position: 'absolute', bottom: 0,
                                        left: mmPx(settings.marginLeft),
                                        right: mmPx(settings.marginRight),
                                        borderBottom: `${SCALE}px solid #ddd`,
                                    }} />
                                </div>
                            )}
                        </div>

                        {/* ▌區域 2：題目（高度 contentAreaH，每頁同樣高）*/}
                        <div style={{ height: contentAreaH, overflow: 'hidden' }}>
                            {/* 只露出這頁的部分：下一頁開始的地方以下遮掉（換到下一頁的題目不會在這頁露出一截） */}
                            <div style={{ height: Math.min(contentAreaH, (pageStarts[pageIdx + 1] ?? Infinity) - pageStarts[pageIdx]),
                                          overflow: 'hidden' }}>
                                <div style={{ transform: `translateY(${-pageStarts[pageIdx]}px)` }}>
                                    {buildQuestionsJSX()}
                                </div>
                            </div>
                        </div>

                        {/* ▌區域 3：頁尾（高度 FOOTER_H，absolute 固定底部）*/}
                        {(() => {
                            const pnAlign = settings.pageNumberAlign || 'right';
                            const pnText  = `第 ${pageIdx + 1} 頁 / 共 ${pageCount} 頁`;
                            const showPN  = settings.showPageNumber;
                            // 根據 pageNumberAlign 決定三欄各放什麼
                            const leftTxt   = pnAlign === 'left'   && showPN ? pnText : (settings.footerNote || '');
                            const centerTxt = pnAlign === 'center' && showPN ? pnText : '';
                            const rightTxt  = (pnAlign === 'right' || !showPN) && showPN ? pnText : '';
                            return (
                                <div style={{
                                    position: 'absolute', bottom: 0, left: 0, right: 0,
                                    height: FOOTER_H, ...hPad,
                                    display: 'grid', gridTemplateColumns: '1fr 1fr 1fr',
                                    alignItems: 'center',
                                    borderTop: `${SCALE}px solid #e0e0e0`,
                                    background: 'white', fontFamily,
                                }}>
                                    <span style={{ fontSize: ptPx(9), color: '#aaa', textAlign: 'left' }}>
                                        {leftTxt}
                                    </span>
                                    <span style={{ fontSize: ptPx(9), color: '#aaa', textAlign: 'center' }}>
                                        {centerTxt}
                                    </span>
                                    <span style={{ fontSize: ptPx(9), color: '#aaa', textAlign: 'right' }}>
                                        {rightTxt}
                                    </span>
                                </div>
                            );
                        })()}
                    </div>
                ))}
            </div>
        </div>
    );
}

// ── 列印專用元件（全比例、自然流動版面，供 window.print() 使用）─────────────
export function ExamPrintContent({ settings, selectedExams, screenPadding = false }) {
    const mmPx = mm => mm * 3.7795;
    const ptPx = pt => pt * 1.3333;

    const baseFontPt = parseFloat(settings.fontSize) || 12;
    const baseFontPx = ptPx(baseFontPt);
    const fontFamily = previewFont(settings.font);
    const lineH      = parseFloat(settings.lineSpacing) || 1.5;

    const studentFields = [
        settings.showClassName   && '班級：＿＿＿＿',
        settings.showSeatNo      && '座號：＿＿',
        settings.showStudentName && '姓名：＿＿＿＿＿＿',
        settings.showTotalScore  && '總分：＿＿＿＿',
    ].filter(Boolean);

    const metaItems = [
        settings.subject && `科目：${settings.subject}`,
        settings.grade   && `年級：${settings.grade}`,
        settings.date    && `日期：${settings.date}`,
    ].filter(Boolean);

    const questions = keepGroupsTogether(selectedExams).map(exam => ({
        id: exam.id,
        ...extractContent(exam),
        questionType: exam?.questionType ?? extractContent(exam).type ?? 'single',
    }));

    const groups = settings.autoSections
        ? SECTION_ORDER
            .map(t => ({ type: t, items: questions.filter(q => sectionKey(q) === t) }))
            .filter(g => g.items.length > 0)
        : [{ type: null, items: questions }];

    let _qNum = settings.questionStartNumber || 1;
    const groupsWithNums = groups.map(group => ({
        ...group,
        items: group.items.map(q => ({ ...q, _qNum: _qNum++ })),
    }));

    const hrStyle = { margin: `${ptPx(2)}px 0`, border: 'none', borderTop: '0.5pt solid #888' };

    // ── 單題渲染（教師版：答案/解析直接放題目下方；學生版：保留作答空格）────
    const renderQuestion = (q, spacing, intro = null) => {
        const isTeacher = settings.showAnswerKey;

        // 整理答案顯示
        const answerLine = (() => {
            if (q.questionType === 'multiple') {
                const a = q.answers?.length > 0 ? q.answers.join('、') : (q.answer || null);
                return a ? `答案：${a}` : null;
            }
            if (q.questionType === 'fill') {
                const a = q.answers?.length > 0 ? q.answers.join('；') : (q.answer || null);
                return a ? `答案：${a}` : null;
            }
            if (q.questionType === 'short') return null; // 用 modelAnswer
            const a = q.answer || null;
            return a ? `答案：${a}` : null;
        })();

        return (
            <div key={q.id} style={{ marginTop: spacing, pageBreakInside: 'avoid', breakInside: 'avoid' }}>
                {/* 題組的共用題材（只印在第一個小題前面） */}
                <GroupIntro intro={intro} baseFontPx={baseFontPx} ptPx={ptPx} />
                {/* 題幹 */}
                <p style={{ margin: 0, fontSize: baseFontPx }}>
                    <span>{formatNumber(settings.numberingStyle, q._qNum)}&nbsp;</span>
                    {q.questionType !== 'fill' && (
                        q.stem || <span style={{ color: '#ccc', fontStyle: 'italic' }}>（內容不完整）</span>
                    )}
                </p>
                {q.questionType !== 'fill' && <QuestionFigure src={q.figure} baseFontPx={baseFontPx} mmPx={mmPx} />}

                {/* 學生版：選項 / 作答空格 */}
                {!isTeacher && (
                    q.questionType === 'fill' && q.stem ? (
                        <><FillPreview stem={q.stem} baseFontPx={baseFontPx} /><QuestionFigure src={q.figure} baseFontPx={baseFontPx} mmPx={mmPx} /></>
                    ) : (q.questionType === 'calculation' || q.questionType === 'short') ? (
                        settings.openQuestionLines > 0
                            ? <AnswerBox
                                label={q.questionType === 'calculation' ? '解題過程與答案' : '請作答於此'}
                                lines={settings.openQuestionLines}
                                baseFontPx={baseFontPx} ptPx={ptPx}
                              />
                            : null
                    ) : (
                        <PreviewOptions options={q.options} settings={settings}
                            baseFontPx={baseFontPx} mmPx={mmPx} />
                    )
                )}

                {/* 教師版：選項照常顯示 + 答案解析直接跟在後面 */}
                {isTeacher && (
                    <>
                        {(q.questionType === 'single' || q.questionType === 'multiple') && (
                            <PreviewOptions options={q.options} settings={settings}
                                baseFontPx={baseFontPx} mmPx={mmPx} />
                        )}
                        {q.questionType === 'fill' && q.stem && (
                            <><FillPreview stem={q.stem} baseFontPx={baseFontPx} /><QuestionFigure src={q.figure} baseFontPx={baseFontPx} mmPx={mmPx} /></>
                        )}
                        {/* 答案/解析區塊 */}
                        <div style={{
                            marginTop: ptPx(4),
                            paddingLeft: ptPx(10),
                            borderLeft: `2pt solid #9CB39E`,
                            color: '#2d6a4f',
                        }}>
                            {answerLine && (
                                <p style={{ margin: `0 0 ${ptPx(2)}px`, fontSize: baseFontPx, fontWeight: 'bold' }}>
                                    {answerLine}
                                </p>
                            )}
                            {q.questionType === 'short' && q.modelAnswer && (
                                <p style={{ margin: `0 0 ${ptPx(2)}px`, fontSize: baseFontPx * 0.95 }}>
                                    參考答案：{q.modelAnswer}
                                </p>
                            )}
                            {q.questionType === 'short' && q.scoringPoints?.length > 0 && (
                                <p style={{ margin: `0 0 ${ptPx(2)}px`, fontSize: baseFontPx * 0.88, color: '#555' }}>
                                    評分要點：{q.scoringPoints.join('；')}
                                </p>
                            )}
                            {q.questionType === 'calculation' && q.solutionSteps && (
                                <div style={{ margin: `${ptPx(2)}px 0`, borderLeft: '1.5pt solid #d4edda', paddingLeft: ptPx(6) }}>
                                    {q.solutionSteps.split('\n').filter(Boolean).map((line, i) => (
                                        <p key={i} style={{ margin: `${ptPx(1)}px 0`, fontSize: baseFontPx * 0.9 }}>{line}</p>
                                    ))}
                                </div>
                            )}
                            {q.explanation && (
                                <p style={{ margin: `${ptPx(2)}px 0 0`, fontSize: baseFontPx * 0.88, color: '#444' }}>
                                    解析：{q.explanation}
                                </p>
                            )}
                            {q.syllabusCode && (
                                <p style={{ margin: `${ptPx(2)}px 0 0`, fontSize: baseFontPx * 0.8, color: '#8A8790' }}>
                                    課綱：{q.syllabusCode} {q.syllabusText}
                                </p>
                            )}
                        </div>
                    </>
                )}
            </div>
        );
    };

    // screenPadding=true 時（modal 預覽），由此 div 提供邊距；
    // screenPadding=false 時（實際列印），邊距由 @page CSS margin 負責，不重複。
    const outerPad = screenPadding ? {
        paddingTop:    mmPx(settings.marginTop),
        paddingRight:  mmPx(settings.marginRight),
        paddingBottom: mmPx(settings.marginBottom),
        paddingLeft:   mmPx(settings.marginLeft),
    } : {};

    return (
        <div style={{ ...outerPad, fontFamily, fontSize: baseFontPx, lineHeight: lineH, color: '#000', background: '#fff' }}>

            {/* ── 頁首（上下邊距已由 @page CSS 提供，此處不再重複 paddingTop）── */}
            <div style={{ paddingTop: ptPx(4), paddingBottom: ptPx(6) }}>
                {settings.schoolName && (
                    <p style={{ textAlign: 'center', fontSize: ptPx(14), margin: 0, lineHeight: 1.4 }}>
                        {settings.schoolName}
                    </p>
                )}
                <p style={{ textAlign: 'center', fontWeight: 'bold', fontSize: ptPx(16), margin: `${ptPx(1)}px 0` }}>
                    {settings.examTitle || '測驗題目卷'}
                    {settings.showAnswerKey && (
                        <span style={{ fontSize: ptPx(11), color: '#9CB39E', marginLeft: ptPx(8) }}>
                            （教師版）
                        </span>
                    )}
                </p>
                {metaItems.length > 0 && (
                    <p style={{ textAlign: 'center', fontSize: ptPx(10), margin: `${ptPx(1)}px 0` }}>
                        {metaItems.join('　　　　')}
                    </p>
                )}
                {settings.headerLine && <hr style={hrStyle} />}
                {studentFields.length > 0 && !settings.showAnswerKey && (
                    <p style={{ fontSize: ptPx(10), margin: `${ptPx(2)}px 0` }}>
                        {studentFields.join('　　')}
                    </p>
                )}
                <hr style={hrStyle} />
            </div>

            {/* ── 題目（支援雙欄排版）── */}
            <div style={{
                paddingTop: ptPx(6),
                ...(settings.twoColumnLayout ? {
                    columnCount: 2,
                    columnGap: `${mmPx(10)}px`,
                    columnFill: 'auto',
                } : {}),
            }}>
                {questions.length === 0 ? (
                    <p style={{ color: '#bbb', fontSize: baseFontPx }}>（請從左側選擇題目）</p>
                ) : groupsWithNums.map((group, gIdx) => (
                    <div key={gIdx} style={{ breakInside: 'avoid-column' }}>
                        {settings.autoSections && group.type ? (
                            <p style={{
                                fontWeight: 'bold', fontSize: baseFontPx,
                                margin: `${gIdx > 0 ? ptPx(10) : 0}px 0 ${ptPx(4)}px`,
                                columnSpan: 'all',
                            }}>
                                {CN_SECTION_NUMS[gIdx] || (gIdx + 1)}、{TYPE_SECTION_NAMES[group.type]}
                                {settings.showPoints && group.items[0]?.points
                                    ? `（每題 ${group.items[0].points} 分）` : ''}
                            </p>
                        ) : gIdx === 0 ? (
                            <p style={{ fontWeight: 'bold', fontSize: baseFontPx, margin: `0 0 ${ptPx(3)}px` }}>
                                {buildSectionTitle(settings)}
                            </p>
                        ) : null}
                        {group.items.map((q, i) => renderQuestion(q,
                            (gIdx > 0 || i > 0) ? ptPx(settings.questionSpacingPt || 10) : 0,
                            groupIntroAt(group.items, i, q._qNum)
                        ))}
                    </div>
                ))}

                {settings.footerNote && (
                    <p style={{
                        marginTop: ptPx(20), fontSize: ptPx(9), color: '#888',
                        borderTop: '0.5pt solid #ddd', paddingTop: ptPx(6),
                        textAlign: 'center', columnSpan: 'all',
                    }}>
                        {settings.footerNote}
                    </p>
                )}
            </div>

        </div>
    );
}
