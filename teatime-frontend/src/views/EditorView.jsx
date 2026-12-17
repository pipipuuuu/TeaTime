// ======================================================================
// 檔案：teatime-frontend/src/views/EditorView.jsx
// 這是什麼：考卷排版（選題目、調版面、預覽、匯出 Word／PDF）。以前的「版型設定」頁和側欄的「匯出設定」都併進來了。
// 這個檔案的區塊：
//   1. QuestionPicker：左邊「選題目」分頁（從題庫勾題目、排順序）
//   2. PDFPreviewModal：PDF 預覽（和列印出來一模一樣，因為用同一個分頁引擎）
//   3. EditorView：左邊兩個分頁（選題目／版面）、右邊預覽或 Typst 程式碼、上面的匯出按鈕
// 匯出有三種，換頁規則都一樣：整題不拆開、大題標題和第一題放同一頁：
//   - 列印／存 PDF：瀏覽器列印分好頁的預覽（最準，看到什麼印什麼）
//   - 下載 PDF：後端用 Typst 排（文字可以選取、檔案小）
//   - 下載 Word：後端產生 .docx，老師還可以自己再改
// ======================================================================
import { useEffect, useState, useCallback, useRef, useMemo, Component } from 'react';
import { createPortal } from 'react-dom';
import { ExamService } from '../../services/api.js';
import { friendlyError } from '../errors.js';
import { confirmDialog } from '../../components/ConfirmDialog.jsx';
import {
    FileDown, RefreshCw, Loader, AlertCircle, Eye, Code2, GripVertical,
    X, RotateCcw, Check, Printer, FileText, SlidersHorizontal, Info,
} from 'lucide-react';
import {
    DEFAULT_SETTINGS, LS_KEY, TEMPLATE_KEY, SAMPLE_EXAMS, pageSizeMm,
    extractContent, groupByType, keepGroupsTogether, sectionKey, generateTypstCode, isScience,
    ExamPreview, ExamPages,
} from '../../components/examLayoutShared.jsx';
import LayoutPanel from './editor/LayoutPanel.jsx';

function Toast({ msg }) {
    return (
        <div className="fixed bottom-6 left-1/2 -translate-x-1/2 z-50 flex items-center gap-2 px-4 py-2.5 rounded-xl shadow-lg text-sm font-sans bg-[#9CB39E] text-white">
            <Check className="w-4 h-4 flex-shrink-0" />{msg}
        </div>
    );
}

// 下載檔案：bubbles:false 防止事件冒泡被其他監聽器誤判為路由導航
function triggerDownload(url, filename) {
    const a = document.createElement('a');
    a.href = url; a.download = filename; a.style.display = 'none';
    document.body.appendChild(a);
    a.dispatchEvent(new MouseEvent('click', { bubbles: false, cancelable: true, view: window }));
    document.body.removeChild(a);
}

// 題目資料有問題時不要讓整頁變白
class PrintErrorBoundary extends Component {
    state = { hasError: false };
    static getDerivedStateFromError() { return { hasError: true }; }
    componentDidCatch(err) { console.warn('[排版預覽]', err); }
    render() {
        if (this.state.hasError) return <p className="p-6 text-sm text-[#BA8781] font-sans">預覽畫不出來：有題目的資料格式不對。請到題庫打開那題重新存一次，或先取消勾選它。</p>;
        return this.props.children;
    }
}

const TYPE_SHORT = { single: '單', multiple: '多', fill: '填', calculation: '算', short: '答' };
const typeShort = (exam) => sectionKey(exam) === 'group' ? '組' : (TYPE_SHORT[exam.questionType] || '單');

// ---- 1. 選題目 ----
function QuestionPicker({ allExams, loadingExams, selectedIds, selectedExams, questionOrder, setQuestionOrder, autoSections }) {
    const [dragIdx, setDragIdx] = useState(null);
    const [query, setQuery] = useState('');
    const toggle = (id) => setQuestionOrder(prev => prev.includes(id) ? prev.filter(x => x !== id) : [...prev, id]);

    const batches = useMemo(() => {
        const map = new Map();
        allExams.forEach(e => {
            const key = e.batchId || '__legacy__';
            if (!map.has(key)) map.set(key, { id: key, subject: e.subject, topic: e.topic, createdAt: e.createdAt, isLegacy: !e.batchId, exams: [] });
            map.get(key).exams.push(e);
        });
        return [...map.values()].sort((a, b) => a.isLegacy !== b.isLegacy ? (a.isLegacy ? 1 : -1) : new Date(b.createdAt) - new Date(a.createdAt));
    }, [allExams]);
    const q = query.trim();
    const shown = q ? batches.map(b => ({ ...b, exams: b.exams.filter(e => `${b.subject}${b.topic}${extractContent(e).stem}`.includes(q)) })).filter(b => b.exams.length) : batches;
    const fmtDate = d => { try { return new Date(d).toLocaleDateString('zh-TW', { month: '2-digit', day: '2-digit' }); } catch { return ''; } };

    const onDragOver = (e, i) => {
        e.preventDefault();
        if (dragIdx === null || dragIdx === i) return;
        setQuestionOrder(prev => { const arr = [...prev]; const [item] = arr.splice(dragIdx, 1); arr.splice(i, 0, item); return arr; });
        setDragIdx(i);
    };
    const ordered = autoSections ? groupByType(selectedExams).flatMap(g => g.items) : keepGroupsTogether(selectedExams);
    const incomplete = selectedExams.filter(e => !extractContent(e).stem).length;

    if (loadingExams) return <div className="flex items-center gap-2 text-xs text-[#B3B0A6] font-sans"><Loader className="w-3.5 h-3.5 animate-spin" />載入題庫中…</div>;
    if (!allExams.length) return <p className="text-xs text-[#B3B0A6] font-sans">題庫還沒有題目：先到「智能出題」出題，存進題庫後就能在這裡排成考卷。</p>;

    return (
        <div className="space-y-3">
            <input className="w-full border border-[#B3B0A6] rounded-lg px-2.5 py-1.5 text-xs font-sans focus:outline-none focus:border-[#8299A8] bg-white"
                placeholder="搜尋題目、科目、單元…" value={query} onChange={e => setQuery(e.target.value)} />
            <div className="space-y-2">
                {shown.map(batch => {
                    const allSel = batch.exams.every(e => selectedIds.has(e.id));
                    const someSel = batch.exams.some(e => selectedIds.has(e.id));
                    return (
                        <div key={batch.id} className="border border-[#E8E6E1] rounded-lg overflow-hidden">
                            <label className="flex items-center gap-2 px-2.5 py-1.5 bg-[#F4F4F1] cursor-pointer">
                                <input type="checkbox" className="accent-[#8299A8] flex-shrink-0" checked={allSel}
                                    ref={el => { if (el) el.indeterminate = someSel && !allSel; }}
                                    onChange={() => setQuestionOrder(prev => allSel
                                        ? prev.filter(id => !batch.exams.some(e => e.id === id))
                                        : [...prev, ...batch.exams.map(e => e.id).filter(id => !prev.includes(id))])} />
                                <span className="text-xs font-sans text-[#5D5963] font-medium flex-1 truncate">
                                    {batch.isLegacy ? '舊有資料' : `${batch.subject}・${batch.topic}`}
                                </span>
                                <span className="text-[12.5px] text-[#B3B0A6] font-sans flex-shrink-0">{batch.isLegacy ? '' : fmtDate(batch.createdAt)} {batch.exams.length} 題</span>
                            </label>
                            <div className="divide-y divide-[#F4F4F1]">
                                {batch.exams.map(exam => {
                                    const { stem } = extractContent(exam);
                                    const sel = selectedIds.has(exam.id);
                                    return (
                                        <label key={exam.id} className={`flex items-center gap-2 px-2.5 py-1.5 cursor-pointer transition-colors ${sel ? 'bg-[#8299A8]/5' : 'hover:bg-[#FAFAF9]'}`}>
                                            <input type="checkbox" checked={sel} onChange={() => toggle(exam.id)} className="accent-[#8299A8] flex-shrink-0" />
                                            <span className="text-xs text-[#8299A8] flex-shrink-0">{typeShort(exam)}</span>
                                            <span className={`text-xs font-sans leading-snug flex-1 truncate ${sel ? 'text-[#5D5963]' : 'text-[#8A8790]'}`} title={stem}>
                                                {stem || exam.title}{!stem && <span className="ml-1 text-amber-500">⚠</span>}
                                            </span>
                                        </label>
                                    );
                                })}
                            </div>
                        </div>
                    );
                })}
                {!shown.length && <p className="text-xs text-[#B3B0A6] font-sans">找不到「{q}」</p>}
            </div>

            {selectedExams.length > 0 && (
                <div className="pt-3 border-t border-[#E8E6E1]">
                    <div className="flex items-center justify-between mb-1.5">
                        <p className="text-xs text-[#8A8790] font-sans flex items-center gap-1">
                            <GripVertical className="w-3 h-3" />{autoSections ? '考卷順序（依題型自動分大題）' : '考卷順序（拖拉調整）'}
                        </p>
                        <button onClick={() => setQuestionOrder([])} className="text-[12.5px] text-[#B3B0A6] hover:text-[#BA8781] font-sans">全部取消</button>
                    </div>
                    {autoSections && <p className="text-[12.5px] text-[#B3B0A6] font-sans mb-1.5">想自己排順序：到「版面」取消「依題型自動分大題」。</p>}
                    <div className="space-y-1">
                        {ordered.map((exam, i) => {
                            const { stem } = extractContent(exam);
                            const origIdx = questionOrder.indexOf(exam.id);
                            return (
                                <div key={exam.id} draggable={!autoSections}
                                    onDragStart={() => !autoSections && setDragIdx(origIdx)}
                                    onDragOver={e => !autoSections && onDragOver(e, origIdx)}
                                    onDragEnd={() => setDragIdx(null)}
                                    className={`flex items-center gap-2 px-2 py-1.5 rounded-lg border select-none transition-colors ${autoSections
                                        ? 'bg-white border-[#E8E6E1]' : dragIdx === origIdx ? 'bg-[#8299A8]/10 border-[#8299A8]/30 opacity-70 cursor-grab'
                                            : 'bg-white border-[#E8E6E1] hover:border-[#B3B0A6] cursor-grab'}`}>
                                    {!autoSections && <GripVertical className="w-3 h-3 flex-shrink-0 text-[#C8C5BE]" />}
                                    <span className="text-[12.5px] font-sans text-[#B3B0A6] flex-shrink-0 w-5 text-right">{i + 1}.</span>
                                    <span className="text-[12.5px] font-sans text-[#8299A8] flex-shrink-0">{typeShort(exam)}</span>
                                    <span className="text-xs font-sans text-[#5D5963] flex-1 truncate">{stem || exam.title || '（無題幹）'}</span>
                                    <button onClick={() => toggle(exam.id)} title="從考卷拿掉" className="text-[#C8C5BE] hover:text-[#BA8781] flex-shrink-0"><X className="w-3 h-3" /></button>
                                </div>
                            );
                        })}
                    </div>
                    {incomplete > 0 && <p className="text-xs text-amber-600 font-sans mt-2">⚠ {incomplete} 題沒有題目文字，印出來會是「（內容不完整）」：請到題庫補好。</p>}
                </div>
            )}
        </div>
    );
}

// ---- 2. PDF 預覽視窗 ----
function PDFPreviewModal({ settings, selectedExams, compiling, onClose, onPrint, onCompile }) {
    const [mode, setMode] = useState(settings.showAnswerKey ? 'teacher' : 'student');
    const [pages, setPages] = useState(0);
    const eff = { ...settings, showAnswerKey: mode === 'teacher' };
    useEffect(() => {
        const onKey = (e) => { if (e.key === 'Escape') onClose(); };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
    }, [onClose]);
    const tab = (m, label) => (
        <button onClick={() => setMode(m)} className={`px-3 py-1.5 font-sans transition-colors ${mode === m ? 'bg-white text-[#2A2830] font-medium' : 'text-white/60 hover:text-white'}`}>{label}</button>
    );
    return (
        <div className="fixed inset-0 z-50 flex flex-col bg-[#1A1820]">
            <div className="flex flex-wrap items-center justify-between gap-2 px-5 py-3 bg-[#2A2830] border-b border-white/10 flex-shrink-0">
                <span className="text-white text-sm font-medium font-sans">PDF 預覽 {pages > 0 && <span className="text-white/50 font-normal">・共 {pages} 頁・印出來和這裡一樣</span>}</span>
                <div className="flex flex-wrap items-center gap-2">
                    <div className="flex rounded-lg overflow-hidden border border-white/25 text-xs">{tab('student', '學生版')}<div className="w-px bg-white/20" />{tab('teacher', '教師版（含解答）')}</div>
                    <button onClick={() => onPrint(mode)}
                        className="flex items-center gap-1.5 text-xs font-sans px-3 py-1.5 rounded-lg bg-white text-[#2A2830] font-medium hover:bg-white/90">
                        <Printer className="w-3.5 h-3.5" />列印／另存 PDF
                    </button>
                    <button onClick={() => onCompile(mode)} disabled={compiling} title="後端用 Typst 排版產生 PDF（文字可以選取）"
                        className="flex items-center gap-1.5 text-xs font-sans px-3 py-1.5 rounded-lg border border-white/30 text-white hover:bg-white/10 disabled:opacity-60">
                        {compiling ? <><Loader className="w-3.5 h-3.5 animate-spin" />產生中…</> : <><FileDown className="w-3.5 h-3.5" />下載 PDF（Typst）</>}
                    </button>
                    <button onClick={onClose} title="關閉（Esc）" className="p-1.5 rounded-lg text-white/60 hover:text-white hover:bg-white/10"><X className="w-4 h-4" /></button>
                </div>
            </div>
            <div className="flex-1 min-h-0">
                <PrintErrorBoundary>
                    <ExamPreview settings={eff} selectedExams={selectedExams} onLayout={l => setPages(l.pages)} maxScale={1.15} className="!bg-[#3A3840]" />
                </PrintErrorBoundary>
            </div>
        </div>
    );
}

// ---- 3. 編輯器主畫面 ----
const loadSettings = () => {
    try { const s = localStorage.getItem(LS_KEY); if (s) return { ...DEFAULT_SETTINGS, ...JSON.parse(s) }; } catch { /* 讀不到就用預設 */ }
    return DEFAULT_SETTINGS;
};
const loadTemplates = () => { try { return JSON.parse(localStorage.getItem(TEMPLATE_KEY) || '[]'); } catch { return []; } };

export default function EditorView({ initialExamIds = [], initialTab }) {
    const [settings, setSettings]             = useState(loadSettings);
    const [allExams, setAllExams]             = useState([]);
    const [questionOrder, setQuestionOrder]   = useState(initialExamIds);
    const [leftTab, setLeftTab]               = useState(initialTab || (initialExamIds.length ? 'layout' : 'questions'));
    const [editedCode, setEditedCode]         = useState(null);   // 老師手動改過的 Typst 程式碼（沒改是 null）
    const [compiling, setCompiling]           = useState(false);
    const [exportingDocx, setExportingDocx]   = useState(false);
    const [exportError, setExportError]       = useState('');
    const [loadingExams, setLoadingExams]     = useState(true);
    const [rightTab, setRightTab]             = useState('preview');
    const [templates, setTemplates]           = useState(loadTemplates);
    const [activeTemplate, setActiveTemplate] = useState(() => { try { return localStorage.getItem(TEMPLATE_KEY + '_active') || ''; } catch { return ''; } });
    const [toast, setToast]                   = useState(null);
    const [printSettings, setPrintSettings]   = useState(null);   // 有值＝正在列印
    const [showPDFPreview, setShowPDFPreview] = useState(false);
    const [pageCount, setPageCount]           = useState(0);
    const toastTimer = useRef(null);

    const showToast = (msg) => {
        setToast(msg);
        clearTimeout(toastTimer.current);
        toastTimer.current = setTimeout(() => setToast(null), 3000);
    };

    // 設定一改就存起來，下次打開還在
    useEffect(() => { try { localStorage.setItem(LS_KEY, JSON.stringify(settings)); } catch { /* 無痕模式 */ } }, [settings]);
    useEffect(() => { try { localStorage.setItem(TEMPLATE_KEY + '_active', activeTemplate); } catch { /* 無痕模式 */ } }, [activeTemplate]);

    useEffect(() => {
        ExamService.getAllExams()
            .then(data => { setAllExams(data); setLoadingExams(false); })
            .catch(() => setLoadingExams(false));
    }, []);

    const selectedIds   = useMemo(() => new Set(questionOrder), [questionOrder]);
    const selectedExams = useMemo(() => questionOrder.map(id => allExams.find(e => e.id === id)).filter(Boolean), [questionOrder, allExams]);
    const hasQuestions  = selectedExams.length > 0;
    // 還沒選題目：預覽用範例題目看版面（不會被匯出）
    const previewExams  = hasQuestions ? selectedExams : SAMPLE_EXAMS;

    // Typst 程式碼照設定自動產生；老師手動改過就用改過的（設定再改也不會蓋掉，按「重新產生」才會）
    const autoCode = useMemo(() => generateTypstCode(settings, selectedExams), [settings, selectedExams]);
    const typstEdited = editedCode !== null;
    const typstCode = editedCode ?? autoCode;
    const regenerate = () => setEditedCode(null);

    const set = (key, val) => setSettings(prev => ({ ...prev, [key]: val }));

    // ── 版型、範本 ──
    const applyPreset = (p) => { setSettings(prev => ({ ...prev, ...p.patch })); setActiveTemplate(''); showToast(`已套用「${p.name}」版型`); };
    const persistTemplates = (list) => { setTemplates(list); try { localStorage.setItem(TEMPLATE_KEY, JSON.stringify(list)); } catch { /* 無痕模式 */ } };
    const saveTemplate = async (name) => {
        const exists = templates.some(t => t.name === name);
        if (exists && name !== activeTemplate && !(await confirmDialog(`範本「${name}」已經有了，要用目前的設定覆蓋嗎？`, { okText: '覆蓋' }))) return;
        persistTemplates([...templates.filter(t => t.name !== name), { name, settings }]);
        setActiveTemplate(name);
        showToast(exists ? `範本「${name}」已更新` : `範本「${name}」已儲存`);
    };
    const applyTemplate = (name) => {
        const t = templates.find(x => x.name === name);
        if (!t) return;
        setSettings({ ...DEFAULT_SETTINGS, ...t.settings });
        setActiveTemplate(name);
        showToast(`已套用範本「${name}」`);
    };
    const deleteTemplate = async (name) => {
        if (!(await confirmDialog(`確定要刪除範本「${name}」嗎？`, { okText: '刪除' }))) return;
        persistTemplates(templates.filter(t => t.name !== name));
        if (activeTemplate === name) setActiveTemplate('');
        showToast(`範本「${name}」已刪除`);
    };
    const resetSettings = async () => {
        if (!(await confirmDialog('把版面設定全部改回預設值嗎？（學校名稱、標題也會清掉；已存的範本不受影響）', { okText: '重設' }))) return;
        setSettings(DEFAULT_SETTINGS); setActiveTemplate(''); showToast('已重設為預設值');
    };

    const fileBase = `TeaTime_${settings.examTitle || '試卷'}`;
    const needQuestions = () => {
        if (hasQuestions) return true;
        setExportError('還沒有選題目：先到左邊「選題目」勾選要排進考卷的題目（右邊現在是範例題目，只是看版面用）。');
        setLeftTab('questions');
        return false;
    };

    // ── 下載 Word ──
    const handleExportDocx = async () => {
        if (!needQuestions()) return;
        setExportingDocx(true); setExportError('');
        try {
            const together = keepGroupsTogether(selectedExams);   // 題組的小題排在一起，題材才能印在第一個小題前面
            // 自然科照出題時的大題分（g.name，例如「實驗／數據題組」），Word 也照這個分；其他科目照題型
            const groups = settings.autoSections ? groupByType(together) : [{ items: together }];
            const questions = groups.flatMap(g => g.items.map(exam => {
                const c = extractContent(exam);
                return { type: c.type, stem: c.stem, options: c.options, answer: c.answer, answers: c.answers, explanation: c.explanation,
                    solutionSteps: c.solutionSteps, modelAnswer: c.modelAnswer, scoringPoints: c.scoringPoints,
                    groupId: c.groupId, groupContext: c.groupContext, figure: c.figure || undefined,
                    syllabus: c.syllabusCode ? `${c.syllabusCode} ${c.syllabusText}`.trim() : undefined,
                    section: g.name || undefined, science: isScience(c.subject) || undefined };
            }));
            const blob = await ExamService.exportDocx({ settings, questions });
            const url = URL.createObjectURL(blob);
            triggerDownload(url, `${fileBase}_${settings.showAnswerKey ? '教師版' : '學生版'}.docx`);
            setTimeout(() => URL.revokeObjectURL(url), 1000);
        } catch (err) {
            setExportError(friendlyError(err, 'Word 匯出失敗：請稍後再試，或改用「列印／存 PDF」。'));
        } finally {
            setExportingDocx(false);
        }
    };

    // ── 下載 PDF（後端 Typst）──
    const handleCompile = async (mode) => {
        if (!needQuestions()) return;
        setCompiling(true); setExportError('');
        try {
            const eff = mode ? { ...settings, showAnswerKey: mode === 'teacher' } : settings;
            const code = typstEdited && !mode ? typstCode : generateTypstCode(eff, selectedExams);
            const blob = await ExamService.compileTypst(code);
            const url = URL.createObjectURL(blob);
            triggerDownload(url, `${fileBase}_${eff.showAnswerKey ? '教師版' : '學生版'}.pdf`);
            setTimeout(() => URL.revokeObjectURL(url), 1000);
        } catch (err) {
            setExportError(friendlyError(err, 'PDF 產生失敗：請改用「列印／存 PDF」（在列印視窗選「另存為 PDF」），或下載 Word。'));
        } finally {
            setCompiling(false);
        }
    };

    // ── 列印／存 PDF：印的是分好頁的預覽（和畫面上一模一樣），每一頁剛好一張紙 ──
    const triggerPrint = useCallback((eff) => {
        const [w, h] = pageSizeMm(eff);
        const style = document.createElement('style');
        style.id = 'teatime-print-style';
        style.textContent = `@media print {
  @page { size: ${w}mm ${h}mm; margin: 0; }
  html, body { background: #fff !important; margin: 0 !important; }
  body > *:not(#teatime-print-root) { display: none !important; }
  #teatime-print-root { position: static !important; left: auto !important; }
  #teatime-print-root .tt-measure { display: none !important; }
  #teatime-print-root .tt-page { box-shadow: none !important; }
}`;
        document.getElementById('teatime-print-style')?.remove();
        document.head.appendChild(style);
        const cleanup = () => { style.remove(); setPrintSettings(null); window.removeEventListener('afterprint', cleanup); };
        window.addEventListener('afterprint', cleanup);
        setPrintSettings(eff);
    }, []);
    useEffect(() => {
        if (!printSettings) return;
        let cancelled = false;
        // 等字型載好、分頁算好（兩個畫面更新）再叫出列印視窗，不然量到的高度不準
        (async () => {
            try { await document.fonts?.ready; } catch { /* 沒有也沒關係 */ }
            // 分頁不在前景時瀏覽器會暫停 requestAnimationFrame：最多等 300ms 就印
            await Promise.race([
                new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))),
                new Promise(r => setTimeout(r, 300)),
            ]);
            if (!cancelled) window.print();
        })();
        return () => { cancelled = true; };
    }, [printSettings]);
    const printNow = (mode) => {
        if (!needQuestions()) return;
        setShowPDFPreview(false);
        triggerPrint({ ...settings, showAnswerKey: mode ? mode === 'teacher' : !!settings.showAnswerKey });
    };

    // ── 鍵盤快捷鍵：Ctrl+P 列印、Ctrl+Shift+W 下載 Word ──
    const actions = useRef({});
    useEffect(() => { actions.current = { printNow, handleExportDocx }; });
    useEffect(() => {
        const handler = (e) => {
            const ctrl = e.ctrlKey || e.metaKey;
            if (ctrl && !e.shiftKey && e.key.toLowerCase() === 'p') { e.preventDefault(); actions.current.printNow(); }
            if (ctrl && e.shiftKey && e.key.toLowerCase() === 'w') { e.preventDefault(); actions.current.handleExportDocx(); }
        };
        document.addEventListener('keydown', handler);
        return () => document.removeEventListener('keydown', handler);
    }, []);

    const leftTabBtn = (id, Icon, label, badge) => (
        <button onClick={() => setLeftTab(id)}
            className={`flex-1 flex items-center justify-center gap-1.5 py-2 rounded-md text-xs font-sans font-medium transition-colors ${
                leftTab === id ? 'bg-white text-[#5D5963] shadow-sm' : 'text-[#8A8790] hover:text-[#5D5963]'}`}>
            <Icon className="w-3.5 h-3.5" />{label}
            {badge > 0 && <span className="ml-0.5 px-1.5 rounded-full bg-[#8299A8] text-white text-[12px] leading-4">{badge}</span>}
        </button>
    );
    const smallBtn = 'flex items-center gap-1.5 text-xs font-sans px-3 py-1.5 rounded-lg border transition-colors disabled:opacity-60';

    return (
        <div className="flex h-full gap-0 overflow-hidden">
            {toast && <Toast msg={toast} />}

            {/* ── 左邊：選題目／版面 ── */}
            <div className="hidden md:flex w-80 flex-shrink-0 bg-white border-r border-[#B3B0A6] flex-col min-h-0">
                <div className="px-4 pt-3 pb-2 flex-shrink-0">
                    <div className="flex items-center justify-between mb-2">
                        <h2 className="text-base font-bold text-[#5D5963]">考卷排版</h2>
                        {leftTab === 'layout' && (
                            <button onClick={resetSettings} title="版面設定改回預設值" className="flex items-center gap-1 text-[12.5px] font-sans text-[#B3B0A6] hover:text-[#5D5963]">
                                <RotateCcw className="w-3.5 h-3.5" />重設
                            </button>
                        )}
                    </div>
                    <div className="flex gap-1 bg-[#F4F4F1] rounded-lg p-0.5">
                        {leftTabBtn('questions', FileText, '選題目', selectedExams.length)}
                        {leftTabBtn('layout', SlidersHorizontal, '版面與範本')}
                    </div>
                </div>
                <div className="flex-1 min-h-0 overflow-y-auto px-4 pb-4">
                    {leftTab === 'questions' ? (
                        <QuestionPicker allExams={allExams} loadingExams={loadingExams} selectedIds={selectedIds}
                            selectedExams={selectedExams} questionOrder={questionOrder} setQuestionOrder={setQuestionOrder}
                            autoSections={settings.autoSections} />
                    ) : (
                        <LayoutPanel settings={settings} set={set} applyPreset={applyPreset} selectedExams={selectedExams}
                            templateProps={{ templates, activeTemplate, onSave: saveTemplate, onApply: applyTemplate, onDelete: deleteTemplate }} />
                    )}
                </div>
            </div>

            {/* ── 右邊：預覽／Typst 程式碼 ── */}
            <div className="flex-1 min-w-0 flex flex-col overflow-hidden">
                <div className="flex flex-wrap items-center justify-between px-4 py-2 bg-white border-b border-[#B3B0A6] gap-2 flex-shrink-0">
                    <div className="flex flex-wrap items-center gap-2">
                        <div className="flex items-center gap-1 bg-[#F4F4F1] rounded-lg p-0.5">
                            {[['preview', Eye, '預覽'], ['code', Code2, 'Typst']].map(([id, Icon, label]) => (
                                <button key={id} onClick={() => setRightTab(id)}
                                    className={`flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-sans font-medium whitespace-nowrap transition-colors ${
                                        rightTab === id ? 'bg-white text-[#5D5963] shadow-sm' : 'text-[#B3B0A6] hover:text-[#5D5963]'}`}>
                                    <Icon className="w-3.5 h-3.5" />{label}
                                </button>
                            ))}
                        </div>
                        {/* 學生版／教師版：預覽、Word、PDF 都照這裡 */}
                        <div className="flex items-center bg-[#F4F4F1] rounded-lg p-0.5" role="group" aria-label="試卷版本">
                            <button onClick={() => set('showAnswerKey', false)}
                                className={`text-xs font-sans font-medium whitespace-nowrap px-3 py-1.5 rounded-md transition-colors ${!settings.showAnswerKey ? 'bg-white text-[#5D5963] shadow-sm' : 'text-[#B3B0A6] hover:text-[#5D5963]'}`}>學生版</button>
                            <button onClick={() => set('showAnswerKey', true)}
                                className={`text-xs font-sans font-medium whitespace-nowrap px-3 py-1.5 rounded-md transition-colors ${settings.showAnswerKey ? 'bg-[#9CB39E] text-white shadow-sm' : 'text-[#B3B0A6] hover:text-[#5D5963]'}`}>教師版</button>
                        </div>
                        {rightTab === 'preview' && pageCount > 0 && <span className="text-xs font-sans text-[#8A8790]">共 {pageCount} 頁</span>}
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                        {rightTab === 'code' && (
                            <button onClick={regenerate} title="照目前設定重新產生（手動改的會被蓋掉）"
                                className={`${smallBtn} border-[#B3B0A6] text-[#8299A8] hover:border-[#8299A8]`}><RefreshCw className="w-3.5 h-3.5" />重新產生</button>
                        )}
                        <button onClick={handleExportDocx} disabled={exportingDocx}
                            title={`下載${settings.showAnswerKey ? '教師版' : '學生版'} Word，可以自己再改（Ctrl+Shift+W）`}
                            className={`${smallBtn} border-[#8299A8] text-[#8299A8] hover:bg-[#8299A8] hover:text-white`}>
                            {exportingDocx ? <><Loader className="w-3.5 h-3.5 animate-spin" />匯出中…</> : <><FileDown className="w-3.5 h-3.5" />Word</>}
                        </button>
                        <button onClick={() => handleCompile()} disabled={compiling}
                            title="後端用 Typst 排版產生 PDF（文字可以選取、檔案小）"
                            className={`${smallBtn} border-[#8299A8] text-[#8299A8] hover:bg-[#8299A8] hover:text-white`}>
                            {compiling ? <><Loader className="w-3.5 h-3.5 animate-spin" />產生中…</> : <><FileDown className="w-3.5 h-3.5" />PDF</>}
                        </button>
                        <button onClick={() => { if (needQuestions()) setShowPDFPreview(true); }} title="先看每一頁，再列印或另存 PDF（Ctrl+P 直接列印）"
                            className="glow-btn-blue flex items-center gap-1.5 text-xs font-sans px-4 py-1.5 rounded-lg font-medium">
                            <Printer className="w-3.5 h-3.5" />列印／存 PDF
                        </button>
                    </div>
                </div>

                {exportError && (
                    <div className="mx-4 mt-3 bg-red-50 border border-red-200 rounded-lg px-3 py-2 flex items-start gap-2 flex-shrink-0">
                        <AlertCircle className="w-4 h-4 text-red-500 flex-shrink-0 mt-0.5" />
                        <p className="text-red-600 text-xs font-sans flex-1">{exportError}</p>
                        <button onClick={() => setExportError('')} className="text-red-400 hover:text-red-600"><X className="w-3.5 h-3.5" /></button>
                    </div>
                )}
                {!hasQuestions && rightTab === 'preview' && (
                    <div className="mx-4 mt-3 bg-[#F4F4F1] border border-[#E8E6E1] rounded-lg px-3 py-2 flex items-center gap-2 flex-shrink-0 text-xs font-sans text-[#5D5963]">
                        <Info className="w-4 h-4 text-[#8299A8] flex-shrink-0" />
                        現在是<b>範例題目</b>，只是讓你看版面。到左邊「選題目」勾選題目，就會換成你的考卷。
                    </div>
                )}

                <div className="flex-1 min-h-0 overflow-hidden">
                    {rightTab === 'preview' ? (
                        <PrintErrorBoundary>
                            <ExamPreview settings={settings} selectedExams={previewExams} onLayout={l => setPageCount(l.pages)} />
                        </PrintErrorBoundary>
                    ) : (
                        <div className="flex flex-col h-full">
                            <div className="flex-1 p-4 overflow-hidden">
                                <textarea
                                    className="w-full h-full font-mono text-xs text-[#3D3B42] bg-[#FAFAF8] border border-[#E8E6E1] rounded-xl p-4 focus:outline-none focus:border-[#8299A8] resize-none leading-relaxed"
                                    value={typstCode} spellCheck={false}
                                    onChange={e => setEditedCode(e.target.value)} />
                            </div>
                            <p className="px-4 pb-3 flex-shrink-0 text-xs text-[#B3B0A6] font-sans">
                                {typstEdited
                                    ? '你改過程式碼：按上面的「PDF」會用你改的版本；左邊設定改了也不會蓋掉，要照設定重來就按「重新產生」。'
                                    : <>這是「PDF」按鈕用的排版程式碼。可以直接改，或複製到 <a href="https://typst.app" target="_blank" rel="noopener noreferrer" className="text-[#8299A8] underline">typst.app</a> 線上編輯。</>}
                            </p>
                        </div>
                    )}
                </div>
            </div>

            {showPDFPreview && (
                <PDFPreviewModal settings={settings} selectedExams={selectedExams} compiling={compiling}
                    onClose={() => setShowPDFPreview(false)} onPrint={printNow} onCompile={handleCompile} />
            )}

            {/* 列印用：按下列印才掛上去（放在畫面外先分好頁），@media print 時只印這一塊 */}
            {printSettings && createPortal(
                <div id="teatime-print-root" style={{ position: 'fixed', left: -100000, top: 0, background: 'white' }}>
                    <PrintErrorBoundary>
                        <ExamPages settings={printSettings} selectedExams={selectedExams} scale={1} print />
                    </PrintErrorBoundary>
                </div>,
                document.body
            )}
        </div>
    );
}
