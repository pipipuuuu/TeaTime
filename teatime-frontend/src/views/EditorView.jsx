import React, { useEffect, useState, useCallback, useRef, useMemo } from 'react';
import { ExamService } from '../../services/api.js';
import {
    FileDown, RefreshCw, Loader, ChevronDown, ChevronUp, AlertCircle,
    AlignLeft, Type, Maximize2, Layout, FileText, CheckSquare, RotateCcw,
    Eye, Code2, ListOrdered, Award, Bookmark, BookmarkCheck, GripVertical,
    Calculator, X,
} from 'lucide-react';

// ── 常數 ─────────────────────────────────────────────────────────────────
const PAPER_SIZES = [
    { value: 'a4',       label: 'A4（210×297mm）' },
    { value: 'a3',       label: 'A3（297×420mm）' },
    { value: 'b5',       label: 'B5（176×250mm）' },
    { value: 'us-letter',label: 'Letter（216×279mm）' },
];
const FONTS = [
    { value: '"KaiTi", serif',              label: '標楷體' },
    { value: '"SimSun", serif',             label: '新細明體' },
    { value: '"Microsoft JhengHei", sans-serif', label: '微軟正黑體' },
    { value: '"Noto Serif CJK TC", serif',  label: 'Noto Serif TC（明體）' },
    { value: '"Noto Sans CJK TC", sans-serif', label: 'Noto Sans TC（黑體）' },
    { value: '"Arial", sans-serif',         label: 'Arial（英文）' },
];
const FONT_SIZES   = ['10pt','11pt','12pt','13pt','14pt','16pt'];
const LINE_SPACINGS = [
    { value: '1.0', label: '1.0（緊湊）' },
    { value: '1.2', label: '1.2（稍緊）' },
    { value: '1.5', label: '1.5（標準）' },
    { value: '2.0', label: '2.0（雙行距）' },
];
const NUMBERING_STYLES = [
    { value: '1.',  label: '阿拉伯數字　1. 2. 3.' },
    { value: '一、',label: '中文數字　一、二、三、' },
    { value: '(1)', label: '括號數字　(1)(2)(3)' },
];
const OPTION_STYLES = [
    { value: 'A.',  label: 'A. B. C. D.' },
    { value: 'A)',  label: 'A) B) C) D)' },
    { value: '(A)', label: '(A)(B)(C)(D)' },
    { value: '①',  label: '①②③④' },
];
const OPTION_COLUMNS = [
    { value: 1, label: '1 欄（每行一個）' },
    { value: 2, label: '2 欄（每行兩個）' },
    { value: 4, label: '4 欄（每行四個）' },
];
const QUESTION_SPACINGS = [
    { value: 6,  label: '緊湊（6pt）' },
    { value: 10, label: '標準（10pt）' },
    { value: 16, label: '寬鬆（16pt）' },
    { value: 24, label: '很寬（24pt）' },
];

const LS_KEY       = 'teatime_export_settings';
const TEMPLATE_KEY = 'teatime_templates';      // #1 範本

const OPEN_QUESTION_LINES = [
    { value: 0,  label: '無（緊湊）' },
    { value: 2,  label: '2 行' },
    { value: 4,  label: '4 行（標準）' },
    { value: 6,  label: '6 行（寬鬆）' },
    { value: 8,  label: '8 行（計算題）' },
];

const DEFAULT_SETTINGS = {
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
    autoSections: true,      // 自動依題型分節（一、單選題 / 二、多選題…）
    openQuestionLines: 4,    // 計算題 / 簡答題作答空間（行數）
    showPoints: false, pointsPerQuestion: 5,
    // #10 各題型獨立配分
    pointsPerType: { single: 5, multiple: 8, fill: 5, calculation: 15, short: 10 },
    showAnswerKey: false, footerNote: '',
    showPageNumber: false, pageNumberAlign: 'center',
};

// ── 共用工具函式 ──────────────────────────────────────────────────────────
function formatNumber(style, n) {
    if (style === '一、') {
        const cn = ['一','二','三','四','五','六','七','八','九','十',
            '十一','十二','十三','十四','十五','十六','十七','十八','十九','二十'];
        return (cn[n - 1] || n) + '、';
    }
    if (style === '(1)') return `(${n})`;
    return `${n}.`;
}

function formatOptLabel(style, index) {
    const letter = String.fromCharCode(65 + index);
    if (style === 'A)')  return `${letter})`;
    if (style === '(A)') return `(${letter})`;
    if (style === '①')  return ['①','②','③','④','⑤','⑥','⑦','⑧'][Math.min(index, 7)];
    return `${letter}.`;
}

/** 去除選項中已有的前綴（A. A) (A) ① 等） */
function stripOptLabel(text) {
    if (!text) return '';
    return text
        .replace(/^[①②③④⑤⑥⑦⑧]\s*/u, '')
        .replace(/^\([A-Za-z]\)\s*/, '')
        .replace(/^[A-Za-z][.)、]\s*/, '')
        .trim();
}

/**
 * 從 exam 物件提取題目內容。
 * 優先使用正規化欄位（stemText / optionsData 等），
 * 再回退至 content JSONB（向後相容舊資料）。
 */
function extractContent(exam) {
    const c = exam?.content || {};
    const type = exam?.questionType ?? c.type ?? 'single';
    return {
        type,
        stem:          exam?.stemText        ?? c.stem        ?? c.question ?? c['題幹'] ?? c['題目'] ?? '',
        options:       exam?.optionsData     ?? c.options     ?? c.choices  ?? c['選項'] ?? [],
        answer:        exam?.answerText      ?? c.answer      ?? c.correct_answer ?? c['答案'] ?? '',
        answers:       exam?.answersData     ?? c.answers     ?? [],
        explanation:   exam?.explanationText ?? c.explanation ?? c['解析']  ?? c['解說'] ?? '',
        solutionSteps: c.solution_steps ?? '',
        modelAnswer:   c.model_answer   ?? '',
        scoringPoints: c.scoring_points ?? [],
    };
}

function previewFont(font) {
    if (!font) return '"標楷體", serif';
    if (font.includes('KaiTi') || font.includes('楷'))  return '"標楷體", serif';
    if (font.includes('SimSun') || font.includes('明'))  return '"新細明體", "SimSun", serif';
    if (font.includes('Microsoft JhengHei') || font.includes('正黑'))
        return '"Microsoft JhengHei", "Noto Sans TC", sans-serif';
    if (font.includes('Noto Serif')) return '"Noto Serif CJK TC", serif';
    if (font.includes('Noto Sans'))  return '"Noto Sans CJK TC", sans-serif';
    if (font.includes('Arial'))      return 'Arial, sans-serif';
    return '"標楷體", serif';
}

const TYPE_LABELS = {
    single: '單選題', multiple: '多選題',
    fill: '填充題', calculation: '計算題', short: '簡答題',
};

function buildSectionTitle(s) {
    if (s.sectionTitle?.trim()) return s.sectionTitle.trim();
    let base = '第一部分：單選題';
    if (s.showPoints && s.pointsPerQuestion > 0) base += `（每題 ${s.pointsPerQuestion} 分）`;
    return base;
}

/** 根據題型回傳作答提示文字 */
function typeHint(type) {
    switch (type) {
        case 'multiple':    return '（多選）';
        case 'fill':        return '';
        case 'calculation': return '';
        case 'short':       return '';
        default:            return '';
    }
}

// ── Typst 代碼產生器 ───────────────────────────────────────────────────────
const TYPE_ORDER         = ['single', 'multiple', 'fill', 'calculation', 'short'];
const TYPE_SECTION_NAMES = {
    single:      '單選題',
    multiple:    '多選題',
    fill:        '填充題',
    calculation: '計算題',
    short:       '簡答題',
};
const CN_SECTION_NUMS = ['一', '二', '三', '四', '五'];

/** 依 TYPE_ORDER 分組，過濾空群組 */
function groupByType(exams) {
    return TYPE_ORDER
        .map(type => ({ type, items: exams.filter(e => (e.questionType ?? extractContent(e).type ?? 'single') === type) }))
        .filter(g => g.items.length > 0);
}

function buildQuestionsTypst(settings, exams) {
    if (exams.length === 0) {
        const sectionTitle = buildSectionTitle(settings);
        return `= ${sectionTitle}\n\n1. 請在此輸入題目。\n\n　　A. 選項甲\n　　B. 選項乙\n　　C. 選項丙\n　　D. 選項丁\n`;
    }

    const groups = settings.autoSections ? groupByType(exams) : [{ type: null, items: exams }];
    const multiSection = settings.autoSections && groups.length > 1;
    const lines  = [];
    let qNum     = settings.questionStartNumber || 1;

    groups.forEach((group, gIdx) => {
        // 節標題
        if (settings.autoSections && group.type) {
            const cn    = CN_SECTION_NUMS[gIdx] || (gIdx + 1).toString();
            const tName = TYPE_SECTION_NAMES[group.type] || group.type;
            const samplePoints = group.items[0]?.points;
            const ptStr = (settings.showPoints && samplePoints) ? `（每題 ${samplePoints} 分）` : '';
            lines.push(`= ${cn}、${tName}${ptStr}`);
        } else {
            lines.push(`= ${buildSectionTitle(settings)}`);
        }
        lines.push('');

        group.items.forEach(exam => {
            const { stem, options, type: cType } = extractContent(exam);
            const qType = exam.questionType ?? cType ?? 'single';
            const num   = formatNumber(settings.numberingStyle, qNum++);
            const label = qType !== 'single' ? `【${TYPE_SECTION_NAMES[qType] || qType}】` : '';

            if (qType === 'fill') {
                // 填充題：直接輸出含底線的題幹
                lines.push(`${num} ${stem || '（無題幹）'}`);
            } else {
                lines.push(`${num} ${label}${stem || '（無題幹）'}`);
            }
            lines.push('');

            if (qType === 'single' || qType === 'multiple') {
                if (Array.isArray(options)) {
                    options.forEach((opt, j) => {
                        const l = formatOptLabel(settings.optionStyle, j);
                        lines.push(`　　${l} ${stripOptLabel(opt)}`);
                    });
                }
            } else if (qType === 'calculation' || qType === 'short') {
                const n = settings.openQuestionLines || 4;
                if (n > 0) lines.push(`#v(${n * 1.6}em)`);
            }
            lines.push('');
        });

        if (multiSection && gIdx < groups.length - 1) lines.push('');
    });

    let block = lines.join('\n');

    // 解答頁
    if (settings.showAnswerKey) {
        block += '\n#pagebreak()\n\n= 解答與解析\n\n';
        let aNum = settings.questionStartNumber || 1;
        groups.forEach(group => {
            group.items.forEach(exam => {
                const { answer, answers, explanation, type: cType } = extractContent(exam);
                const qType = exam.questionType ?? cType ?? 'single';
                const num   = formatNumber(settings.numberingStyle, aNum++);
                const ans   = qType === 'multiple'
                    ? (answers?.join('、') || answer || '')
                    : (answer || '');
                if (ans) {
                    block += `${num} 答案：(${ans})`;
                    if (explanation) block += `　${explanation}`;
                    block += '\n\n';
                }
            });
        });
    }

    return block;
}

function generateTypstCode(settings, exams) {
    const marginStr = `(top: ${settings.marginTop}mm, bottom: ${settings.marginBottom}mm, left: ${settings.marginLeft}mm, right: ${settings.marginRight}mm)`;
    const paperStr  = settings.orientation === 'landscape'
        ? `flipped: "${settings.paper}"`
        : `paper: "${settings.paper}"`;

    const metaLine = [
        settings.subject && `科目：${settings.subject}`,
        settings.grade   && `年級：${settings.grade}`,
        settings.date    && `日期：${settings.date}`,
    ].filter(Boolean).join('　　　　');

    const infoFields = [
        settings.showClassName   && '班級：＿＿＿＿',
        settings.showSeatNo      && '座號：＿＿',
        settings.showStudentName && '姓名：＿＿＿＿＿＿',
        settings.showTotalScore  && '總分：＿＿＿＿',
    ].filter(Boolean).join('　　');

    const questionsBlock = buildQuestionsTypst(settings, exams);

    return `// TeaTime 自動生成排版 — 請視需要手動調整
#set page(
  ${paperStr},
  margin: ${marginStr}
)
#set text(
  font: (${settings.font}),
  size: ${settings.fontSize},
  lang: "zh"
)
#set par(leading: ${settings.lineSpacing}em, justify: false)

// ── 頁首 ──────────────────────────────────
#align(center)[
  ${settings.schoolName ? `#text(size: 14pt)[${settings.schoolName}]\n  #v(0.2em)\n  ` : ''}#text(size: 16pt, weight: "bold")[${settings.examTitle}]
  ${metaLine ? `#v(0.3em)\n  #text(size: 10pt)[${metaLine}]` : ''}
]
${settings.headerLine ? '#v(0.3em)\n#line(length: 100%, stroke: 0.5pt)' : ''}
${infoFields ? `#v(0.2em)\n#text(size: 10pt)[${infoFields}]` : ''}
#v(0.2em)
#line(length: 100%, stroke: 0.5pt)
#v(0.6em)

// ── 題目 ──────────────────────────────────
${questionsBlock}
${settings.footerNote ? `\n// ── 頁尾 ─────────────────────────────────\n#v(1fr)\n#align(center)[#text(size: 9pt, fill: gray)[${settings.footerNote}]]` : ''}
`;
}

// ── 預覽：各題型作答區渲染 ───────────────────────────────────────────────────
function PreviewOptions({ options, settings, baseFontPx, mmPx }) {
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

/** 填充題：在預覽中以底線顯示填空位置 */
function FillPreview({ stem, baseFontPx }) {
    // 將 ___ 替換為帶底線樣式的 span
    const parts = stem.split('___');
    return (
        <p style={{ margin: 0, fontSize: baseFontPx }}>
            {parts.map((part, i) => (
                <React.Fragment key={i}>
                    {part}
                    {i < parts.length - 1 && (
                        <span style={{
                            display: 'inline-block',
                            width: '4em',
                            borderBottom: '1px solid #555',
                            verticalAlign: 'bottom',
                            margin: '0 2px',
                        }} />
                    )}
                </React.Fragment>
            ))}
        </p>
    );
}

/** 計算/簡答題：顯示作答框 */
function AnswerBox({ label = '作答區', lines = 4, baseFontPx, ptPx }) {
    return (
        <div style={{
            marginTop: ptPx(4),
            border: '1px solid #ccc',
            borderRadius: 4,
            padding: `${ptPx(4)}px ${ptPx(6)}px`,
            minHeight: baseFontPx * lines * 1.6,
            color: '#bbb',
            fontSize: baseFontPx * 0.9,
        }}>
            {label}
        </div>
    );
}

// ── 預覽元件 ──────────────────────────────────────────────────────────────
function ExamPreview({ settings, selectedExams }) {
    // 縮放：A4 at 96dpi = 794×1123px；顯示縮至 68%
    const SCALE   = 0.68;
    const PAGE_W  = 794;
    const PAGE_H  = 1123;

    const mmPx = (mm) => mm * 3.7795 * SCALE;
    const ptPx = (pt) => pt * 1.3333 * SCALE;

    const baseFontPt = parseFloat(settings.fontSize) || 12;
    const baseFontPx = ptPx(baseFontPt);
    const fontFamily = previewFont(settings.font);
    const lineH      = parseFloat(settings.lineSpacing) || 1.5;
    const secTitle   = buildSectionTitle(settings);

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

    // num is assigned dynamically during grouped rendering (after type-grouping)
    // so that section-sequential numbering is correct
    const questions = selectedExams.map(exam => ({
        id:  exam.id,
        ...extractContent(exam),
        questionType: exam?.questionType ?? extractContent(exam).type ?? 'single',
    }));

    const HR = () => (
        <hr style={{ margin: `${ptPx(2)}px 0`, border: 'none', borderTop: `${SCALE}px solid #888` }} />
    );

    return (
        <div className="h-full overflow-y-auto bg-[#C8C5BE] flex justify-center py-6 px-4">
            {/* 紙張 */}
            <div style={{
                width:      PAGE_W * SCALE,
                minHeight:  PAGE_H * SCALE,
                background: 'white',
                boxShadow:  '0 4px 24px rgba(0,0,0,0.25)',
                paddingTop:    mmPx(settings.marginTop),
                paddingBottom: mmPx(settings.marginBottom),
                paddingLeft:   mmPx(settings.marginLeft),
                paddingRight:  mmPx(settings.marginRight),
                fontFamily,
                fontSize:   baseFontPx,
                lineHeight: lineH,
                boxSizing:  'border-box',
                position:   'relative',
                flexShrink: 0,
            }}>
                {/* 校名 */}
                {settings.schoolName && (
                    <p style={{ textAlign: 'center', fontSize: ptPx(14), margin: 0, lineHeight: 1.4 }}>
                        {settings.schoolName}
                    </p>
                )}
                {/* 標題 */}
                <p style={{ textAlign: 'center', fontWeight: 'bold', fontSize: ptPx(16), margin: `${ptPx(1)}px 0` }}>
                    {settings.examTitle || '測驗題目卷'}
                </p>
                {/* 科目 年級 日期 */}
                {metaItems.length > 0 && (
                    <p style={{ textAlign: 'center', fontSize: ptPx(10), margin: `${ptPx(1)}px 0` }}>
                        {metaItems.join('　　　　')}
                    </p>
                )}
                {/* 頁首分隔線 */}
                {settings.headerLine && <HR />}
                {/* 作答欄 */}
                {studentFields.length > 0 && (
                    <p style={{ fontSize: ptPx(10), margin: `${ptPx(2)}px 0` }}>
                        {studentFields.join('　　')}
                    </p>
                )}
                <HR />

                <div style={{ height: ptPx(4) }} />

                {/* 題目（依 autoSections 決定是否分節渲染） */}
                {questions.length === 0 ? (
                    <>
                        <p style={{ fontWeight: 'bold', fontSize: baseFontPx, margin: `0 0 ${ptPx(3)}px` }}>
                            {secTitle}
                        </p>
                        <p style={{ color: '#bbb', fontSize: baseFontPx }}>（請從左側選擇題目）</p>
                    </>
                ) : (() => {
                    // 決定渲染群組
                    const groups = settings.autoSections
                        ? TYPE_ORDER
                            .map(t => ({ type: t, items: questions.filter(q => (q.questionType ?? 'single') === t) }))
                            .filter(g => g.items.length > 0)
                        : [{ type: null, items: questions }];

                    let renderedNum = 0;
                    return groups.map((group, gIdx) => (
                        <div key={gIdx}>
                            {/* 節標題 */}
                            {settings.autoSections && group.type ? (
                                <p style={{ fontWeight: 'bold', fontSize: baseFontPx,
                                    margin: `${gIdx > 0 ? ptPx(10) : 0}px 0 ${ptPx(4)}px` }}>
                                    {CN_SECTION_NUMS[gIdx] || (gIdx + 1)}、{TYPE_SECTION_NAMES[group.type]}
                                    {settings.showPoints && group.items[0]?.points
                                        ? `（每題 ${group.items[0].points} 分）` : ''}
                                </p>
                            ) : (
                                <p style={{ fontWeight: 'bold', fontSize: baseFontPx, margin: `0 0 ${ptPx(3)}px` }}>
                                    {secTitle}
                                </p>
                            )}

                            {/* 題目 */}
                            {group.items.map((q, i) => {
                                renderedNum++;
                                const spacing = (gIdx > 0 || i > 0) ? ptPx(settings.questionSpacingPt || 10) : 0;
                                return (
                                    <div key={q.id} style={{ marginTop: spacing }}>
                                        <p style={{ margin: 0, fontSize: baseFontPx }}>
                                            <span style={{ userSelect: 'none' }}>
                                                {formatNumber(settings.numberingStyle, (settings.questionStartNumber || 1) + renderedNum - 1)}&nbsp;
                                            </span>
                                            {q.questionType && q.questionType !== 'single' && !settings.autoSections && (
                                                <span style={{
                                                    fontSize: baseFontPx * 0.82,
                                                    color: '#8299A8',
                                                    border: '1px solid #8299A8',
                                                    borderRadius: 3,
                                                    padding: '1px 4px',
                                                    marginRight: 4,
                                                    userSelect: 'none',
                                                }}>
                                                    {TYPE_LABELS[q.questionType]}
                                                </span>
                                            )}
                                            {q.stem
                                                ? (q.questionType === 'fill' ? null : q.stem)
                                                : <span style={{ color: '#ccc', fontStyle: 'italic' }}>（內容不完整）</span>
                                            }
                                        </p>

                                        {q.questionType === 'fill' && q.stem ? (
                                            <FillPreview stem={q.stem} baseFontPx={baseFontPx} />
                                        ) : (q.questionType === 'calculation' || q.questionType === 'short') ? (
                                            settings.openQuestionLines > 0 ? (
                                                <AnswerBox
                                                    label={q.questionType === 'calculation' ? '解題過程與答案' : '請作答於此'}
                                                    lines={settings.openQuestionLines}
                                                    baseFontPx={baseFontPx}
                                                    ptPx={ptPx}
                                                />
                                            ) : null
                                        ) : (
                                            <PreviewOptions
                                                options={q.options}
                                                settings={settings}
                                                baseFontPx={baseFontPx}
                                                mmPx={mmPx}
                                            />
                                        )}
                                    </div>
                                );
                            })}
                        </div>
                    ));
                })()}

                {/* 頁尾備註 */}
                {settings.footerNote && (
                    <p style={{ textAlign: 'center', color: '#888', fontSize: ptPx(9), marginTop: ptPx(24) }}>
                        {settings.footerNote}
                    </p>
                )}

                {/* 頁碼（預覽示意） */}
                {settings.showPageNumber && (
                    <p style={{
                        position: 'absolute', bottom: mmPx(8),
                        left: mmPx(settings.marginLeft), right: mmPx(settings.marginRight),
                        textAlign: settings.pageNumberAlign || 'center',
                        fontSize: ptPx(9), color: '#aaa', margin: 0,
                    }}>
                        第 1 頁
                    </p>
                )}
            </div>
        </div>
    );
}

// ── UI 元件 ───────────────────────────────────────────────────────────────
function Section({ title, icon: Icon, children, defaultOpen = true }) {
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

function FieldLabel({ children }) {
    return <label className="text-xs text-[#8299A8] font-sans block mb-1">{children}</label>;
}

function Select({ value, onChange, children, className = '' }) {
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

function InputRow({ label, children }) {
    return (
        <div className="flex items-center gap-2">
            <label className="text-xs text-[#8299A8] font-sans w-14 flex-shrink-0">{label}</label>
            {children}
        </div>
    );
}

function NumberInput({ value, onChange, min = 0, max = 100, unit = 'mm' }) {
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

function CheckRow({ checked, onChange, label, accent = 'accent-[#8299A8]', labelClass = '' }) {
    return (
        <label className={`flex items-center gap-2 text-xs font-sans cursor-pointer ${labelClass || 'text-[#5D5963]'}`}>
            <input type="checkbox" checked={checked} onChange={e => onChange(e.target.checked)} className={accent} />
            {label}
        </label>
    );
}

// ── 主元件 ────────────────────────────────────────────────────────────────
export default function EditorView({ initialExamIds = [] }) {
    const [settings, setSettings]             = useState(DEFAULT_SETTINGS);
    const [allExams, setAllExams]             = useState([]);
    // #2 用有序陣列取代 Set，以便支援拖拉排序
    const [questionOrder, setQuestionOrder]   = useState(initialExamIds);
    const [dragIdx, setDragIdx]               = useState(null);       // #2 拖拉索引
    const [typstCode, setTypstCode]           = useState('');
    const [compiling, setCompiling]           = useState(false);
    const [exportingDocx, setExportingDocx]   = useState(false);
    const [compileError, setCompileError]     = useState('');
    const [loadingExams, setLoadingExams]     = useState(true);
    const [rightTab, setRightTab]             = useState('preview');
    // #1 範本
    const [templates, setTemplates]           = useState(() => {
        try { return JSON.parse(localStorage.getItem(TEMPLATE_KEY) || '[]'); } catch { return []; }
    });
    const [templateName, setTemplateName]     = useState('');
    const [showTemplates, setShowTemplates]   = useState(false);
    const settingsLoaded = useRef(false);

    // ── localStorage 恢復 ──────────────────────────────────────────────
    useEffect(() => {
        try {
            const saved = localStorage.getItem(LS_KEY);
            if (saved) {
                const parsed = JSON.parse(saved);
                setSettings(prev => ({ ...DEFAULT_SETTINGS, ...prev, ...parsed }));
            }
        } catch {}
        settingsLoaded.current = true;
    }, []);

    // ── 接收 Sidebar「前往排版」同步事件 ──────────────────────────────
    useEffect(() => {
        const handler = () => {
            try {
                const saved = localStorage.getItem(LS_KEY);
                if (!saved) return;
                const parsed = JSON.parse(saved);
                setSettings(prev => ({ ...prev, ...parsed }));
            } catch {}
        };
        window.addEventListener('teatime:syncSettings', handler);
        return () => window.removeEventListener('teatime:syncSettings', handler);
    }, []);

    // ── localStorage 儲存（設定改變時）────────────────────────────────
    useEffect(() => {
        if (!settingsLoaded.current) return;
        try { localStorage.setItem(LS_KEY, JSON.stringify(settings)); } catch {}
    }, [settings]);

    // ── 載入題庫 ───────────────────────────────────────────────────────
    useEffect(() => {
        ExamService.getAllExams()
            .then(data => { setAllExams(data); setLoadingExams(false); })
            .catch(() => setLoadingExams(false));
    }, []);

    // #2 derived Set for fast O(1) lookup, ordered array for rendering
    const selectedIds   = useMemo(() => new Set(questionOrder), [questionOrder]);
    const selectedExams = useMemo(
        () => questionOrder.map(id => allExams.find(e => e.id === id)).filter(Boolean),
        [questionOrder, allExams]
    );

    const regenerate = useCallback(() => {
        setTypstCode(generateTypstCode(settings, selectedExams));
    }, [settings, selectedExams]);

    useEffect(() => { regenerate(); }, [settings, questionOrder, allExams]);

    const set = (key, val) => setSettings(prev => ({ ...prev, [key]: val }));

    const toggleExam = (id) => {
        setQuestionOrder(prev =>
            prev.includes(id) ? prev.filter(x => x !== id) : [...prev, id]
        );
    };

    // #1 範本：儲存 / 套用 / 刪除
    const saveTemplate = () => {
        const name = templateName.trim();
        if (!name) return;
        const updated = templates.filter(t => t.name !== name);
        updated.push({ name, settings });
        setTemplates(updated);
        localStorage.setItem(TEMPLATE_KEY, JSON.stringify(updated));
        setTemplateName('');
    };
    const loadTemplate = (name) => {
        const t = templates.find(t => t.name === name);
        if (t) setSettings({ ...DEFAULT_SETTINGS, ...t.settings });
    };
    const deleteTemplate = (name) => {
        const updated = templates.filter(t => t.name !== name);
        setTemplates(updated);
        localStorage.setItem(TEMPLATE_KEY, JSON.stringify(updated));
    };

    // #2 拖拉排序 handlers
    const handleDragStart = (i) => setDragIdx(i);
    const handleDragOver  = (e, i) => {
        e.preventDefault();
        if (dragIdx === null || dragIdx === i) return;
        setQuestionOrder(prev => {
            const arr = [...prev];
            const [item] = arr.splice(dragIdx, 1);
            arr.splice(i, 0, item);
            return arr;
        });
        setDragIdx(i);
    };
    const handleDragEnd = () => setDragIdx(null);

    // ── 匯出 Word ─────────────────────────────────────────────────────
    const handleExportDocx = async () => {
        setExportingDocx(true);
        setCompileError('');
        try {
            // When autoSections=true, sort by TYPE_ORDER so backend can group by consecutive type
            const sortedExams = settings.autoSections
                ? [...selectedExams].sort((a, b) => {
                    const ta = a.questionType ?? extractContent(a).type ?? 'single';
                    const tb = b.questionType ?? extractContent(b).type ?? 'single';
                    return TYPE_ORDER.indexOf(ta) - TYPE_ORDER.indexOf(tb);
                })
                : selectedExams;

            const questions = sortedExams.map(exam => {
                const { type, stem, options, answer, answers, explanation,
                        solutionSteps, modelAnswer, scoringPoints } = extractContent(exam);
                return { type, stem, options, answer, answers, explanation,
                         solutionSteps, modelAnswer, scoringPoints };
            });
            const blob = await ExamService.exportDocx({ settings, questions });
            const url  = URL.createObjectURL(blob);
            const a    = document.createElement('a');
            a.href     = url;
            a.download = `TeaTime_${settings.examTitle || '試卷'}.docx`;
            document.body.appendChild(a);
            a.click();
            document.body.removeChild(a);
            setTimeout(() => URL.revokeObjectURL(url), 1000);
        } catch (err) {
            setCompileError(err.message || 'Word 匯出失敗');
        } finally {
            setExportingDocx(false);
        }
    };

    // ── 編譯 PDF ──────────────────────────────────────────────────────
    const handleCompile = async () => {
        setCompiling(true);
        setCompileError('');
        try {
            const blob = await ExamService.compileTypst(typstCode);
            const url  = URL.createObjectURL(blob);
            const a    = document.createElement('a');
            a.href     = url;
            a.download = `TeaTime_${settings.examTitle || '試卷'}.pdf`;
            document.body.appendChild(a);
            a.click();
            document.body.removeChild(a);
            setTimeout(() => URL.revokeObjectURL(url), 1000);
        } catch (err) {
            setCompileError(err.message || 'PDF 編譯失敗，請確認 Typst 已安裝');
        } finally {
            setCompiling(false);
        }
    };

    // ── #17 鍵盤快捷鍵 ────────────────────────────────────────────────
    const handleCompileRef    = useRef(null);
    const handleExportDocxRef = useRef(null);
    useEffect(() => { handleCompileRef.current    = handleCompile; });
    useEffect(() => { handleExportDocxRef.current = handleExportDocx; });
    useEffect(() => {
        const handler = (e) => {
            const isCtrl = e.ctrlKey || e.metaKey;
            if (isCtrl && e.key === 'Enter')                       { e.preventDefault(); handleCompileRef.current?.(); }
            if (isCtrl && e.shiftKey && e.key.toLowerCase() === 'w') { e.preventDefault(); handleExportDocxRef.current?.(); }
        };
        document.addEventListener('keydown', handler);
        return () => document.removeEventListener('keydown', handler);
    }, []);

    // ── 不完整題目警告 ────────────────────────────────────────────────
    const incompleteCount = selectedExams.filter(e => !extractContent(e).stem).length;

    // ── #10 總分計算 ──────────────────────────────────────────────────
    const scoreBreakdown = useMemo(() => {
        const pts = settings.pointsPerType || DEFAULT_SETTINGS.pointsPerType;
        return TYPE_ORDER
            .map(type => {
                const count = selectedExams.filter(e => (e.questionType ?? extractContent(e).type ?? 'single') === type).length;
                if (count === 0) return null;
                const p = pts[type] ?? settings.pointsPerQuestion ?? 5;
                return { type, count, points: p, subtotal: count * p };
            })
            .filter(Boolean);
    }, [selectedExams, settings.pointsPerType, settings.pointsPerQuestion]);
    const totalScore = scoreBreakdown.reduce((s, b) => s + b.subtotal, 0);

    // ─────────────────────────────────────────────────────────────────────
    return (
        <div className="flex h-full gap-0 overflow-hidden">

            {/* ── 左側：設定面板（行動版：隱藏，桌機版：固定 320px）── */}
            <div className="hidden md:block w-72 lg:w-80 flex-shrink-0 bg-white border-r border-[#B3B0A6] overflow-y-auto p-4 space-y-3">
                <div className="flex items-center justify-between mb-1">
                    <h2 className="text-base font-bold text-[#5D5963]">排版設定</h2>
                    <div className="flex items-center gap-1">
                        {/* #1 範本 */}
                        <button
                            onClick={() => setShowTemplates(v => !v)}
                            title="範本管理"
                            className={`p-1.5 rounded transition-colors ${showTemplates ? 'text-[#8299A8] bg-[#8299A8]/10' : 'text-[#B3B0A6] hover:text-[#8299A8]'}`}
                        >
                            {templates.length > 0 ? <BookmarkCheck className="w-4 h-4" /> : <Bookmark className="w-4 h-4" />}
                        </button>
                        <button
                            onClick={() => setSettings(DEFAULT_SETTINGS)}
                            title="重設為預設值"
                            className="p-1.5 rounded text-[#B3B0A6] hover:text-[#5D5963] transition-colors"
                        >
                            <RotateCcw className="w-4 h-4" />
                        </button>
                    </div>
                </div>

                {/* #1 範本面板 */}
                {showTemplates && (
                    <div className="bg-[#F9F8F6] border border-[#E8E6E1] rounded-xl p-3 space-y-2 mb-1">
                        <p className="text-xs text-[#8299A8] font-sans font-medium">儲存目前設定為範本</p>
                        <div className="flex gap-1.5">
                            <input
                                className="flex-1 border border-[#B3B0A6] rounded-lg px-2 py-1 text-xs font-sans focus:outline-none focus:border-[#8299A8] bg-white"
                                placeholder="範本名稱（如：段考版型）"
                                value={templateName}
                                onChange={e => setTemplateName(e.target.value)}
                                onKeyDown={e => e.key === 'Enter' && saveTemplate()}
                            />
                            <button onClick={saveTemplate}
                                disabled={!templateName.trim()}
                                className="px-2.5 py-1 text-xs font-sans rounded-lg border border-[#8299A8] text-[#8299A8] hover:bg-[#8299A8] hover:text-white transition-colors disabled:opacity-40">
                                儲存
                            </button>
                        </div>
                        {templates.length > 0 && (
                            <div className="space-y-1">
                                <p className="text-xs text-[#B3B0A6] font-sans">已儲存範本</p>
                                {templates.map(t => (
                                    <div key={t.name} className="flex items-center gap-1">
                                        <button onClick={() => loadTemplate(t.name)}
                                            className="flex-1 text-left text-xs font-sans px-2 py-1 rounded-lg bg-white border border-[#E8E6E1] text-[#5D5963] hover:border-[#8299A8] hover:text-[#8299A8] transition-colors truncate">
                                            {t.name}
                                        </button>
                                        <button onClick={() => deleteTemplate(t.name)}
                                            className="p-1 text-[#C8C5BE] hover:text-[#BA8781] transition-colors flex-shrink-0">
                                            <X className="w-3 h-3" />
                                        </button>
                                    </div>
                                ))}
                            </div>
                        )}
                    </div>
                )}

                {/* 紙張與版面 */}
                <Section title="紙張與版面" icon={Maximize2}>
                    <div>
                        <FieldLabel>紙張大小</FieldLabel>
                        <Select value={settings.paper} onChange={v => set('paper', v)}>
                            {PAPER_SIZES.map(p => <option key={p.value} value={p.value}>{p.label}</option>)}
                        </Select>
                    </div>
                    <div className="flex gap-2">
                        {['portrait','landscape'].map(o => (
                            <button key={o} onClick={() => set('orientation', o)}
                                className={`flex-1 py-1.5 rounded text-xs font-sans border transition-colors ${
                                    settings.orientation === o
                                        ? 'bg-[#8299A8] text-white border-[#8299A8]'
                                        : 'bg-white text-[#5D5963] border-[#B3B0A6] hover:border-[#8299A8]'
                                }`}>
                                {o === 'portrait' ? '直向' : '橫向'}
                            </button>
                        ))}
                    </div>
                    <div className="grid grid-cols-2 gap-2">
                        <InputRow label="上邊距"><NumberInput value={settings.marginTop}    onChange={v => set('marginTop', v)}    min={5} max={50} /></InputRow>
                        <InputRow label="下邊距"><NumberInput value={settings.marginBottom} onChange={v => set('marginBottom', v)} min={5} max={50} /></InputRow>
                        <InputRow label="左邊距"><NumberInput value={settings.marginLeft}   onChange={v => set('marginLeft', v)}   min={5} max={50} /></InputRow>
                        <InputRow label="右邊距"><NumberInput value={settings.marginRight}  onChange={v => set('marginRight', v)}  min={5} max={50} /></InputRow>
                    </div>
                </Section>

                {/* 字型排版 */}
                <Section title="字型排版" icon={Type}>
                    <div>
                        <FieldLabel>字型</FieldLabel>
                        <Select value={settings.font} onChange={v => set('font', v)}>
                            {FONTS.map(f => <option key={f.value} value={f.value}>{f.label}</option>)}
                        </Select>
                    </div>
                    <div className="grid grid-cols-2 gap-2">
                        <div>
                            <FieldLabel>字級</FieldLabel>
                            <Select value={settings.fontSize} onChange={v => set('fontSize', v)}>
                                {FONT_SIZES.map(s => <option key={s} value={s}>{s}</option>)}
                            </Select>
                        </div>
                        <div>
                            <FieldLabel>行距</FieldLabel>
                            <Select value={settings.lineSpacing} onChange={v => set('lineSpacing', v)}>
                                {LINE_SPACINGS.map(l => <option key={l.value} value={l.value}>{l.label}</option>)}
                            </Select>
                        </div>
                    </div>
                </Section>

                {/* 頁首資訊 */}
                <Section title="頁首資訊" icon={Layout}>
                    <div>
                        <FieldLabel>學校名稱</FieldLabel>
                        <input className="w-full border border-[#B3B0A6] rounded px-2 py-1.5 text-xs font-sans focus:outline-none focus:border-[#8299A8] bg-white"
                            placeholder="例如：國立台北第一高中"
                            value={settings.schoolName} onChange={e => set('schoolName', e.target.value)} />
                    </div>
                    <div>
                        <FieldLabel>試卷標題</FieldLabel>
                        <input className="w-full border border-[#B3B0A6] rounded px-2 py-1.5 text-xs font-sans focus:outline-none focus:border-[#8299A8] bg-white"
                            placeholder="例如：第一次段考"
                            value={settings.examTitle} onChange={e => set('examTitle', e.target.value)} />
                    </div>
                    <div className="grid grid-cols-2 gap-2">
                        <div>
                            <FieldLabel>科目</FieldLabel>
                            <input className="w-full border border-[#B3B0A6] rounded px-2 py-1.5 text-xs font-sans focus:outline-none focus:border-[#8299A8] bg-white"
                                placeholder="國文" value={settings.subject} onChange={e => set('subject', e.target.value)} />
                        </div>
                        <div>
                            <FieldLabel>年級</FieldLabel>
                            <input className="w-full border border-[#B3B0A6] rounded px-2 py-1.5 text-xs font-sans focus:outline-none focus:border-[#8299A8] bg-white"
                                placeholder="國二" value={settings.grade} onChange={e => set('grade', e.target.value)} />
                        </div>
                    </div>
                    <div>
                        <FieldLabel>日期</FieldLabel>
                        <input type="date" className="w-full border border-[#B3B0A6] rounded px-2 py-1.5 text-xs font-sans focus:outline-none focus:border-[#8299A8] bg-white"
                            value={settings.date} onChange={e => set('date', e.target.value)} />
                    </div>
                    <CheckRow checked={settings.headerLine} onChange={v => set('headerLine', v)} label="顯示頁首分隔線" />
                </Section>

                {/* 題目格式 */}
                <Section title="題目格式" icon={ListOrdered} defaultOpen={true}>
                    <div className="grid grid-cols-2 gap-2">
                        <div>
                            <FieldLabel>題號格式</FieldLabel>
                            <Select value={settings.numberingStyle} onChange={v => set('numberingStyle', v)}>
                                {NUMBERING_STYLES.map(n => <option key={n.value} value={n.value}>{n.label}</option>)}
                            </Select>
                        </div>
                        <div>
                            <FieldLabel>起始題號</FieldLabel>
                            <input type="number" min={1} max={99}
                                className="w-full border border-[#B3B0A6] rounded px-2 py-1.5 text-xs font-sans focus:outline-none focus:border-[#8299A8] bg-white"
                                value={settings.questionStartNumber}
                                onChange={e => set('questionStartNumber', Number(e.target.value))} />
                        </div>
                    </div>
                    <div>
                        <FieldLabel>選項樣式</FieldLabel>
                        <div className="grid grid-cols-2 gap-1.5">
                            {OPTION_STYLES.map(o => (
                                <button key={o.value} onClick={() => set('optionStyle', o.value)}
                                    className={`py-1.5 px-2 rounded text-xs font-sans border transition-colors text-left ${
                                        settings.optionStyle === o.value
                                            ? 'bg-[#8299A8] text-white border-[#8299A8]'
                                            : 'bg-white text-[#5D5963] border-[#B3B0A6] hover:border-[#8299A8]'
                                    }`}>
                                    {o.label}
                                </button>
                            ))}
                        </div>
                    </div>
                    <div>
                        <FieldLabel>選項欄數</FieldLabel>
                        <div className="flex gap-1.5">
                            {OPTION_COLUMNS.map(c => (
                                <button key={c.value} onClick={() => set('optionColumns', c.value)}
                                    className={`flex-1 py-1.5 rounded text-xs font-sans border transition-colors ${
                                        settings.optionColumns === c.value
                                            ? 'bg-[#8299A8] text-white border-[#8299A8]'
                                            : 'bg-white text-[#5D5963] border-[#B3B0A6] hover:border-[#8299A8]'
                                    }`}>
                                    {c.value} 欄
                                </button>
                            ))}
                        </div>
                    </div>
                    <div className="grid grid-cols-2 gap-2">
                        <div>
                            <FieldLabel>選項縮排</FieldLabel>
                            <NumberInput value={settings.optionIndentMm} onChange={v => set('optionIndentMm', v)} min={0} max={30} />
                        </div>
                        <div>
                            <FieldLabel>題目間距</FieldLabel>
                            <Select value={settings.questionSpacingPt} onChange={v => set('questionSpacingPt', Number(v))}>
                                {QUESTION_SPACINGS.map(q => <option key={q.value} value={q.value}>{q.label}</option>)}
                            </Select>
                        </div>
                    </div>
                    <CheckRow
                        checked={settings.autoSections}
                        onChange={v => set('autoSections', v)}
                        label="自動依題型分節（一、單選題…）"
                        accent="accent-[#8299A8]"
                    />
                    {!settings.autoSections && (
                        <div>
                            <FieldLabel>自訂節標題（停用自動分節時有效）</FieldLabel>
                            <input className="w-full border border-[#B3B0A6] rounded px-2 py-1.5 text-xs font-sans focus:outline-none focus:border-[#8299A8] bg-white"
                                placeholder="第一部分：選擇題"
                                value={settings.sectionTitle} onChange={e => set('sectionTitle', e.target.value)} />
                        </div>
                    )}
                    <div>
                        <FieldLabel>開放題作答空間（計算題 / 簡答題）</FieldLabel>
                        <Select value={settings.openQuestionLines} onChange={v => set('openQuestionLines', Number(v))}>
                            {OPEN_QUESTION_LINES.map(o => (
                                <option key={o.value} value={o.value}>{o.label}</option>
                            ))}
                        </Select>
                    </div>
                </Section>

                {/* 評分設定 */}
                <Section title="評分設定" icon={Award} defaultOpen={false}>
                    <CheckRow checked={settings.showPoints} onChange={v => set('showPoints', v)}
                        label="顯示每題分數" />
                    {settings.showPoints && (
                        <div>
                            <FieldLabel>預設每題分數</FieldLabel>
                            <NumberInput value={settings.pointsPerQuestion}
                                onChange={v => set('pointsPerQuestion', v)} min={1} max={100} unit="分" />
                        </div>
                    )}
                    <CheckRow checked={settings.showTotalScore} onChange={v => set('showTotalScore', v)}
                        label="顯示總分欄（作答區）" />

                    {/* #10 總分計算器 */}
                    {selectedExams.length > 0 && (
                        <div className="mt-1 bg-[#F9F8F6] rounded-xl p-3 space-y-2">
                            <div className="flex items-center gap-1.5 mb-1">
                                <Calculator className="w-3.5 h-3.5 text-[#8299A8]" />
                                <span className="text-xs font-sans font-medium text-[#8299A8]">試卷總分計算</span>
                            </div>
                            {scoreBreakdown.map(b => {
                                const pts = settings.pointsPerType || DEFAULT_SETTINGS.pointsPerType;
                                return (
                                    <div key={b.type} className="flex items-center gap-2">
                                        <span className="text-xs text-[#5D5963] font-sans w-8 flex-shrink-0">
                                            {TYPE_SECTION_NAMES[b.type] || b.type}
                                        </span>
                                        <span className="text-xs text-[#B3B0A6] font-sans flex-shrink-0">
                                            {b.count}題×
                                        </span>
                                        <input
                                            type="number" min={1} max={100}
                                            className="w-12 border border-[#B3B0A6] rounded px-1.5 py-0.5 text-xs font-sans focus:outline-none focus:border-[#8299A8] bg-white text-center"
                                            value={pts[b.type] ?? settings.pointsPerQuestion ?? 5}
                                            onChange={e => set('pointsPerType', { ...pts, [b.type]: Number(e.target.value) })}
                                        />
                                        <span className="text-xs text-[#B3B0A6] font-sans flex-shrink-0">分</span>
                                        <span className="text-xs text-[#8299A8] font-sans ml-auto font-medium">
                                            = {b.count * (pts[b.type] ?? settings.pointsPerQuestion ?? 5)} 分
                                        </span>
                                    </div>
                                );
                            })}
                            <div className="border-t border-[#E8E6E1] pt-2 flex justify-between items-center">
                                <span className="text-xs text-[#B3B0A6] font-sans">合計</span>
                                <span className={`text-sm font-bold font-sans ${totalScore === 100 ? 'text-[#9CB39E]' : 'text-[#5D5963]'}`}>
                                    {totalScore} 分
                                    {totalScore === 100 && <span className="ml-1 text-xs font-normal">✓</span>}
                                </span>
                            </div>
                        </div>
                    )}
                </Section>

                {/* 作答欄位 */}
                <Section title="作答欄位與其他" icon={AlignLeft} defaultOpen={false}>
                    <CheckRow checked={settings.showClassName}   onChange={v => set('showClassName', v)}   label="班級欄" />
                    <CheckRow checked={settings.showSeatNo}      onChange={v => set('showSeatNo', v)}      label="座號欄" />
                    <CheckRow checked={settings.showStudentName} onChange={v => set('showStudentName', v)} label="姓名欄" />
                    <CheckRow checked={settings.showAnswerKey}   onChange={v => set('showAnswerKey', v)}
                        label="附解答（教師版）"
                        accent="accent-[#9CB39E]"
                        labelClass="text-[#9CB39E] font-medium" />
                    <div>
                        <FieldLabel>頁底備註</FieldLabel>
                        <input className="w-full border border-[#B3B0A6] rounded px-2 py-1.5 text-xs font-sans focus:outline-none focus:border-[#8299A8] bg-white"
                            placeholder="例如：本卷共 X 題，作答時間 45 分鐘"
                            value={settings.footerNote} onChange={e => set('footerNote', e.target.value)} />
                    </div>
                    <CheckRow checked={settings.showPageNumber} onChange={v => set('showPageNumber', v)} label="顯示頁碼（Word 版）" />
                    {settings.showPageNumber && (
                        <div>
                            <FieldLabel>頁碼位置</FieldLabel>
                            <div className="flex gap-1.5">
                                {[['left','靠左'],['center','置中'],['right','靠右']].map(([v,l]) => (
                                    <button key={v} onClick={() => set('pageNumberAlign', v)}
                                        className={`flex-1 py-1.5 rounded text-xs font-sans border transition-colors ${
                                            settings.pageNumberAlign === v
                                                ? 'bg-[#8299A8] text-white border-[#8299A8]'
                                                : 'bg-white text-[#5D5963] border-[#B3B0A6] hover:border-[#8299A8]'
                                        }`}>{l}</button>
                                ))}
                            </div>
                        </div>
                    )}
                </Section>

                {/* 選擇題目（依批次分組） */}
                <Section title={`選擇題目${selectedIds.size > 0 ? `（已選 ${selectedIds.size}）` : ''}`} icon={FileText} defaultOpen={true}>
                    {loadingExams ? (
                        <div className="flex items-center gap-2 text-xs text-[#B3B0A6] font-sans">
                            <Loader className="w-3.5 h-3.5 animate-spin" />載入題庫中...
                        </div>
                    ) : allExams.length === 0 ? (
                        <p className="text-xs text-[#B3B0A6] font-sans">題庫無資料，請先至「出題」上傳講義</p>
                    ) : (() => {
                        // 依 batchId 分組
                        const batchMap = new Map();
                        allExams.forEach(e => {
                            const key = e.batchId || '__legacy__';
                            if (!batchMap.has(key)) {
                                batchMap.set(key, {
                                    id: key, subject: e.subject, topic: e.topic,
                                    grade: e.grade, createdAt: e.createdAt,
                                    isLegacy: !e.batchId, exams: [],
                                });
                            }
                            batchMap.get(key).exams.push(e);
                        });
                        const batches = [...batchMap.values()].sort((a, b) =>
                            a.isLegacy && !b.isLegacy ? 1 : !a.isLegacy && b.isLegacy ? -1
                            : new Date(b.createdAt) - new Date(a.createdAt)
                        );
                        const fmtDate = d => {
                            try { return new Date(d).toLocaleDateString('zh-TW', { month: '2-digit', day: '2-digit' }); } catch { return ''; }
                        };

                        return (
                            <div className="space-y-2 max-h-72 overflow-y-auto pr-0.5">
                                {batches.map(batch => {
                                    const allSel  = batch.exams.every(e => selectedIds.has(e.id));
                                    const someSel = batch.exams.some(e => selectedIds.has(e.id));
                                    return (
                                        <div key={batch.id} className="border border-[#E8E6E1] rounded-lg overflow-hidden">
                                            {/* 批次標頭 */}
                                            <div className="flex items-center gap-2 px-2.5 py-1.5 bg-[#F4F4F1]">
                                                <input
                                                    type="checkbox"
                                                    className="accent-[#8299A8] cursor-pointer flex-shrink-0"
                                                    checked={allSel}
                                                    ref={el => { if (el) el.indeterminate = someSel && !allSel; }}
                                                    onChange={() => {
                                                        setQuestionOrder(prev => {
                                                            if (allSel) return prev.filter(id => !batch.exams.find(e => e.id === id));
                                                            const toAdd = batch.exams.map(e => e.id).filter(id => !prev.includes(id));
                                                            return [...prev, ...toAdd];
                                                        });
                                                    }}
                                                />
                                                <span className="text-xs font-sans text-[#5D5963] font-medium flex-1 truncate">
                                                    {batch.isLegacy ? '舊有資料' : `${batch.subject}・${batch.topic}`}
                                                </span>
                                                <span className="text-xs text-[#B3B0A6] font-sans flex-shrink-0">
                                                    {batch.isLegacy ? '' : fmtDate(batch.createdAt)}
                                                    {' '}{batch.exams.length}題
                                                </span>
                                            </div>
                                            {/* 題目列 */}
                                            <div className="divide-y divide-[#F4F4F1]">
                                                {batch.exams.map(exam => {
                                                    const { stem } = extractContent(exam);
                                                    const sel = selectedIds.has(exam.id);
                                                    return (
                                                        <label key={exam.id}
                                                            className={`flex items-center gap-2 px-2.5 py-1.5 cursor-pointer transition-colors ${sel ? 'bg-[#8299A8]/5' : 'hover:bg-[#FAFAF9]'}`}>
                                                            <input type="checkbox" checked={sel}
                                                                onChange={() => toggleExam(exam.id)}
                                                                className="accent-[#8299A8] flex-shrink-0" />
                                                            <span className="text-xs text-[#8299A8] flex-shrink-0">
                                                                {({ single:'單', multiple:'多', fill:'填', calculation:'算', short:'答' })[exam.questionType] || '單'}
                                                            </span>
                                                            <span className={`text-xs font-sans leading-snug flex-1 truncate ${sel ? 'text-[#5D5963]' : 'text-[#B3B0A6]'}`}>
                                                                {stem || exam.title}
                                                                {!stem && <span className="ml-1 text-amber-400">⚠</span>}
                                                            </span>
                                                        </label>
                                                    );
                                                })}
                                            </div>
                                        </div>
                                    );
                                })}
                            </div>
                        );
                    })()}

                    {/* #2 已選題目拖拉排序（autoSections=true 時依題型分組顯示，與預覽一致） */}
                    {selectedExams.length > 0 && (
                        <div className="mt-3 pt-3 border-t border-[#E8E6E1]">
                            <p className="text-xs text-[#B3B0A6] font-sans mb-2 flex items-center gap-1">
                                <GripVertical className="w-3 h-3" />
                                {settings.autoSections
                                    ? '已選順序（自動依題型分節）'
                                    : '已選順序（可拖拉排序）'}
                            </p>
                            <div className="space-y-1 max-h-40 overflow-y-auto pr-0.5">
                                {(settings.autoSections
                                    ? TYPE_ORDER.flatMap(t =>
                                        selectedExams.filter(e => (e.questionType ?? extractContent(e).type ?? 'single') === t))
                                    : selectedExams
                                ).map((exam, i) => {
                                    const { stem } = extractContent(exam);
                                    const origIdx = questionOrder.indexOf(exam.id);
                                    const isDragging = dragIdx === origIdx;
                                    return (
                                        <div key={exam.id}
                                            draggable={!settings.autoSections}
                                            onDragStart={() => !settings.autoSections && handleDragStart(origIdx)}
                                            onDragOver={e => !settings.autoSections && handleDragOver(e, origIdx)}
                                            onDragEnd={handleDragEnd}
                                            className={`flex items-center gap-2 px-2 py-1.5 rounded-lg border select-none transition-colors ${
                                                settings.autoSections
                                                    ? 'bg-white border-[#E8E6E1] cursor-default'
                                                    : isDragging
                                                    ? 'bg-[#8299A8]/10 border-[#8299A8]/30 opacity-70 cursor-grab active:cursor-grabbing'
                                                    : 'bg-white border-[#E8E6E1] hover:border-[#B3B0A6] cursor-grab active:cursor-grabbing'
                                            }`}
                                        >
                                            <GripVertical className={`w-3 h-3 flex-shrink-0 ${settings.autoSections ? 'text-[#E8E6E1]' : 'text-[#C8C5BE]'}`} />
                                            <span className="text-[10px] font-sans text-[#B3B0A6] flex-shrink-0 w-4">
                                                {i + 1}.
                                            </span>
                                            <span className="text-[10px] font-sans text-[#8299A8] flex-shrink-0">
                                                {({ single:'單', multiple:'多', fill:'填', calculation:'算', short:'答' })[exam.questionType] || '單'}
                                            </span>
                                            <span className="text-xs font-sans text-[#5D5963] flex-1 truncate">
                                                {stem || exam.title || '（無題幹）'}
                                            </span>
                                            <button
                                                onClick={() => toggleExam(exam.id)}
                                                className="text-[#C8C5BE] hover:text-[#BA8781] flex-shrink-0 transition-colors"
                                            >
                                                <X className="w-3 h-3" />
                                            </button>
                                        </div>
                                    );
                                })}
                            </div>
                        </div>
                    )}

                    {incompleteCount > 0 && selectedIds.size > 0 && (
                        <p className="text-xs text-amber-500 font-sans mt-2">⚠ {incompleteCount} 題資料不完整</p>
                    )}
                </Section>
            </div>

            {/* ── 右側：預覽 / 代碼 ────────────────────────────────────── */}
            <div className="flex-1 flex flex-col overflow-hidden">
                {/* 工具列 */}
                <div className="flex items-center justify-between px-4 py-2 bg-white border-b border-[#B3B0A6] gap-2 flex-shrink-0">
                    {/* 分頁 Tab */}
                    <div className="flex items-center gap-1 bg-[#F4F4F1] rounded-lg p-0.5">
                        <button onClick={() => setRightTab('preview')}
                            className={`flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-sans font-medium transition-colors ${
                                rightTab === 'preview'
                                    ? 'bg-white text-[#5D5963] shadow-sm'
                                    : 'text-[#B3B0A6] hover:text-[#5D5963]'
                            }`}>
                            <Eye className="w-3.5 h-3.5" />預覽
                        </button>
                        <button onClick={() => setRightTab('code')}
                            className={`flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-sans font-medium transition-colors ${
                                rightTab === 'code'
                                    ? 'bg-white text-[#5D5963] shadow-sm'
                                    : 'text-[#B3B0A6] hover:text-[#5D5963]'
                            }`}>
                            <Code2 className="w-3.5 h-3.5" />Typst 代碼
                        </button>
                    </div>

                    {/* 操作按鈕 */}
                    <div className="flex items-center gap-2">
                        {rightTab === 'code' && (
                            <button onClick={regenerate} title="依設定重新生成代碼"
                                className="flex items-center gap-1.5 text-xs font-sans px-3 py-1.5 rounded-lg border border-[#B3B0A6] text-[#8299A8] hover:border-[#8299A8] hover:text-[#5D5963] transition-colors">
                                <RefreshCw className="w-3.5 h-3.5" />重新生成
                            </button>
                        )}
                        <button onClick={handleExportDocx} disabled={exportingDocx}
                            title="下載 Word（Ctrl+Shift+W）"
                            className="flex items-center gap-1.5 text-xs font-sans px-3 py-1.5 rounded-lg border border-[#8299A8] text-[#8299A8] hover:bg-[#8299A8] hover:text-white transition-colors disabled:opacity-60">
                            {exportingDocx
                                ? <><Loader className="w-3.5 h-3.5 animate-spin" />匯出中...</>
                                : <><FileDown className="w-3.5 h-3.5" />下載 Word</>
                            }
                        </button>
                        <button onClick={handleCompile} disabled={compiling}
                            title="編譯下載 PDF（Ctrl+Enter）"
                            className="glow-btn-blue flex items-center gap-1.5 text-xs font-sans px-4 py-1.5 rounded-lg font-medium disabled:opacity-60">
                            {compiling
                                ? <><Loader className="w-3.5 h-3.5 animate-spin" />編譯中...</>
                                : <><FileDown className="w-3.5 h-3.5" />編譯下載 PDF</>
                            }
                        </button>
                    </div>
                </div>

                {/* 錯誤提示 */}
                {compileError && (
                    <div className="mx-4 mt-3 bg-red-50 border border-red-200 rounded-lg px-3 py-2 flex items-start gap-2 flex-shrink-0">
                        <AlertCircle className="w-4 h-4 text-red-500 flex-shrink-0 mt-0.5" />
                        <p className="text-red-600 text-xs font-sans">{compileError}</p>
                    </div>
                )}

                {/* 內容區 */}
                <div className="flex-1 overflow-hidden">
                    {rightTab === 'preview' ? (
                        <ExamPreview settings={settings} selectedExams={selectedExams} />
                    ) : (
                        <div className="flex flex-col h-full">
                            <div className="flex-1 p-4 overflow-hidden">
                                <textarea
                                    className="w-full h-full font-mono text-xs text-[#3D3B42] bg-[#FAFAF8] border border-[#E8E6E1] rounded-xl p-4 focus:outline-none focus:border-[#8299A8] resize-none leading-relaxed"
                                    value={typstCode}
                                    onChange={e => setTypstCode(e.target.value)}
                                    spellCheck={false}
                                />
                            </div>
                            <div className="px-4 pb-3 flex-shrink-0">
                                <p className="text-xs text-[#B3B0A6] font-sans">
                                    提示：需本機安裝 <code className="bg-[#F4F4F1] px-1 rounded">typst</code> 才能編譯 PDF。
                                    亦可複製至 <a href="https://typst.app" target="_blank" rel="noopener noreferrer"
                                        className="text-[#8299A8] underline">typst.app</a> 線上編譯。
                                </p>
                            </div>
                        </div>
                    )}
                </div>
            </div>
        </div>
    );
}
