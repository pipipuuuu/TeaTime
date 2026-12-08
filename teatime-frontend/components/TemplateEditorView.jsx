// ======================================================================
// 檔案：teatime-frontend/components/TemplateEditorView.jsx
// 這是什麼：考卷樣板編輯器：設定考卷的版面（標題、欄位、字型），存成樣板之後重複使用。
// ======================================================================
import { useState } from 'react';
import { confirmDialog } from './ConfirmDialog.jsx';
import {
    Bookmark, BookmarkCheck, RotateCcw, Maximize2, Type, Layout,
    ListOrdered, AlignLeft, Save, Trash2, Check,
} from 'lucide-react';
import {
    DEFAULT_SETTINGS, TEMPLATE_KEY, LS_KEY,
    PAPER_SIZES, FONTS, FONT_SIZES, LINE_SPACINGS,
    NUMBERING_STYLES, OPTION_STYLES, OPTION_COLUMNS, QUESTION_SPACINGS, OPEN_QUESTION_LINES,
    Section, FieldLabel, Select, InputRow, NumberInput, CheckRow,
    ExamPreview,
} from './examLayoutShared.jsx';

// ── 各題型範例題目 ────────────────────────────────────────────────────────
const SAMPLE_EXAMS = [
    {
        id: 'sample-single',
        questionType: 'single',
        stemText: '下列關於牛頓第一運動定律（慣性定律）的敘述，何者正確？',
        optionsData: [
            '物體在外力作用下，速度不會改變',
            '若無外力作用，靜止的物體將保持靜止狀態',
            '物體受到的合力越大，加速度越小',
            '兩物體互相施力，作用力必小於反作用力',
        ],
        answerText: 'B',
        explanationText: '慣性定律指出：若無外力（或合力為零），物體將維持原本的運動狀態不變。',
    },
    {
        id: 'sample-multiple',
        questionType: 'multiple',
        stemText: '下列哪些行為符合「永續發展」的精神？（多選）',
        optionsData: [
            '使用可再生能源取代化石燃料',
            '大量開採森林以促進經濟成長',
            '推廣垃圾分類與資源回收',
            '發展綠色建築降低碳排放',
        ],
        answersData: ['A', 'C', 'D'],
    },
    {
        id: 'sample-fill',
        questionType: 'fill',
        stemText: '孟子曰：「___則得之，___則失之。」說明人的善心要主動追求才能保有。',
        answersData: ['求', '舍'],
        explanationText: '出自《孟子・告子上》：仁義禮智是人本來就有的，追求就能得到，放棄就會失去。',
    },
    {
        id: 'sample-calculation',
        questionType: 'calculation',
        stemText: '一列火車以時速 90 公里行駛，請問它每秒行駛幾公尺？（1 小時 ＝ 3600 秒）',
        answerText: '25 公尺',
        content: { solution_steps: '90 公里 ＝ 90000 公尺\n90000 ÷ 3600 ＝ 25（公尺／秒）' },
    },
    {
        id: 'sample-short',
        questionType: 'short',
        stemText: '請說明「溫室效應」的成因，並舉出兩種主要溫室氣體及其來源。',
        content: { model_answer: '大氣中的溫室氣體吸收地表放出的熱，使地表溫度上升。例如二氧化碳（燃燒化石燃料）、甲烷（畜牧業、垃圾掩埋）。' },
    },
];

// ── Toast ────────────────────────────────────────────────────────────────
function Toast({ msg, type = 'success', onClose }) {
    return (
        <div className={`fixed bottom-6 left-1/2 -translate-x-1/2 z-50 flex items-center gap-2 px-4 py-2.5 rounded-xl shadow-lg text-sm font-sans transition-all ${
            type === 'success' ? 'bg-[#9CB39E] text-white' : 'bg-red-500 text-white'
        }`}>
            <Check className="w-4 h-4 flex-shrink-0" />
            {msg}
        </div>
    );
}

// ── 主元件 ────────────────────────────────────────────────────────────────
export default function TemplateEditorView() {
    const [settings, setSettings] = useState(() => {
        try {
            const saved = localStorage.getItem(LS_KEY);
            if (saved) return { ...DEFAULT_SETTINGS, ...JSON.parse(saved) };
        } catch {}
        return DEFAULT_SETTINGS;
    });

    const [templates, setTemplates] = useState(() => {
        try { return JSON.parse(localStorage.getItem(TEMPLATE_KEY) || '[]'); } catch { return []; }
    });
    const [templateName, setTemplateName] = useState('');
    const [toast, setToast]               = useState(null);
    const [previewTypes, setPreviewTypes] = useState(
        Object.fromEntries(SAMPLE_EXAMS.map(e => [e.questionType, true]))
    );

    const showToast = (msg, type = 'success') => {
        setToast({ msg, type });
        setTimeout(() => setToast(null), 3000);
    };

    const set = (key, val) => setSettings(prev => ({ ...prev, [key]: val }));

    const saveTemplate = () => {
        const name = templateName.trim();
        if (!name) return;
        const isUpdate = templates.some(t => t.name === name);
        const updated = templates.filter(t => t.name !== name);
        updated.push({ name, settings });
        setTemplates(updated);
        localStorage.setItem(TEMPLATE_KEY, JSON.stringify(updated));
        // 同時更新 LS_KEY 讓排版頁面自動同步
        localStorage.setItem(LS_KEY, JSON.stringify(settings));
        showToast(isUpdate ? `範本「${name}」已更新` : `範本「${name}」已儲存`);
    };

    const loadTemplate = (name) => {
        const t = templates.find(t => t.name === name);
        if (!t) return;
        setSettings({ ...DEFAULT_SETTINGS, ...t.settings });
        setTemplateName(name);
        localStorage.setItem(LS_KEY, JSON.stringify({ ...DEFAULT_SETTINGS, ...t.settings }));
        showToast(`已載入範本「${name}」`);
    };

    const deleteTemplate = async (name) => {
        if (!(await confirmDialog(`確定要刪除範本「${name}」嗎？`))) return;
        const updated = templates.filter(t => t.name !== name);
        setTemplates(updated);
        localStorage.setItem(TEMPLATE_KEY, JSON.stringify(updated));
        showToast(`範本「${name}」已刪除`);
    };

    const applyAndSync = () => {
        localStorage.setItem(LS_KEY, JSON.stringify(settings));
        showToast('設定已套用至排版頁面');
        window.dispatchEvent(new CustomEvent('teatime:syncSettings'));
    };

    const previewExams = SAMPLE_EXAMS.filter(e => previewTypes[e.questionType]);

    return (
        <div className="flex h-full overflow-hidden">
            {toast && <Toast msg={toast.msg} type={toast.type} />}

            {/* ── 左側：設定面板 ──────────────────────────────────── */}
            <div className="w-72 lg:w-80 flex-shrink-0 bg-white border-r border-[#B3B0A6] overflow-y-auto p-4 space-y-3">
                {/* 標題列 */}
                <div className="flex items-center justify-between mb-1">
                    <h2 className="text-base font-bold text-[#5D5963]">版型設定</h2>
                    <button
                        onClick={() => { setSettings(DEFAULT_SETTINGS); showToast('已重設為預設值'); }}
                        title="重設為預設值"
                        className="p-1.5 rounded text-[#B3B0A6] hover:text-[#5D5963] transition-colors"
                    >
                        <RotateCcw className="w-4 h-4" />
                    </button>
                </div>

                {/* ── 範本管理 ─────────────────────────────────────── */}
                <div className="bg-[#F9F8F6] border border-[#E8E6E1] rounded-xl p-3 space-y-2.5">
                    <div className="flex items-center gap-1.5 text-xs font-sans font-medium text-[#8299A8]">
                        {templates.length > 0 ? <BookmarkCheck className="w-3.5 h-3.5" /> : <Bookmark className="w-3.5 h-3.5" />}
                        範本管理
                    </div>

                    {/* 已儲存範本列表 */}
                    {templates.length > 0 && (
                        <div className="space-y-1">
                            {templates.map(t => (
                                <div key={t.name} className="flex items-center gap-1">
                                    <button
                                        onClick={() => loadTemplate(t.name)}
                                        className="flex-1 text-left text-xs font-sans px-2 py-1.5 rounded-lg bg-white border border-[#E8E6E1] text-[#5D5963] hover:border-[#8299A8] hover:text-[#8299A8] transition-colors truncate"
                                    >
                                        {t.name}
                                    </button>
                                    <button
                                        onClick={() => deleteTemplate(t.name)}
                                        className="p-1 text-[#C8C5BE] hover:text-[#BA8781] transition-colors flex-shrink-0"
                                        title={`刪除「${t.name}」`}
                                    >
                                        <Trash2 className="w-3.5 h-3.5" />
                                    </button>
                                </div>
                            ))}
                        </div>
                    )}

                    {/* 儲存新範本 */}
                    <div className="flex gap-1.5">
                        <input
                            className="flex-1 border border-[#B3B0A6] rounded-lg px-2 py-1 text-xs font-sans focus:outline-none focus:border-[#8299A8] bg-white"
                            placeholder="輸入範本名稱…"
                            value={templateName}
                            onChange={e => setTemplateName(e.target.value)}
                            onKeyDown={e => e.key === 'Enter' && saveTemplate()}
                        />
                        <button
                            onClick={saveTemplate}
                            disabled={!templateName.trim()}
                            className="flex items-center gap-1 px-2.5 py-1 text-xs font-sans rounded-lg border border-[#8299A8] text-[#8299A8] hover:bg-[#8299A8] hover:text-white transition-colors disabled:opacity-40"
                        >
                            <Save className="w-3 h-3" />
                            {templates.some(t => t.name === templateName.trim()) ? '更新' : '儲存'}
                        </button>
                    </div>

                    {/* 套用至排版 */}
                    <button
                        onClick={applyAndSync}
                        className="w-full py-1.5 rounded-lg text-xs font-sans font-medium bg-[#8299A8] text-white hover:bg-[#6B85A0] transition-colors"
                    >
                        套用設定至排版頁面 →
                    </button>
                </div>

                {/* ── 紙張與版面 ───────────────────────────────────── */}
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

                {/* ── 字型排版 ─────────────────────────────────────── */}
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

                {/* ── 頁首資訊 ─────────────────────────────────────── */}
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
                    <CheckRow checked={settings.headerLine} onChange={v => set('headerLine', v)} label="顯示頁首分隔線" />
                </Section>

                {/* ── 題目格式 ─────────────────────────────────────── */}
                <Section title="題目格式" icon={ListOrdered}>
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
                    <CheckRow checked={settings.autoSections} onChange={v => set('autoSections', v)} label="自動依題型分節" />
                    <CheckRow checked={!!settings.twoColumnLayout} onChange={v => set('twoColumnLayout', v)} label="雙欄排版（列印時題目左右並排）" />
                    <div>
                        <FieldLabel>開放題作答空間</FieldLabel>
                        <Select value={settings.openQuestionLines} onChange={v => set('openQuestionLines', Number(v))}>
                            {OPEN_QUESTION_LINES.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
                        </Select>
                    </div>
                </Section>

                {/* ── 作答欄位 ─────────────────────────────────────── */}
                <Section title="作答欄位與其他" icon={AlignLeft} defaultOpen={false}>
                    <CheckRow checked={settings.showClassName}   onChange={v => set('showClassName', v)}   label="班級欄" />
                    <CheckRow checked={settings.showSeatNo}      onChange={v => set('showSeatNo', v)}      label="座號欄" />
                    <CheckRow checked={settings.showStudentName} onChange={v => set('showStudentName', v)} label="姓名欄" />
                    <CheckRow checked={settings.showTotalScore}  onChange={v => set('showTotalScore', v)}  label="總分欄" />
                    <CheckRow checked={settings.showAnswerKey}   onChange={v => set('showAnswerKey', v)}
                        label="附解答（教師版）" accent="accent-[#9CB39E]" labelClass="text-[#9CB39E] font-medium" />
                    <div>
                        <FieldLabel>頁底備註</FieldLabel>
                        <input className="w-full border border-[#B3B0A6] rounded px-2 py-1.5 text-xs font-sans focus:outline-none focus:border-[#8299A8] bg-white"
                            placeholder="例如：本卷共 X 題，作答時間 45 分鐘"
                            value={settings.footerNote} onChange={e => set('footerNote', e.target.value)} />
                    </div>
                </Section>
            </div>

            {/* ── 右側：即時預覽 ──────────────────────────────────── */}
            <div className="flex-1 flex flex-col overflow-hidden">
                {/* 工具列：題型篩選 */}
                <div className="flex items-center gap-3 px-4 py-2 bg-white border-b border-[#B3B0A6] flex-shrink-0 flex-wrap">
                    <span className="text-xs text-[#8299A8] font-sans font-medium">預覽題型：</span>
                    {[
                        { type: 'single',      label: '單選' },
                        { type: 'multiple',    label: '多選' },
                        { type: 'fill',        label: '填充' },
                        { type: 'calculation', label: '計算' },
                        { type: 'short',       label: '簡答' },
                    ].map(({ type, label }) => (
                        <button
                            key={type}
                            onClick={() => setPreviewTypes(prev => ({ ...prev, [type]: !prev[type] }))}
                            className={`px-2.5 py-1 rounded-full text-xs font-sans border transition-colors ${
                                previewTypes[type]
                                    ? 'bg-[#8299A8] text-white border-[#8299A8]'
                                    : 'bg-white text-[#B3B0A6] border-[#B3B0A6] hover:border-[#8299A8]'
                            }`}
                        >
                            {label}
                        </button>
                    ))}
                    <span className="ml-auto text-[10px] text-[#B3B0A6] font-sans hidden sm:block">
                        範例題目僅供版型預覽，不影響實際出題內容
                    </span>
                </div>

                {/* 預覽區 */}
                <div className="flex-1 overflow-hidden">
                    <ExamPreview settings={settings} selectedExams={previewExams} />
                </div>
            </div>
        </div>
    );
}
