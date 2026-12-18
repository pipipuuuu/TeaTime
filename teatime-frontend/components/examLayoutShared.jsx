// ======================================================================
// 檔案：teatime-frontend/components/examLayoutShared.jsx
// 這是什麼：考卷排版的畫面元件：設定面板用的小元件、題目長相，以及「分頁」引擎 ExamPages。
//   排版規則（紙張、題號、Typst）在 examLayoutCore.js，這裡全部轉出去，舊的 import 照常可用。
//
// 分頁（ExamPages）怎麼做：
//   1. 先把頁首、所有題目畫在畫面外量高度（題目寬度 = 一欄的寬度）
//   2. 一頁（雙欄就是一欄）放不下的題目，整題移到下一頁；大題標題跟著第一題走
//   3. 一題比一頁還長才只好切開，而且切在「兩行字中間」，不會把一行字切成上下兩半
//   4. 每頁的上下左右邊距都留白，頁碼和頁底備註印在下邊距裡
//   預覽、PDF 預覽、列印都用同一個 ExamPages，所以預覽看到怎樣，印出來就是怎樣。
// ======================================================================
import React, { useState, useRef, useLayoutEffect, useEffect } from 'react';
import { ChevronDown, ChevronUp } from 'lucide-react';
import {
    pageSizeMm, previewFont, formatNumber, formatOptLabel, stripOptLabel, resolveOptionColumns,
    layoutGroups, answerOf, answerTable, FIGURE_MAX_MM, TYPE_LABELS, COLUMN_GAP_MM,
} from './examLayoutCore.js';

// eslint-disable-next-line react-refresh/only-export-components -- 排版規則從這裡一起轉出去，舊的 import 不用改
export * from './examLayoutCore.js';

const PX_PER_MM = 96 / 25.4;
const PX_PER_PT = 96 / 72;

// ── 設定面板 UI 元件 ──────────────────────────────────────────────────────
export function Section({ title, icon: Icon, children, defaultOpen = true, hint }) {
    const [open, setOpen] = useState(defaultOpen);
    return (
        <div className="border border-[#E8E6E1] rounded-xl overflow-hidden">
            <button
                onClick={() => setOpen(!open)}
                aria-expanded={open}
                className="w-full flex items-center justify-between gap-2 px-3.5 py-2.5 bg-[#F4F4F1] hover:bg-[#ECEAE6] transition-colors focus:outline-none focus-visible:ring-1 focus-visible:ring-[#8299A8]/40"
            >
                <div className="flex items-center gap-2 text-sm font-sans font-medium text-[#5D5963] min-w-0">
                    {Icon && <Icon className="w-4 h-4 text-[#8299A8] flex-shrink-0" />}
                    <span className="truncate">{title}</span>
                </div>
                <div className="flex items-center gap-1.5 flex-shrink-0">
                    {hint && !open && <span className="text-[12.5px] text-[#B3B0A6] font-sans">{hint}</span>}
                    {open ? <ChevronUp className="w-4 h-4 text-[#B3B0A6]" /> : <ChevronDown className="w-4 h-4 text-[#B3B0A6]" />}
                </div>
            </button>
            {open && <div className="p-3.5 space-y-3 bg-white">{children}</div>}
        </div>
    );
}

export function FieldLabel({ children }) {
    return <label className="text-xs text-[#8299A8] font-sans block mb-1">{children}</label>;
}

export function Select({ value, onChange, children, className = '' }) {
    return (
        <select
            className={`w-full min-w-0 border border-[#B3B0A6] rounded-lg px-2 py-1.5 text-xs font-sans focus:outline-none focus:border-[#8299A8] bg-white ${className}`}
            value={value}
            onChange={e => onChange(e.target.value)}
        >
            {children}
        </select>
    );
}

export function TextInput({ value, onChange, placeholder, type = 'text' }) {
    return (
        <input type={type}
            className="w-full min-w-0 border border-[#B3B0A6] rounded-lg px-2 py-1.5 text-xs font-sans focus:outline-none focus:border-[#8299A8] bg-white"
            placeholder={placeholder} value={value ?? ''} onChange={e => onChange(e.target.value)} />
    );
}

/** 一排按鈕選一個（直向／橫向、單欄／雙欄…） */
export function Segmented({ value, onChange, options }) {
    return (
        <div className="flex gap-1 bg-[#F4F4F1] rounded-lg p-0.5">
            {options.map(o => (
                <button key={String(o.value)} onClick={() => onChange(o.value)} title={o.title}
                    className={`flex-1 min-w-0 py-1.5 px-1 rounded-md text-xs font-sans transition-colors truncate ${
                        value === o.value ? 'bg-white text-[#5D5963] font-medium shadow-sm' : 'text-[#8A8790] hover:text-[#5D5963]'}`}>
                    {o.label}
                </button>
            ))}
        </div>
    );
}

export function NumberInput({ value, onChange, min = 0, max = 100, unit = 'mm', className = 'w-16' }) {
    return (
        <div className="flex items-center gap-1 min-w-0">
            <input
                type="number" min={min} max={max}
                className={`${className} min-w-0 border border-[#B3B0A6] rounded-lg px-2 py-1 text-xs font-sans focus:outline-none focus:border-[#8299A8] bg-white`}
                value={value}
                onChange={e => onChange(Math.max(min, Math.min(max, Number(e.target.value) || 0)))}
            />
            {unit && <span className="text-xs text-[#B3B0A6] font-sans flex-shrink-0">{unit}</span>}
        </div>
    );
}

/** 上下左右邊距：畫成一張小紙，四個框放在紙的四邊（不會再擠在一起蓋到字） */
export function MarginInputs({ settings, set }) {
    const box = (key, label) => (
        <label className="flex flex-col items-center gap-0.5">
            <span className="text-[12px] text-[#B3B0A6] font-sans leading-none">{label}</span>
            <input type="number" min={5} max={50} aria-label={`${label}邊距（mm）`}
                className="w-12 border border-[#B3B0A6] rounded-md px-1 py-0.5 text-xs text-center font-sans focus:outline-none focus:border-[#8299A8] bg-white"
                value={settings[key]}
                onChange={e => set(key, Math.max(5, Math.min(50, Number(e.target.value) || 0)))} />
        </label>
    );
    return (
        <div>
            <FieldLabel>邊距（mm）</FieldLabel>
            <div className="grid grid-cols-[auto_1fr_auto] items-center gap-1.5 justify-items-center">
                <span />{box('marginTop', '上')}<span />
                {box('marginLeft', '左')}
                <div className="w-full h-14 border border-dashed border-[#B3B0A6] rounded bg-[#FAFAF8] flex items-center justify-center text-[12px] text-[#B3B0A6] font-sans">題目區</div>
                {box('marginRight', '右')}
                <span />{box('marginBottom', '下')}<span />
            </div>
        </div>
    );
}

export function CheckRow({ checked, onChange, label, accent = 'accent-[#8299A8]', labelClass = '' }) {
    return (
        <label className={`flex items-center gap-2 text-xs font-sans cursor-pointer ${labelClass || 'text-[#5D5963]'}`}>
            <input type="checkbox" checked={!!checked} onChange={e => onChange(e.target.checked)} className={accent} />
            {label}
        </label>
    );
}

// 舊的「標籤＋欄位」一列（還有其他地方在用）
export function InputRow({ label, children }) {
    return (
        <div className="flex items-center gap-2 min-w-0">
            <label className="text-xs text-[#8299A8] font-sans w-12 flex-shrink-0">{label}</label>
            {children}
        </div>
    );
}

// ── 題目長相（預覽、列印共用）──────────────────────────────────────────
export function QuestionFigure({ src, baseFontPx = 14, mmPx = (mm) => mm * PX_PER_MM }) {
    if (!src) return null;
    return (
        <div data-keep="1" style={{ margin: `${baseFontPx * 0.3}px 0`, paddingLeft: baseFontPx * 1.5 }}>
            <img src={src} alt="題目附圖"
                 style={{ maxWidth: mmPx(FIGURE_MAX_MM.w), maxHeight: mmPx(FIGURE_MAX_MM.h),
                          width: 'auto', height: 'auto', display: 'block' }} />
        </div>
    );
}

/** 題組題材：一段文字接在第一個小題前面，和出版社段考卷一樣 */
export function GroupIntro({ intro, baseFontPx, ptPx }) {
    if (!intro) return null;
    if (intro.parts) {   // 題材裡用「｜」寫的數據排成表格（每一科都是）
        const cell = { border: '1px solid #555', padding: `${ptPx(2)}px ${ptPx(5)}px`, textAlign: 'center' };
        return (
            <div style={{ margin: `0 0 ${ptPx(3)}px`, fontSize: baseFontPx }}>
                {intro.parts.map((p, k) => p.rows ? (
                    <table key={k} style={{ borderCollapse: 'collapse', margin: `${ptPx(3)}px auto`, fontSize: baseFontPx }}>
                        <tbody>
                            {p.rows.map((r, ri) => (
                                <tr key={ri}>{r.map((c, ci) => ri ? <td key={ci} style={cell}>{c}</td>
                                                                    : <th key={ci} style={{ ...cell, fontWeight: 'bold' }}>{c}</th>)}</tr>
                            ))}
                        </tbody>
                    </table>
                ) : <p key={k} style={{ margin: 0, whiteSpace: 'pre-wrap' }}>{p.text}</p>)}
            </div>
        );
    }
    return <p style={{ margin: `0 0 ${ptPx(3)}px`, fontSize: baseFontPx, whiteSpace: 'pre-wrap' }}>{intro.text}</p>;
}

// 教師版：題目下方顯示答案、解析；沒有答案的題目就顯示「（尚無答案）」
export function PreviewAnswer({ q, baseFontPx, ptPx }) {
    const answer = answerOf(q);
    const small = { margin: `${ptPx(2)}px 0 0`, fontSize: baseFontPx * 0.9, whiteSpace: 'pre-wrap' };
    return (
        <div style={{ marginTop: ptPx(4), paddingLeft: ptPx(8), borderLeft: `${Math.max(1, ptPx(1.5))}px solid #9CB39E`, color: '#2d6a4f' }}>
            <p style={{ margin: 0, fontSize: baseFontPx, fontWeight: 'bold', whiteSpace: 'pre-wrap' }}>
                {answer ? `${q.questionType === 'short' ? '參考答案' : '答案'}：${answer}` : '答案：（尚無答案）'}
            </p>
            {q.questionType === 'calculation' && q.solutionSteps && <p style={small}>{q.solutionSteps}</p>}
            {q.questionType === 'short' && q.scoringPoints?.length > 0 && <p style={{ ...small, color: '#555' }}>評分要點：{q.scoringPoints.join('；')}</p>}
            {q.explanation && <p style={{ ...small, color: '#555' }}>解析：{q.explanation}</p>}
            {q.syllabusCode && <p style={{ ...small, fontSize: baseFontPx * 0.8, color: '#8A8790' }}>課綱：{q.syllabusCode} {q.syllabusText}</p>}
        </div>
    );
}

/** 選項：照設定的欄數排；「自動」就看選項多長（短的一行四個、中等兩個、長的一個） */
export function PreviewOptions({ options, settings, baseFontPx, mmPx, widthPx }) {
    if (!options || options.length === 0) return null;
    const indent = mmPx(settings.optionIndentMm ?? 8);
    const lineChars = widthPx ? (widthPx - indent) / baseFontPx : 40;
    const cols = resolveOptionColumns(settings.optionColumns, options, lineChars);
    return (
        <div style={{ display: 'grid', gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))`, columnGap: baseFontPx,
            paddingLeft: indent, fontSize: baseFontPx }}>
            {options.map((opt, i) => (
                <div key={i} style={{ minWidth: 0, display: 'flex', gap: baseFontPx * 0.3 }}>
                    <span style={{ flexShrink: 0 }}>{formatOptLabel(settings.optionStyle, i)}</span>
                    <span style={{ minWidth: 0, overflowWrap: 'anywhere' }}>{stripOptLabel(opt)}</span>
                </div>
            ))}
        </div>
    );
}

/** 填充題：___ 畫成底線 */
export function FillText({ stem }) {
    const parts = String(stem).split(/_{3,}/);
    return parts.map((part, i) => (
        <React.Fragment key={i}>
            {part}
            {i < parts.length - 1 && (
                <span style={{ display: 'inline-block', width: '3.5em', borderBottom: '1px solid #555', verticalAlign: 'bottom', margin: '0 2px' }} />
            )}
        </React.Fragment>
    ));
}
// 舊名字（別的檔案可能還在用）
export function FillPreview({ stem, baseFontPx }) {
    return <p style={{ margin: 0, fontSize: baseFontPx }}><FillText stem={stem} /></p>;
}

export function AnswerBox({ label = '作答區', lines = 4, baseFontPx, ptPx }) {
    return (
        <div data-keep="1" style={{
            marginTop: ptPx(4), border: '1px solid #ccc', borderRadius: 4,
            padding: `${ptPx(3)}px ${ptPx(5)}px`, minHeight: baseFontPx * lines * 1.6,
            color: '#bbb', fontSize: baseFontPx * 0.85, boxSizing: 'border-box',
        }}>
            {label}
        </div>
    );
}

// ── 分頁 ─────────────────────────────────────────────────────────────────

/** 一題太長、只好切開時，找最低的「一行字的上緣」當切點（切點以上的東西都放得進這一頁） */
function lineBreakIn(el, from, limit, base) {
    let best = -1;
    const consider = (y) => { if (y > from + 0.5 && y <= limit && y > best) best = y; };
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    const range = document.createRange();
    while (walker.nextNode()) {
        const n = walker.currentNode;
        if (!n.textContent.trim()) continue;
        range.selectNodeContents(n);
        for (const r of range.getClientRects()) consider(r.top - base);
    }
    el.querySelectorAll('[data-keep]').forEach(x => consider(x.getBoundingClientRect().top - base));
    return best;
}

/**
 * 算出每一欄（單欄排版就是每一頁）從題目區的哪個高度開始。
 * cap(i)：第 i 欄放得下多高；cols：一頁幾欄（「最後附答案」要從新的一頁開始）
 */
function paginate(flow, cap, cols) {
    const base = flow.getBoundingClientRect().top;
    const rel = (y) => y - base;
    const starts = [0];
    let cur = 0, guard = 0;
    const slot = () => starts.length - 1;
    for (const el of flow.querySelectorAll('[data-qblock]')) {
        const r = el.getBoundingClientRect();
        const top = rel(r.top), bottom = rel(r.bottom);
        if (el.dataset.newpage && top > cur + 0.5) {
            // 從新的一頁開始（雙欄時跳過這頁剩下的欄）
            const target = (Math.floor(slot() / cols) + 1) * cols;
            while (slot() < target) starts.push(top);
            cur = top;
        }
        while (bottom - cur > cap(slot()) + 0.5 && guard++ < 500) {
            let brk;
            if (top > cur + 0.5 && bottom - top <= cap(slot() + 1)) {
                // 這題放得進一整頁：整題移到下一頁；是大題的第一題的話，大題標題也跟著過去
                brk = top;
                const head = el.dataset.first && el.parentElement.querySelector('[data-qhead]');
                if (head) { const ht = rel(head.getBoundingClientRect().top); if (ht > cur + 0.5) brk = ht; }
            } else {
                brk = lineBreakIn(el, cur, cur + cap(slot()), base);
                // 這頁剩不到兩成的空間就直接從下一頁開始，不要只擠一兩行在頁尾
                if (top > cur + 0.5 && brk - cur > 0 && top - cur > cap(slot()) * 0.8) brk = top;
            }
            if (!(brk > cur + 0.5)) brk = cur + cap(slot());
            starts.push(brk);
            cur = brk;
        }
    }
    const total = flow.scrollHeight;
    while (total - cur > cap(slot()) + 0.5 && guard++ < 500) {
        let brk = lineBreakIn(flow, cur, cur + cap(slot()), base);
        if (!(brk > cur + 0.5)) brk = cur + cap(slot());
        starts.push(brk);
        cur = brk;
    }
    return starts;
}

/**
 * 分好頁的考卷。
 *   scale：1 = 實際大小（列印用）；print：列印模式（每頁之間換頁、沒有陰影）
 *   onLayout({ pages })：分頁算好時通知（工具列顯示「共 N 頁」）
 */
export function ExamPages({ settings, selectedExams, scale = 0.68, print = false, onLayout }) {
    const [Wmm, Hmm] = pageSizeMm(settings);
    const mmPx = (mm) => mm * PX_PER_MM * scale;
    const ptPx = (pt) => pt * PX_PER_PT * scale;
    const pageW = mmPx(Wmm), pageH = mmPx(Hmm);
    const mT = mmPx(settings.marginTop), mB = mmPx(settings.marginBottom);
    const mL = mmPx(settings.marginLeft), mR = mmPx(settings.marginRight);
    const cols = settings.twoColumnLayout ? 2 : 1;
    const gap = mmPx(COLUMN_GAP_MM);
    const innerW = pageW - mL - mR;
    const colW = (innerW - gap * (cols - 1)) / cols;
    const contH = ptPx(16);   // 第 2 頁以後的小頁首「試卷標題（續）」

    const baseFontPx = ptPx(parseFloat(settings.fontSize) || 12);
    const fontFamily = previewFont(settings.font);
    const lineH = parseFloat(settings.lineSpacing) || 1.5;
    const teacher = !!settings.showAnswerKey;
    const answersAtEnd = teacher && settings.answerKeyPosition === 'end';

    const headerRef = useRef(null);
    const flowRef = useRef(null);
    const [layout, setLayout] = useState({ headerH: 0, starts: [0] });
    const [, setTick] = useState(0);

    const capOf = (headerH) => (slot) => Math.max(20, Math.floor(slot / cols) === 0
        ? pageH - mT - headerH - mB
        : pageH - mT - contH - mB);

    // 每次畫完都重新量（題目、設定、字型任何一個變了高度就會變）；結果一樣就不會再更新，不會無限迴圈
    // eslint-disable-next-line react-hooks/exhaustive-deps
    useLayoutEffect(() => {
        // 列印中不要重算（列印時量不到畫面外的東西，會算錯）
        if (window.matchMedia?.('print').matches) return;
        const hEl = headerRef.current, fEl = flowRef.current;
        if (!hEl || !fEl) return;
        const headerH = hEl.getBoundingClientRect().height;
        const starts = paginate(fEl, capOf(headerH), cols);
        if (Math.abs(headerH - layout.headerH) > 0.5 || starts.join() !== layout.starts.join()) setLayout({ headerH, starts });
    });
    // 字型下載完、大小改變時重新分頁（不然字型晚到，量的高度不對，題目會被切到）
    useEffect(() => {
        const bump = () => setTick(t => t + 1);
        const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(bump) : null;
        if (ro) { headerRef.current && ro.observe(headerRef.current); flowRef.current && ro.observe(flowRef.current); }
        document.fonts?.ready?.then(bump);
        return () => ro?.disconnect();
    }, []);

    const pageCount = Math.max(1, Math.ceil(layout.starts.length / cols));
    useEffect(() => { onLayout?.({ pages: pageCount }); }, [pageCount]);   // eslint-disable-line react-hooks/exhaustive-deps

    // ── 頁首 ──
    const studentFields = [
        settings.showClassName && '班級：＿＿＿＿', settings.showSeatNo && '座號：＿＿',
        settings.showStudentName && '姓名：＿＿＿＿＿＿', settings.showTotalScore && '總分：＿＿＿＿',
    ].filter(Boolean);
    const metaItems = [settings.subject && `科目：${settings.subject}`, settings.grade && `年級：${settings.grade}`,
        settings.date && `日期：${settings.date}`].filter(Boolean);
    const hr = { margin: `${ptPx(3)}px 0`, border: 'none', borderTop: `${Math.max(0.6, scale)}px solid #888` };
    const headerJSX = (
        <div style={{ width: innerW, fontFamily, lineHeight: 1.35, paddingBottom: ptPx(6), color: '#000' }}>
            {settings.schoolName && <p style={{ textAlign: 'center', fontSize: ptPx(14), margin: 0 }}>{settings.schoolName}</p>}
            <p style={{ textAlign: 'center', fontWeight: 'bold', fontSize: ptPx(16), margin: `${ptPx(2)}px 0` }}>
                {settings.examTitle || '測驗題目卷'}
                {teacher && <span style={{ fontSize: ptPx(11), color: '#5E8A62', marginLeft: ptPx(6) }}>（教師版）</span>}
            </p>
            {metaItems.length > 0 && <p style={{ textAlign: 'center', fontSize: ptPx(10), margin: `${ptPx(1)}px 0` }}>{metaItems.join('　　　')}</p>}
            {settings.headerLine && <hr style={hr} />}
            {studentFields.length > 0 && !teacher && <p style={{ fontSize: ptPx(10), margin: `${ptPx(2)}px 0` }}>{studentFields.join('　　')}</p>}
            <hr style={hr} />
        </div>
    );

    // ── 題目（一欄寬，從上往下流；分頁時每欄只露出自己那一段）──
    const groups = layoutGroups(settings, selectedExams);
    const isChoice = (t) => t === 'single' || t === 'multiple';
    const renderQ = (q, i, gi) => {
        const spacing = (gi > 0 || i > 0) ? ptPx(settings.questionSpacingPt ?? 10) : 0;
        const num = formatNumber(settings.numberingStyle, q.num, q.questionType);
        const label = !settings.autoSections && q.questionType !== 'single' ? TYPE_LABELS[q.questionType] : '';
        return (
            <div key={q.id ?? `${gi}-${i}`} data-qblock="1" data-first={i === 0 ? '1' : undefined} style={{ marginTop: spacing }}>
                <GroupIntro intro={q.intro} baseFontPx={baseFontPx} ptPx={ptPx} />
                {/* 題號和題目分兩格：題目換行時會對齊題目開頭，不會跑到題號底下 */}
                <div style={{ display: 'flex', gap: baseFontPx * 0.3 }}>
                    <span style={{ flexShrink: 0, whiteSpace: 'pre' }}>{num}</span>
                    <div style={{ minWidth: 0, flex: 1, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
                        {label && <span style={{ fontSize: baseFontPx * 0.8, color: '#8299A8', border: '1px solid #8299A8', borderRadius: 3, padding: '0 3px', marginRight: 4 }}>{label}</span>}
                        {q.stem ? <FillText stem={q.stem} /> : <span style={{ color: '#ccc', fontStyle: 'italic' }}>（內容不完整）</span>}
                    </div>
                </div>
                <QuestionFigure src={q.figure} baseFontPx={baseFontPx} mmPx={mmPx} />
                {isChoice(q.questionType) && (
                    <div style={{ marginTop: ptPx(2) }}>
                        <PreviewOptions options={q.options} settings={settings} baseFontPx={baseFontPx} mmPx={mmPx} widthPx={colW} />
                    </div>
                )}
                {(q.questionType === 'calculation' || q.questionType === 'short') && !teacher && settings.openQuestionLines > 0 && (
                    <AnswerBox label={q.questionType === 'calculation' ? '解題過程與答案' : '請作答於此'}
                        lines={settings.openQuestionLines} baseFontPx={baseFontPx} ptPx={ptPx} />
                )}
                {teacher && !answersAtEnd && <PreviewAnswer q={q} baseFontPx={baseFontPx} ptPx={ptPx} />}
            </div>
        );
    };
    const endAnswers = answersAtEnd && groups.length ? answerTable(groups) : null;
    const flowJSX = (
        <div style={{ width: colW, fontFamily, fontSize: baseFontPx, lineHeight: lineH, color: '#000' }}>
            {groups.length === 0 && <p style={{ color: '#bbb', margin: 0 }}>（請從左邊「選題目」勾選要排進考卷的題目）</p>}
            {groups.map((g, gi) => (
                <div key={gi}>
                    {g.title && (
                        <p data-qhead="1" style={{ fontWeight: 'bold', margin: `${gi > 0 ? ptPx(12) : 0}px 0 ${ptPx(4)}px` }}>{g.title}</p>
                    )}
                    {g.items.map((q, i) => renderQ(q, i, gi))}
                </div>
            ))}
            {endAnswers && (
                <div>
                    <div data-qblock="1" data-newpage="1">
                        <p style={{ fontWeight: 'bold', fontSize: ptPx(13), margin: `0 0 ${ptPx(6)}px` }}>參考答案</p>
                        <div style={{ display: 'grid', gridTemplateColumns: `repeat(${cols === 2 ? 4 : 5}, minmax(0, 1fr))`, rowGap: ptPx(4), columnGap: ptPx(8) }}>
                            {endAnswers.short.map(a => <span key={a.num}>{a.num}. {a.answer}</span>)}
                        </div>
                    </div>
                    {endAnswers.long.map(a => (
                        <div key={a.num} data-qblock="1" style={{ marginTop: ptPx(6), whiteSpace: 'pre-wrap' }}>
                            {a.num}. {a.answer}{a.steps && <div style={{ fontSize: baseFontPx * 0.9 }}>{a.steps}</div>}
                        </div>
                    ))}
                    {endAnswers.explained.length > 0 && (
                        <div>
                            <p data-qhead="1" style={{ fontWeight: 'bold', margin: `${ptPx(12)}px 0 ${ptPx(4)}px` }}>解析</p>
                            {endAnswers.explained.map((e, i) => (
                                <div key={e.num} data-qblock="1" data-first={i === 0 ? '1' : undefined}
                                     style={{ marginTop: ptPx(4), fontSize: baseFontPx * 0.92, whiteSpace: 'pre-wrap' }}>{e.num}. {e.text}</div>
                            ))}
                        </div>
                    )}
                </div>
            )}
        </div>
    );

    // ── 頁尾：備註、頁碼（印在下邊距裡，不佔題目區）──
    const footerOf = (p) => {
        const pn = settings.showPageNumber ? `第 ${p + 1} 頁／共 ${pageCount} 頁` : '';
        if (!pn && !settings.footerNote) return null;
        const align = settings.pageNumberAlign || 'center';
        const cell = (where) => [where === 'left' ? settings.footerNote : '', where === align ? pn : ''].filter(Boolean).join('　');
        return (
            <div style={{ position: 'absolute', left: mL, width: innerW, top: pageH - mB, height: mB,
                display: 'grid', gridTemplateColumns: '1fr auto 1fr', alignItems: 'center', columnGap: ptPx(8),
                fontFamily, fontSize: ptPx(9), color: '#888' }}>
                <span style={{ textAlign: 'left' }}>{cell('left')}</span>
                <span style={{ textAlign: 'center' }}>{cell('center')}</span>
                <span style={{ textAlign: 'right' }}>{cell('right')}</span>
            </div>
        );
    };

    const { headerH, starts } = layout;
    const cap = capOf(headerH);
    const measure = { position: 'fixed', top: 0, left: -100000, opacity: 0, pointerEvents: 'none' };

    return (
        <>
            {/* 畫面外量高度用（列印時藏起來） */}
            <div className="tt-measure" aria-hidden="true" style={measure}><div ref={headerRef}>{headerJSX}</div></div>
            <div className="tt-measure" aria-hidden="true" style={measure}><div ref={flowRef}>{flowJSX}</div></div>

            <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: print ? 0 : 16 }}>
                {Array.from({ length: pageCount }, (_, p) => {
                    const areaTop = mT + (p === 0 ? headerH : contH);
                    return (
                        <div key={p} className="tt-page" style={{
                            width: pageW, height: print ? pageH - 1 : pageH, background: 'white', position: 'relative',
                            overflow: 'hidden', flexShrink: 0,
                            boxShadow: print ? 'none' : '0 4px 24px rgba(0,0,0,0.18)',
                            breakAfter: print && p < pageCount - 1 ? 'page' : 'auto',
                        }}>
                            {p === 0 ? (
                                <div style={{ position: 'absolute', top: mT, left: mL }}>{headerJSX}</div>
                            ) : (
                                <div style={{ position: 'absolute', top: mT, left: mL, width: innerW, height: contH - ptPx(3),
                                    borderBottom: `${Math.max(0.6, scale * 0.8)}px solid #ddd`, fontFamily, fontSize: ptPx(8.5), color: '#aaa',
                                    display: 'flex', alignItems: 'flex-start' }}>
                                    {settings.examTitle || '測驗題目卷'}（續）
                                </div>
                            )}
                            {cols === 2 && (
                                <div style={{ position: 'absolute', left: mL + colW + gap / 2, top: areaTop, height: pageH - areaTop - mB,
                                    borderLeft: `${Math.max(0.6, scale * 0.8)}px solid #ddd` }} />
                            )}
                            {Array.from({ length: cols }, (_, c) => {
                                const slot = p * cols + c;
                                if (slot >= starts.length) return null;
                                const start = starts[slot];
                                const h = Math.min(cap(slot), (starts[slot + 1] ?? Infinity) - start);
                                if (h <= 0) return null;
                                // 每一頁（每一欄）都放整份考卷、往上移再裁切：選取複製時會整份複製好幾次（老師貼出來的考卷重複三次）。
                                // 只有第一欄可以選取、給讀螢幕軟體讀，全選複製就只有一份
                                return (
                                    <div key={c} aria-hidden={slot > 0 || undefined}
                                        style={{ position: 'absolute', top: areaTop, left: mL + c * (colW + gap), width: colW, height: h, overflow: 'hidden',
                                            userSelect: slot > 0 ? 'none' : undefined }}>
                                        <div style={{ transform: `translateY(${-start}px)` }}>{flowJSX}</div>
                                    </div>
                                );
                            })}
                            {footerOf(p)}
                        </div>
                    );
                })}
            </div>
        </>
    );
}

/** 編輯畫面右邊的預覽：自動縮放到預覽區的寬度（B4 橫式也看得到整頁） */
export function ExamPreview({ settings, selectedExams, onLayout, maxScale = 1, className = '' }) {
    const boxRef = useRef(null);
    const [boxW, setBoxW] = useState(0);
    useLayoutEffect(() => {
        const el = boxRef.current;
        if (!el) return;
        const update = () => setBoxW(el.clientWidth);
        update();
        const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(update) : null;
        ro?.observe(el);
        return () => ro?.disconnect();
    }, []);
    const [Wmm] = pageSizeMm(settings);
    const fit = boxW ? (boxW - 40) / (Wmm * PX_PER_MM) : 0.68;
    const scale = Math.max(0.3, Math.min(maxScale, fit));
    return (
        <div ref={boxRef} className={`h-full overflow-y-auto bg-[#C8C5BE] py-6 px-4 ${className}`}>
            <ExamPages settings={settings} selectedExams={selectedExams} scale={scale} onLayout={onLayout} />
        </div>
    );
}
