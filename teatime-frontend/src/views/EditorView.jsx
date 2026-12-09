// ======================================================================
// 檔案：teatime-frontend/src/views/EditorView.jsx
// 這是什麼：考卷排版編輯器（System 1 原本的功能）：設定紙張、字型、題號樣式，預覽後匯出 Word／PDF／Typst。
// 這個檔案的區塊：
//   1. buildQuestionsTypst / generateTypstCode：把題目轉成 Typst 排版語言
//   2. PDFPreviewModal：列印預覽
//   3. EditorView：左邊設定、右邊即時預覽
// ======================================================================
import { useEffect, useState, useCallback, useRef, useMemo, Component } from 'react';
import { createPortal } from 'react-dom';
import { ExamService } from '../../services/api.js';
import { friendlyError } from '../errors.js';
import { confirmDialog } from '../../components/ConfirmDialog.jsx';
import {
    FileDown, RefreshCw, Loader, AlertCircle,
    Eye, Code2, ListOrdered, Award, Bookmark, BookmarkCheck, GripVertical,
    Calculator, X, RotateCcw, Check, Printer,
    Maximize2, Type, Layout, AlignLeft, FileText,
} from 'lucide-react';
import {
    DEFAULT_SETTINGS, LS_KEY, TEMPLATE_KEY,
    TYPE_ORDER, TYPE_SECTION_NAMES, CN_SECTION_NUMS,
    PAPER_SIZES, FONTS, FONT_SIZES, LINE_SPACINGS,
    NUMBERING_STYLES, OPTION_STYLES, OPTION_COLUMNS, QUESTION_SPACINGS, OPEN_QUESTION_LINES,
    formatNumber, formatOptLabel, stripOptLabel, extractContent,
    buildSectionTitle, groupByType, keepGroupsTogether, groupIntroAt, sectionKey,
    Section, FieldLabel, Select, InputRow, NumberInput, CheckRow,
    ExamPreview, ExamPrintContent,
} from '../../components/examLayoutShared.jsx';

// ── Typst 代碼產生器 ───────────────────────────────────────────────────────
// 題目文字放進 Typst 前先跳脫特殊符號：填充題的 ___ 在 Typst 是斜體記號，沒跳脫整份會編譯失敗；* # $ 等也一樣
const tx = (v) => String(v ?? '').replace(/[\\#$*_<>@`\[\]~]/g, ch => '\\' + ch);

// 讀圖出題的附圖 → Typst：圖片包在 SVG 裡直接寫進程式碼，複製到 typst.app 也看得到圖（需要 Typst 0.13 以上）
function typstFigure(src, w, h) {
    if (!src || !src.startsWith('data:image/')) return '';
    const W = w || 400, H = h || 300;   // 舊題目沒記大小：用 4:3 的框，圖會等比例縮在裡面
    const svg = `<svg xmlns='http://www.w3.org/2000/svg' xmlns:xlink='http://www.w3.org/1999/xlink' width='${W}' height='${H}' viewBox='0 0 ${W} ${H}'>`
        + `<image width='${W}' height='${H}' preserveAspectRatio='xMidYMid meet' xlink:href='${src}'/></svg>`;
    // 和預覽一樣：限制在 6.5 × 4.5 公分內、等比例（圖比較寬就限寬度，比較高就限高度）
    const size = (w && h && W / H > 65 / 45) ? 'width: 6.5cm' : 'height: 4.5cm';
    return `#pad(left: 2em, image(bytes("${svg}"), format: "svg", ${size}))`;
}

// ---- 1. 題目 → Typst 程式碼 ----
function buildQuestionsTypst(settings, exams) {
    if (exams.length === 0) {
        const sectionTitle = buildSectionTitle(settings);
        return `= ${sectionTitle}\n\n1. 請在此輸入題目。\n\n　　A. 選項甲\n　　B. 選項乙\n　　C. 選項丙\n　　D. 選項丁\n`;
    }

    const groups = settings.autoSections ? groupByType(exams) : [{ type: null, items: keepGroupsTogether(exams) }];
    const multiSection = settings.autoSections && groups.length > 1;
    const lines = [];
    let qNum = settings.questionStartNumber || 1;
    // 題組題材是 AI 寫的文字：Typst 的特殊符號（# * _ $ 等）要跳脫，才不會被當成排版指令
    const typstText = (t) => String(t).replace(/[\\#$*_`<>@[\]]/g, (c) => '\\' + c);

    groups.forEach((group, gIdx) => {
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

        group.items.forEach((exam, i) => {
            const { stem, options, type: cType, figure, figureW, figureH } = extractContent(exam);
            const qType = exam.questionType ?? cType ?? 'single';
            const intro = groupIntroAt(group.items, i, qNum);
            const num   = formatNumber(settings.numberingStyle, qNum++);
            const label = qType !== 'single' ? `【${TYPE_SECTION_NAMES[qType] || qType}】` : '';

            if (intro) {   // 題組：題材印在第一個小題前面（照出版社段考卷：題材＋「請回答第 3～4 題：」）
                lines.push(typstText(intro.text));
                lines.push('');
            }
            const qStart = lines.length;   // 從這裡開始是這一題（題材可能很長，不包進不能換頁的那塊）

            if (qType === 'fill') {
                lines.push(`${num} ${tx(stem) || '（無題幹）'}`);
            } else {
                lines.push(`${num} ${label}${tx(stem) || '（無題幹）'}`);
            }
            lines.push('');
            if (figure) { lines.push(typstFigure(figure, figureW, figureH)); lines.push(''); }

            if (qType === 'single' || qType === 'multiple') {
                if (Array.isArray(options)) {
                    options.forEach((opt, j) => {
                        const l = formatOptLabel(settings.optionStyle, j);
                        lines.push(`　　${l} ${tx(stripOptLabel(opt))}`);
                    });
                }
            }
            if (figure) {
                // 有附圖的題目：題目、圖、選項包成不能拆開的一塊，換頁時整題移到下一頁（不會字在上一頁、圖在下一頁）
                const body = lines.splice(qStart);
                lines.push('#block(breakable: false)[', ...body, ']');
            }
            if (qType === 'calculation' || qType === 'short') {
                const n = settings.openQuestionLines || 4;
                if (n > 0) lines.push(`#v(${n * 1.6}em)`);
            }
            lines.push('');
        });

        if (multiSection && gIdx < groups.length - 1) lines.push('');
    });

    let block = lines.join('\n');

    if (settings.showAnswerKey) {
        block += '\n#pagebreak()\n\n= 解答與解析\n\n';
        let aNum = settings.questionStartNumber || 1;
        groups.forEach(group => {
            group.items.forEach(exam => {
                const { answer, answers, explanation, type: cType, syllabusCode } = extractContent(exam);
                const qType = exam.questionType ?? cType ?? 'single';
                const num   = formatNumber(settings.numberingStyle, aNum++);
                const ans   = qType === 'multiple'
                    ? (answers?.join('、') || answer || '')
                    : (answer || '');
                if (ans) {
                    block += `${num} 答案：(${tx(ans)})`;
                    if (explanation) block += `　${tx(explanation)}`;
                    if (syllabusCode) block += `　（課綱 ${tx(syllabusCode)}）`;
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
  ${settings.schoolName ? `#text(size: 14pt)[${tx(settings.schoolName)}]\n  #v(0.2em)\n  ` : ''}#text(size: 16pt, weight: "bold")[${tx(settings.examTitle)}]
  ${metaLine ? `#v(0.3em)\n  #text(size: 10pt)[${tx(metaLine)}]` : ''}
]
${settings.headerLine ? '#v(0.3em)\n#line(length: 100%, stroke: 0.5pt)' : ''}
${infoFields ? `#v(0.2em)\n#text(size: 10pt)[${infoFields}]` : ''}
#v(0.2em)
#line(length: 100%, stroke: 0.5pt)
#v(0.6em)

// ── 題目 ──────────────────────────────────
${questionsBlock}
${settings.footerNote ? `\n// ── 頁尾 ─────────────────────────────────\n#v(1fr)\n#align(center)[#text(size: 9pt, fill: gray)[${tx(settings.footerNote)}]]` : ''}
`;
}

// ── Toast ─────────────────────────────────────────────────────────────────
function Toast({ msg }) {
    return (
        <div className="fixed bottom-6 left-1/2 -translate-x-1/2 z-50 flex items-center gap-2 px-4 py-2.5 rounded-xl shadow-lg text-sm font-sans bg-[#9CB39E] text-white">
            <Check className="w-4 h-4 flex-shrink-0" />
            {msg}
        </div>
    );
}

// ── 安全下載工具：bubbles:false 防止事件冒泡被其他監聽器誤判為路由導航 ────────
function triggerDownload(url, filename) {
    const a = document.createElement('a');
    a.href     = url;
    a.download = filename;
    a.style.display = 'none';
    document.body.appendChild(a);
    a.dispatchEvent(new MouseEvent('click', { bubbles: false, cancelable: true, view: window }));
    document.body.removeChild(a);
}

// ── 列印區塊 ErrorBoundary：避免 ExamPrintContent 渲染異常導致整頁崩潰 ────────
class PrintErrorBoundary extends Component {
    state = { hasError: false };
    static getDerivedStateFromError() { return { hasError: true }; }
    componentDidCatch(err) { console.warn('[PrintErrorBoundary]', err); }
    render() {
        if (this.state.hasError) return null; // 靜默失敗，不影響其餘頁面
        return this.props.children;
    }
}

// 紙張尺寸對應的寬度（用於 modal 預覽中的「頁面」容器）
const PAPER_WIDTH_MM = { a4: 210, a3: 297, b5: 176, 'us-letter': 216 };

// ── PDF 預覽 Modal ────────────────────────────────────────────────────────
// 使用 ExamPrintContent（含解析渲染邏輯）而非 ExamPreview，
// 這樣教師版的解答頁才能正確顯示。
// ---- 2. PDF 預覽視窗 ----
function PDFPreviewModal({ settings, selectedExams, compiling, onClose, onPrint, onCompile }) {
    const [mode, setMode] = useState(settings.showAnswerKey ? 'teacher' : 'student');
    const effSettings = mode === 'teacher'
        ? { ...settings, showAnswerKey: true }
        : { ...settings, showAnswerKey: false };

    const paperWidthMm = PAPER_WIDTH_MM[settings.paper] || 210;

    return (
        <div className="fixed inset-0 z-50 flex flex-col bg-[#1A1820]">
            {/* 頂部工具列 */}
            <div className="flex items-center justify-between px-5 py-3 bg-[#2A2830] border-b border-white/10 flex-shrink-0">
                <span className="text-white text-sm font-medium font-sans">PDF 預覽</span>
                <div className="flex items-center gap-3">
                    {/* 學生版 / 教師版 切換 */}
                    <div className="flex rounded-lg overflow-hidden border border-white/25 text-xs">
                        <button
                            onClick={() => setMode('student')}
                            className={`px-3 py-1.5 font-sans transition-colors ${
                                mode === 'student' ? 'bg-white text-[#2A2830] font-medium' : 'text-white/60 hover:text-white'
                            }`}
                        >學生版</button>
                        <div className="w-px bg-white/20" />
                        <button
                            onClick={() => setMode('teacher')}
                            className={`px-3 py-1.5 font-sans transition-colors ${
                                mode === 'teacher' ? 'bg-white text-[#2A2830] font-medium' : 'text-white/60 hover:text-white'
                            }`}
                        >教師版（含解析）</button>
                    </div>
                    {/* 列印 / 另存 PDF */}
                    <button
                        onClick={() => onPrint(mode)}
                        className="flex items-center gap-1.5 text-xs font-sans px-3 py-1.5 rounded-lg border border-white/30 text-white hover:bg-white/10 transition-colors"
                    >
                        <Printer className="w-3.5 h-3.5" />列印 / 另存 PDF
                    </button>
                    {/* Typst 編譯下載 */}
                    <button
                        onClick={onCompile}
                        disabled={compiling}
                        className="glow-btn-blue flex items-center gap-1.5 text-xs font-sans px-3 py-1.5 rounded-lg font-medium disabled:opacity-60"
                    >
                        {compiling
                            ? <><Loader className="w-3.5 h-3.5 animate-spin" />編譯中...</>
                            : <><FileDown className="w-3.5 h-3.5" />編譯下載 PDF</>
                        }
                    </button>
                    {/* 關閉 */}
                    <button onClick={onClose} title="關閉預覽"
                        className="p-1.5 rounded-lg text-white/60 hover:text-white hover:bg-white/10 transition-colors">
                        <X className="w-4 h-4" />
                    </button>
                </div>
            </div>

            {/* 預覽區域：ExamPrintContent（screenPadding=true）置於捲動容器中 */}
            <div className="flex-1 overflow-auto bg-[#C8C5BE] py-8 px-4">
                <div style={{
                    width: `${paperWidthMm}mm`,
                    margin: '0 auto',
                    background: 'white',
                    boxShadow: '0 4px 32px rgba(0,0,0,0.35)',
                }}>
                    <PrintErrorBoundary>
                        <ExamPrintContent
                            settings={effSettings}
                            selectedExams={selectedExams}
                            screenPadding={true}
                        />
                    </PrintErrorBoundary>
                </div>
            </div>
        </div>
    );
}

// ── 主元件 ────────────────────────────────────────────────────────────────
// ---- 3. 編輯器主畫面 ----
export default function EditorView({ initialExamIds = [] }) {
    const [settings, setSettings]             = useState(DEFAULT_SETTINGS);
    const [allExams, setAllExams]             = useState([]);
    const [questionOrder, setQuestionOrder]   = useState(initialExamIds);
    const [dragIdx, setDragIdx]               = useState(null);
    const [typstCode, setTypstCode]           = useState('');
    const [compiling, setCompiling]           = useState(false);
    const [exportingDocx, setExportingDocx]   = useState(false);
    const [compileError, setCompileError]     = useState('');
    const [loadingExams, setLoadingExams]     = useState(true);
    const [rightTab, setRightTab]             = useState('preview');
    const [templates, setTemplates]           = useState(() => {
        try { return JSON.parse(localStorage.getItem(TEMPLATE_KEY) || '[]'); } catch { return []; }
    });
    const [templateName, setTemplateName]     = useState('');
    const [showTemplates, setShowTemplates]   = useState(false);
    const [toast, setToast]                   = useState(null);
    const [printSettings, setPrintSettings]   = useState(null);   // null = 不列印，有值 = 列印用設定
    const [showPDFPreview, setShowPDFPreview] = useState(false);
    const settingsLoaded = useRef(false);

    const showToast = (msg, duration = 3000) => {
        setToast(msg);
        setTimeout(() => setToast(null), duration);
    };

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

    // ── 接收 Sidebar / TemplateEditorView 同步事件 ─────────────────────
    useEffect(() => {
        const handler = () => {
            try {
                const saved = localStorage.getItem(LS_KEY);
                if (!saved) return;
                const parsed = JSON.parse(saved);
                setSettings(prev => ({ ...prev, ...parsed }));
                showToast('已套用版型設定');
            } catch {}
        };
        window.addEventListener('teatime:syncSettings', handler);
        return () => window.removeEventListener('teatime:syncSettings', handler);
    }, []);

    // ── localStorage 儲存 ──────────────────────────────────────────────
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

    // ── 範本：儲存 / 套用 / 刪除 ──────────────────────────────────────
    const saveTemplate = async () => {
        const name = templateName.trim();
        if (!name) return;
        if (templates.some(t => t.name === name)) {
            if (!(await confirmDialog(`範本「${name}」已存在，要覆蓋嗎？`, { okText: '覆蓋' }))) return;
        }
        const updated = templates.filter(t => t.name !== name);
        updated.push({ name, settings });
        setTemplates(updated);
        localStorage.setItem(TEMPLATE_KEY, JSON.stringify(updated));
        setTemplateName('');
        showToast(`範本「${name}」已儲存`);
    };
    const loadTemplate = (name) => {
        const t = templates.find(t => t.name === name);
        if (t) {
            setSettings({ ...DEFAULT_SETTINGS, ...t.settings });
            showToast(`已套用範本「${name}」`);
        }
    };

    // ── 拖拉排序 ──────────────────────────────────────────────────────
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
    /** 依傳入的 exportSettings 匯出一份 docx 並觸發下載 */
    const _exportDocxWithSettings = async (exportSettings, filename) => {
        const together = keepGroupsTogether(selectedExams);   // 題組的小題排在一起，題材才能印在第一個小題前面
        const sortedExams = exportSettings.autoSections
            ? groupByType(together).flatMap(g => g.items)   // 和預覽一樣的大題順序（題組自己一個大題）
            : together;
        const questions = sortedExams.map(exam => {
            const { type, stem, options, answer, answers, explanation,
                    solutionSteps, modelAnswer, scoringPoints, groupId, groupContext, figure,
                    syllabusCode, syllabusText } = extractContent(exam);
            return { type, stem, options, answer, answers, explanation,
                     solutionSteps, modelAnswer, scoringPoints, groupId, groupContext, figure: figure || undefined,
                     syllabus: syllabusCode ? `${syllabusCode} ${syllabusText}`.trim() : undefined };
        });
        const blob = await ExamService.exportDocx({ settings: exportSettings, questions });
        const url  = URL.createObjectURL(blob);
        triggerDownload(url, filename);
        setTimeout(() => URL.revokeObjectURL(url), 1000);
    };

    /** 下載 Word：右上角選的是哪一版就下載哪一版（教師版含解答） */
    const handleExportDocx = async () => {
        setExportingDocx(true);
        setCompileError('');
        try {
            const title = settings.examTitle || '試卷';
            const teacher = !!settings.showAnswerKey;
            await _exportDocxWithSettings(
                { ...settings, showAnswerKey: teacher },
                `TeaTime_${title}_${teacher ? '教師版' : '學生版'}.docx`
            );
        } catch (err) {
            setCompileError(friendlyError(err, 'Word 匯出失敗'));
        } finally {
            setExportingDocx(false);
        }
    };

    // ── 列印 / 存 PDF（瀏覽器原生 print，WYSIWYG）────────────────────
    /**
     * 以傳入的 eff（有效設定）觸發列印。
     * 【設計說明】不使用 flushSync：
     *   flushSync 在 React 18 concurrent 模式下若於非同步回呼（setTimeout）內
     *   被呼叫，偶發與排程中的 render 衝突，導致整個元件樹崩潰（空白頁）。
     *   改以 setPrintSettings(eff) 觸發 React 正常 re-render，
     *   再由下方 useEffect 在 commit 後用 requestAnimationFrame 呼叫 window.print()。
     */
    const triggerPrint = useCallback((eff) => {
        const paperMap = { a4: 'A4', a3: 'A3', b5: 'B5', 'us-letter': 'letter' };
        const size   = paperMap[eff.paper] || 'A4';
        const orient = eff.orientation === 'landscape' ? 'landscape' : 'portrait';
        const { marginTop = 25, marginRight = 25, marginBottom = 25, marginLeft = 30 } = eff;
        const styleEl = document.createElement('style');
        styleEl.innerHTML = `
            @media print {
                @page { size: ${size} ${orient}; margin: ${marginTop}mm ${marginRight}mm ${marginBottom}mm ${marginLeft}mm; }
                body > *:not(#teatime-print-root) { display: none !important; }
                #teatime-print-root { display: block !important; }
            }
        `;
        document.head.appendChild(styleEl);
        const cleanup = () => {
            styleEl.remove();
            setPrintSettings(null);
            window.removeEventListener('afterprint', cleanup);
        };
        window.addEventListener('afterprint', cleanup);
        setPrintSettings(eff); // 觸發 re-render；useEffect 在 commit 後執行列印
    }, []);

    // 在 printSettings 被 commit 到 DOM 後，再用 rAF 等一幀讓瀏覽器完成 layout，
    // 再呼叫 window.print()，確保 ExamPrintContent 已完整渲染。
    useEffect(() => {
        if (!printSettings) return;
        const rafId = requestAnimationFrame(() => { window.print(); });
        return () => cancelAnimationFrame(rafId);
    }, [printSettings]);

    // ── 編譯 PDF ──────────────────────────────────────────────────────
    const handleCompile = async () => {
        setCompiling(true);
        setCompileError('');
        try {
            const blob = await ExamService.compileTypst(typstCode);
            const url  = URL.createObjectURL(blob);
            triggerDownload(url, `TeaTime_${settings.examTitle || '試卷'}.pdf`);
            setTimeout(() => URL.revokeObjectURL(url), 1000);
        } catch (err) {
            setCompileError(friendlyError(err, 'PDF 產生失敗，請稍後再試，或改用 Word 匯出。'));
        } finally {
            setCompiling(false);
        }
    };

    // ── 鍵盤快捷鍵 ────────────────────────────────────────────────────
    const handleCompileRef    = useRef(null);
    const handleExportDocxRef = useRef(null);
    useEffect(() => { handleCompileRef.current    = handleCompile; });
    useEffect(() => { handleExportDocxRef.current = handleExportDocx; });
    useEffect(() => {
        const handler = (e) => {
            const isCtrl = e.ctrlKey || e.metaKey;
            if (isCtrl && e.key === 'Enter')                         { e.preventDefault(); handleCompileRef.current?.(); }
            if (isCtrl && e.shiftKey && e.key.toLowerCase() === 'w') { e.preventDefault(); handleExportDocxRef.current?.(); }
        };
        document.addEventListener('keydown', handler);
        return () => document.removeEventListener('keydown', handler);
    }, []);

    const incompleteCount = selectedExams.filter(e => !extractContent(e).stem).length;

    // ── 總分計算 ──────────────────────────────────────────────────────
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

    return (
        <div className="flex h-full gap-0 overflow-hidden">
            {toast && <Toast msg={toast} />}

            {/* ── 左側：設定面板 ────────────────────────────────────── */}
            <div className="hidden md:block w-72 lg:w-80 flex-shrink-0 bg-white border-r border-[#B3B0A6] overflow-y-auto p-4 space-y-3">
                <div className="flex items-center justify-between mb-1">
                    <h2 className="text-base font-bold text-[#5D5963]">排版設定</h2>
                    <div className="flex items-center gap-1">
                        <button
                            onClick={() => setShowTemplates(v => !v)}
                            title="範本管理"
                            className={`p-1.5 rounded transition-colors ${showTemplates ? 'text-[#8299A8] bg-[#8299A8]/10' : 'text-[#B3B0A6] hover:text-[#8299A8]'}`}
                        >
                            {templates.length > 0 ? <BookmarkCheck className="w-4 h-4" /> : <Bookmark className="w-4 h-4" />}
                        </button>
                        <button
                            onClick={() => { setSettings(DEFAULT_SETTINGS); showToast('已重設為預設值'); }}
                            title="重設為預設值"
                            className="p-1.5 rounded text-[#B3B0A6] hover:text-[#5D5963] transition-colors"
                        >
                            <RotateCcw className="w-4 h-4" />
                        </button>
                    </div>
                </div>

                {/* 範本面板 */}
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
                    />
                    <CheckRow
                        checked={!!settings.twoColumnLayout}
                        onChange={v => set('twoColumnLayout', v)}
                        label="雙欄排版（列印時題目左右並排）"
                    />
                    {!settings.autoSections && (
                        <div>
                            <FieldLabel>自訂節標題</FieldLabel>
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
                    <CheckRow checked={settings.showPoints} onChange={v => set('showPoints', v)} label="顯示每題分數" />
                    {settings.showPoints && (
                        <div>
                            <FieldLabel>預設每題分數</FieldLabel>
                            <NumberInput value={settings.pointsPerQuestion}
                                onChange={v => set('pointsPerQuestion', v)} min={1} max={100} unit="分" />
                        </div>
                    )}
                    <CheckRow checked={settings.showTotalScore} onChange={v => set('showTotalScore', v)} label="顯示總分欄（作答區）" />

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
                                        <span className="text-xs text-[#B3B0A6] font-sans flex-shrink-0">{b.count}題×</span>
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
                        label="附解答（教師版）" accent="accent-[#9CB39E]" labelClass="text-[#9CB39E] font-medium" />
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

                {/* 選擇題目 */}
                <Section title={`選擇題目${selectedIds.size > 0 ? `（已選 ${selectedIds.size}）` : ''}`} icon={FileText} defaultOpen={true}>
                    {loadingExams ? (
                        <div className="flex items-center gap-2 text-xs text-[#B3B0A6] font-sans">
                            <Loader className="w-3.5 h-3.5 animate-spin" />載入題庫中...
                        </div>
                    ) : allExams.length === 0 ? (
                        <p className="text-xs text-[#B3B0A6] font-sans">題庫無資料，請先至「出題」上傳講義</p>
                    ) : (() => {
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
                                                                {sectionKey(exam) === 'group' ? '組' : (({ single:'單', multiple:'多', fill:'填', calculation:'算', short:'答' })[exam.questionType] || '單')}
                                                            </span>
                                                            <span className={`text-xs font-sans leading-snug flex-1 truncate ${sel ? 'text-[#5D5963]' : 'text-[#B3B0A6]'}`}>
                                                                {stem || exam.title}
                                                                {!stem && <span className="ml-1 text-amber-400">⚠</span>}
                                                            </span>
                                                            {exam.difficultyLevel > 0 && (
                                                                <span className="text-[10px] text-[#D4CFA8] flex-shrink-0 tracking-tighter leading-none">
                                                                    {'★'.repeat(exam.difficultyLevel)}
                                                                </span>
                                                            )}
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

                    {/* 已選題目拖拉排序 */}
                    {selectedExams.length > 0 && (
                        <div className="mt-3 pt-3 border-t border-[#E8E6E1]">
                            <p className="text-xs text-[#B3B0A6] font-sans mb-2 flex items-center gap-1">
                                <GripVertical className="w-3 h-3" />
                                {settings.autoSections ? '已選順序（自動依題型分節）' : '已選順序（可拖拉排序）'}
                            </p>
                            <div className="space-y-1 max-h-40 overflow-y-auto pr-0.5">
                                {(settings.autoSections
                                    ? groupByType(selectedExams).flatMap(g => g.items)
                                    : selectedExams
                                ).map((exam, i) => {
                                    const { stem } = extractContent(exam);
                                    const origIdx  = questionOrder.indexOf(exam.id);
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
                                                    ? 'bg-[#8299A8]/10 border-[#8299A8]/30 opacity-70 cursor-grab'
                                                    : 'bg-white border-[#E8E6E1] hover:border-[#B3B0A6] cursor-grab'
                                            }`}
                                        >
                                            <GripVertical className={`w-3 h-3 flex-shrink-0 ${settings.autoSections ? 'text-[#E8E6E1]' : 'text-[#C8C5BE]'}`} />
                                            <span className="text-[10px] font-sans text-[#B3B0A6] flex-shrink-0 w-4">{i + 1}.</span>
                                            <span className="text-[10px] font-sans text-[#8299A8] flex-shrink-0">
                                                {sectionKey(exam) === 'group' ? '組' : (({ single:'單', multiple:'多', fill:'填', calculation:'算', short:'答' })[exam.questionType] || '單')}
                                            </span>
                                            <span className="text-xs font-sans text-[#5D5963] flex-1 truncate">
                                                {stem || exam.title || '（無題幹）'}
                                            </span>
                                            <button onClick={() => toggleExam(exam.id)}
                                                className="text-[#C8C5BE] hover:text-[#BA8781] flex-shrink-0 transition-colors">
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
                <div className="flex items-center justify-between px-4 py-2 bg-white border-b border-[#B3B0A6] gap-2 flex-shrink-0">
                    <div className="flex items-center gap-1 bg-[#F4F4F1] rounded-lg p-0.5">
                        <button onClick={() => setRightTab('preview')}
                            className={`flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-sans font-medium transition-colors ${
                                rightTab === 'preview' ? 'bg-white text-[#5D5963] shadow-sm' : 'text-[#B3B0A6] hover:text-[#5D5963]'
                            }`}>
                            <Eye className="w-3.5 h-3.5" />預覽
                        </button>
                        <button onClick={() => setRightTab('code')}
                            className={`flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-sans font-medium transition-colors ${
                                rightTab === 'code' ? 'bg-white text-[#5D5963] shadow-sm' : 'text-[#B3B0A6] hover:text-[#5D5963]'
                            }`}>
                            <Code2 className="w-3.5 h-3.5" />Typst 代碼
                        </button>
                    </div>

                    <div className="flex items-center gap-2">
                        {rightTab === 'code' && (
                            <button onClick={regenerate} title="依設定重新生成代碼"
                                className="flex items-center gap-1.5 text-xs font-sans px-3 py-1.5 rounded-lg border border-[#B3B0A6] text-[#8299A8] hover:border-[#8299A8] hover:text-[#5D5963] transition-colors">
                                <RefreshCw className="w-3.5 h-3.5" />重新生成
                            </button>
                        )}
                        {/* 學生版／教師版：預覽、Word、PDF 都照這裡（和左邊「附解答（教師版）」是同一個設定） */}
                        <div className="flex items-center bg-[#F4F4F1] rounded-lg p-0.5" role="group" aria-label="試卷版本">
                            <button onClick={() => set('showAnswerKey', false)}
                                className={`text-xs font-sans font-medium px-3 py-1.5 rounded-md transition-colors ${
                                    !settings.showAnswerKey ? 'bg-white text-[#5D5963] shadow-sm' : 'text-[#B3B0A6] hover:text-[#5D5963]'
                                }`}>
                                學生版
                            </button>
                            <button onClick={() => set('showAnswerKey', true)}
                                className={`text-xs font-sans font-medium px-3 py-1.5 rounded-md transition-colors ${
                                    settings.showAnswerKey ? 'bg-[#9CB39E] text-white shadow-sm' : 'text-[#B3B0A6] hover:text-[#5D5963]'
                                }`}>
                                教師版（含解答）
                            </button>
                        </div>
                        {/* Word：下載上面選的那一版 */}
                        <button onClick={handleExportDocx} disabled={exportingDocx}
                            title={`下載${settings.showAnswerKey ? '教師版（含解答）' : '學生版'} Word（Ctrl+Shift+W）`}
                            className="flex items-center gap-1.5 text-xs font-sans px-3 py-1.5 rounded-lg border border-[#8299A8] text-[#8299A8] hover:bg-[#8299A8] hover:text-white transition-colors disabled:opacity-60">
                            {exportingDocx
                                ? <><Loader className="w-3.5 h-3.5 animate-spin" />匯出中...</>
                                : <><FileDown className="w-3.5 h-3.5" />下載 Word（{settings.showAnswerKey ? '教師版' : '學生版'}）</>
                            }
                        </button>
                        {/* PDF 預覽與列印 */}
                        <button onClick={() => setShowPDFPreview(true)}
                            title="預覽後列印或下載 PDF"
                            className="flex items-center gap-1.5 text-xs font-sans px-3 py-1.5 rounded-lg border border-[#8299A8] text-[#8299A8] hover:bg-[#8299A8] hover:text-white transition-colors">
                            <Printer className="w-3.5 h-3.5" />PDF 預覽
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

                {compileError && (
                    <div className="mx-4 mt-3 bg-red-50 border border-red-200 rounded-lg px-3 py-2 flex items-start gap-2 flex-shrink-0">
                        <AlertCircle className="w-4 h-4 text-red-500 flex-shrink-0 mt-0.5" />
                        <p className="text-red-600 text-xs font-sans">{compileError}</p>
                    </div>
                )}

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
                                    提示：請先於電腦下載 <a href="https://github.com/typst/typst/releases" target="_blank" rel="noopener noreferrer"
                                        className="text-[#8299A8] underline">typst</a> 才能編譯 PDF，題目附的圖片也才看得到喔。
                                    亦可複製至 <a href="https://typst.app" target="_blank" rel="noopener noreferrer"
                                        className="text-[#8299A8] underline">typst.app</a> 線上編譯。
                                </p>
                            </div>
                        </div>
                    )}
                </div>
            </div>

            {/* ── PDF 預覽 Modal ── */}
            {showPDFPreview && (
                <PDFPreviewModal
                    settings={settings}
                    selectedExams={selectedExams}
                    compiling={compiling}
                    onClose={() => setShowPDFPreview(false)}
                    onPrint={(mode) => {
                        setShowPDFPreview(false);
                        const eff = mode === 'teacher'
                            ? { ...settings, showAnswerKey: true }
                            : { ...settings, showAnswerKey: false };
                        triggerPrint(eff); // useEffect 會在 commit 後觸發列印，不需要 setTimeout
                    }}
                    onCompile={handleCompile}
                />
            )}

            {/* ── 列印用：portal 掛到 <body>，@media print 時才顯示 ── */}
            {/* 始終保持 ExamPrintContent 在 DOM 中（避免 flushSync 掛載新元件導致列印空白），
                PrintErrorBoundary 防止題目資料異常時崩潰整頁。 */}
            {createPortal(
                <div id="teatime-print-root" style={{ display: 'none', background: 'white' }}>
                    <PrintErrorBoundary>
                        <ExamPrintContent
                            settings={printSettings ?? settings}
                            selectedExams={selectedExams}
                        />
                    </PrintErrorBoundary>
                </div>,
                document.body
            )}
        </div>
    );
}
