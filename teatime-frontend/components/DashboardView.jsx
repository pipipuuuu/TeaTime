// ======================================================================
// 檔案：teatime-frontend/components/DashboardView.jsx
// 這是什麼：「題庫」頁（System 1 原本的功能）：出過的題目依批次列出，可以篩題型、布魯姆層次，檢查重複題，請 AI 給改題建議。
// ======================================================================
import { useEffect, useState } from 'react';
import {
    FileText, Loader, RefreshCw, UploadCloud, Eye, Edit3, Trash2,
    Layout, Search, SlidersHorizontal, X, CheckSquare, Square, Layers,
    ChevronDown, ChevronRight, Sparkles, BarChart2,
    AlertTriangle, CheckCircle2, XCircle, FileCheck2,
} from 'lucide-react';
import { ExamService, MaterialService } from '../services/api.js';
import ExamDetailModal from './ExamDetailModal.jsx';
import ExamEditModal from './ExamEditModal.jsx';
import { friendlyError } from '../src/errors.js';
import { confirmDialog, alertDialog } from './ConfirmDialog.jsx';

// ── 常數 ──────────────────────────────────────────────────────────────────
const BLOOM_COLORS = {
    '記憶': 'bg-sky-50    text-sky-600    border-sky-200',
    '理解': 'bg-emerald-50 text-emerald-600 border-emerald-200',
    '應用': 'bg-amber-50  text-amber-600  border-amber-200',
    '分析': 'bg-orange-50 text-orange-600 border-orange-200',
    '評鑑': 'bg-rose-50   text-rose-600   border-rose-200',
    '創作': 'bg-purple-50 text-purple-600 border-purple-200',
};
const BLOOM_OPTIONS = ['全部', '記憶', '理解', '應用', '分析', '評鑑', '創作'];
const TYPE_LABELS = {
    single: '單選', multiple: '多選', fill: '填充',
    calculation: '計算', short: '簡答',
};
const TYPE_COLORS = {
    single:      'bg-sky-100    text-sky-700',
    multiple:    'bg-violet-100 text-violet-700',
    fill:        'bg-teal-100   text-teal-700',
    calculation: 'bg-amber-100  text-amber-700',
    short:       'bg-rose-100   text-rose-700',
};
const TYPE_ORDER = ['single', 'multiple', 'fill', 'calculation', 'short'];

// ── 工具函式 ────────────────────────────────────────────────────────────────
function getStemText(exam) {
    if (exam.stemText) return exam.stemText;
    const c = exam.content;
    if (!c) return null;
    if (c.stem) return c.stem;
    if (c.rawContent) {
        try {
            const s = c.rawContent.replace(/```(?:json)?\s*/g, '').trim();
            const parsed = JSON.parse(s.substring(s.indexOf('{'), s.lastIndexOf('}') + 1));
            if (parsed.stem) return parsed.stem;
        } catch {}
    }
    return null;
}

function formatDateTime(dateStr) {
    if (!dateStr) return '';
    try {
        const d = new Date(dateStr);
        return d.toLocaleDateString('zh-TW', { month: '2-digit', day: '2-digit' })
            + ' ' + d.toLocaleTimeString('zh-TW', { hour: '2-digit', minute: '2-digit' });
    } catch { return ''; }
}

function getTypeStats(exams) {
    const stats = {};
    exams.forEach(e => {
        const t = e.questionType || 'single';
        stats[t] = (stats[t] || 0) + 1;
    });
    return stats;
}

/**
 * #3 重複題目偵測：比對各題目題幹前 20 字（忽略空白大小寫），
 * 找到相似題目後回傳所有重複題目的 ID Set。
 */
function findDuplicates(exams) {
    const dupeIds = new Set();
    const seen = new Map(); // normalized key → first exam id
    exams.forEach(exam => {
        const raw = (getStemText(exam) || '').replace(/\s/g, '').toLowerCase();
        const key = raw.slice(0, 20);
        if (!key || key.length < 5) return; // 太短不比對
        if (seen.has(key)) {
            dupeIds.add(exam.id);
            dupeIds.add(seen.get(key));
        } else {
            seen.set(key, exam.id);
        }
    });
    return dupeIds;
}

/**
 * 依 batchId 分組並按最新在前排序。
 */
function makeBatches(examList) {
    const map = new Map();
    examList.forEach(exam => {
        const key = exam.batchId || '__legacy__';
        if (!map.has(key)) {
            map.set(key, {
                id: key, exams: [],
                subject: exam.subject || '', grade: exam.grade || '',
                topic: exam.topic || '', bloomLevel: exam.bloomLevel || '',
                createdAt: exam.createdAt || '', isLegacy: !exam.batchId,
            });
        }
        map.get(key).exams.push(exam);
    });
    return [...map.values()].sort((a, b) => {
        if (a.isLegacy && !b.isLegacy) return 1;
        if (!a.isLegacy && b.isLegacy) return -1;
        return new Date(b.createdAt) - new Date(a.createdAt);
    });
}

// ── #9 題庫覆蓋率統計欄 ──────────────────────────────────────────────────
function CoverageStats({ exams }) {
    const [open, setOpen] = useState(false);
    if (exams.length === 0) return null;

    const typeStats   = getTypeStats(exams);
    const subjectMap  = {};
    const diffCounts  = [0, 0, 0, 0, 0]; // index 0=★, 1=★★…
    let validCount    = 0;

    exams.forEach(e => {
        const s = e.subject || '未分類';
        subjectMap[s] = (subjectMap[s] || 0) + 1;
        if (e.difficultyLevel >= 1 && e.difficultyLevel <= 5)
            diffCounts[e.difficultyLevel - 1]++;
        if (e.isValid === true) validCount++;
    });

    const subjects = Object.entries(subjectMap).sort((a, b) => b[1] - a[1]);

    return (
        <div className="mb-4 border border-[#E8E6E1] rounded-xl overflow-hidden">
            <button
                onClick={() => setOpen(v => !v)}
                className="w-full flex items-center justify-between px-4 py-2.5 bg-[#F4F4F1] hover:bg-[#ECEAE6] transition-colors text-left"
            >
                <span className="flex items-center gap-2 text-xs font-sans font-medium text-[#8299A8]">
                    <BarChart2 className="w-3.5 h-3.5" />
                    題庫覆蓋率概覽
                </span>
                <div className="flex items-center gap-3">
                    {/* 題型快覽 */}
                    <div className="hidden sm:flex items-center gap-1.5">
                        {TYPE_ORDER.filter(t => typeStats[t]).map(t => (
                            <span key={t} className={`text-xs px-1.5 py-0.5 rounded font-sans ${TYPE_COLORS[t]}`}>
                                {TYPE_LABELS[t]}{typeStats[t]}
                            </span>
                        ))}
                    </div>
                    {open ? <ChevronDown className="w-3.5 h-3.5 text-[#B3B0A6] rotate-180" />
                          : <ChevronDown className="w-3.5 h-3.5 text-[#B3B0A6]" />}
                </div>
            </button>

            {open && (
                <div className="p-4 bg-white grid grid-cols-1 sm:grid-cols-3 gap-4">
                    {/* 題型分佈 */}
                    <div>
                        <p className="text-xs text-[#8299A8] font-sans font-medium mb-2">題型分佈</p>
                        <div className="space-y-1.5">
                            {TYPE_ORDER.filter(t => typeStats[t]).map(t => {
                                const pct = Math.round((typeStats[t] / exams.length) * 100);
                                return (
                                    <div key={t} className="flex items-center gap-2">
                                        <span className="text-xs text-[#5D5963] font-sans w-8">{TYPE_LABELS[t]}</span>
                                        <div className="flex-1 bg-[#F4F4F1] rounded-full h-1.5 overflow-hidden">
                                            <div className={`h-full rounded-full ${TYPE_COLORS[t].split(' ')[0].replace('bg-', 'bg-').replace('100', '400')}`}
                                                style={{ width: `${pct}%` }} />
                                        </div>
                                        <span className="text-xs text-[#B3B0A6] font-sans w-10 text-right">
                                            {typeStats[t]}題
                                        </span>
                                    </div>
                                );
                            })}
                        </div>
                    </div>

                    {/* 科目分佈 */}
                    <div>
                        <p className="text-xs text-[#8299A8] font-sans font-medium mb-2">科目分佈</p>
                        <div className="space-y-1.5">
                            {subjects.slice(0, 5).map(([s, n]) => {
                                const pct = Math.round((n / exams.length) * 100);
                                return (
                                    <div key={s} className="flex items-center gap-2">
                                        <span className="text-xs text-[#5D5963] font-sans w-10 truncate">{s}</span>
                                        <div className="flex-1 bg-[#F4F4F1] rounded-full h-1.5 overflow-hidden">
                                            <div className="h-full rounded-full bg-[#8299A8]/50"
                                                style={{ width: `${pct}%` }} />
                                        </div>
                                        <span className="text-xs text-[#B3B0A6] font-sans w-10 text-right">{n}題</span>
                                    </div>
                                );
                            })}
                        </div>
                    </div>

                    {/* 難度 + 品質 */}
                    <div>
                        <p className="text-xs text-[#8299A8] font-sans font-medium mb-2">難度分佈</p>
                        <div className="flex gap-1 mb-3">
                            {diffCounts.map((n, i) => (
                                <div key={i} className="flex flex-col items-center gap-1 flex-1">
                                    <div className="w-full bg-[#F4F4F1] rounded-sm overflow-hidden"
                                        style={{ height: 32 }}>
                                        <div className="w-full bg-[#E5D298]/70 rounded-sm transition-all"
                                            style={{ height: `${exams.length ? (n / exams.length) * 32 : 0}px`, marginTop: 'auto' }} />
                                    </div>
                                    <span className="text-[12px] text-[#B3B0A6] font-sans">{'★'.repeat(i + 1)}</span>
                                </div>
                            ))}
                        </div>
                        {validCount > 0 && (
                            <p className="text-xs text-[#9CB39E] font-sans flex items-center gap-1">
                                <CheckCircle2 className="w-3 h-3" />
                                {validCount} 題 AI 驗算過，答案沒問題
                            </p>
                        )}
                    </div>
                </div>
            )}
        </div>
    );
}

// ── #8 AI 修題建議 Modal ──────────────────────────────────────────────────
function ImproveSuggestionModal({ exam, onClose }) {
    const [loading, setLoading] = useState(true);
    const [suggestion, setSuggestion] = useState('');
    const [error, setError] = useState('');

    useEffect(() => {
        ExamService.improveExam(exam.id)
            .then(data => setSuggestion(data.suggestion || data.error || '未收到建議'))
            .catch(err => setError(friendlyError(err, 'AI 修題失敗')))
            .finally(() => setLoading(false));
    }, [exam.id]);

    return (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/30">
            <div className="bg-white rounded-2xl shadow-2xl w-full max-w-lg">
                <div className="flex items-center justify-between px-5 py-4 border-b border-[#E8E6E1]">
                    <div className="flex items-center gap-2">
                        <Sparkles className="w-4 h-4 text-[#8299A8]" />
                        <h3 className="font-bold text-[#5D5963]">AI 修題建議</h3>
                    </div>
                    <button onClick={onClose}
                        className="text-[#B3B0A6] hover:text-[#5D5963] transition-colors">
                        <X className="w-5 h-5" />
                    </button>
                </div>

                {/* 題幹預覽 */}
                <div className="px-5 py-3 bg-[#F9F8F6] border-b border-[#E8E6E1]">
                    <p className="text-xs text-[#B3B0A6] font-sans mb-0.5">題目</p>
                    <p className="text-sm text-[#5D5963] font-sans line-clamp-2">
                        {getStemText(exam) || exam.title || '（無題幹）'}
                    </p>
                </div>

                <div className="px-5 py-4">
                    {loading ? (
                        <div className="flex items-center gap-3 py-6 justify-center">
                            <Loader className="w-5 h-5 text-[#8299A8] animate-spin" />
                            <span className="text-sm text-[#8299A8] font-sans">AI 分析中，請稍候…</span>
                        </div>
                    ) : error ? (
                        <div className="bg-red-50 border border-red-200 rounded-lg px-3 py-2">
                            <p className="text-red-600 text-sm font-sans">{error}</p>
                        </div>
                    ) : (
                        <div className="bg-[#F9F8F6] rounded-xl p-4 text-sm text-[#5D5963] font-sans leading-relaxed whitespace-pre-wrap max-h-64 overflow-y-auto">
                            {suggestion}
                        </div>
                    )}
                </div>

                <div className="px-5 pb-4 flex justify-end">
                    <button onClick={onClose}
                        className="px-5 py-2 text-sm font-sans rounded-lg border border-[#B3B0A6] text-[#8299A8] hover:bg-[#F4F4F1] transition-colors">
                        關閉
                    </button>
                </div>
            </div>
        </div>
    );
}

// ── BatchRow：批次內單一題目列 ────────────────────────────────────────────
function BatchRow({ exam, isSelected, onToggle, onView, onEdit, onExportSingle,
    onDelete, onImprove, deleting, isDuplicate }) {
    const stem  = getStemText(exam);
    const type  = exam.questionType || 'single';
    const label = TYPE_LABELS[type] || '單選';
    const color = TYPE_COLORS[type]  || TYPE_COLORS.single;

    // #5 品質指標
    // 答案 AI 沒辦法確定的題目：直接寫「請確認答案」，滑過去看原因（例如 AI 另外算一次得到 B，和題目給的 A 不一樣）
    const why = (exam.feedbackLog || []).filter(f => f && f.isValid === false).map(f => f.feedbackMessage).pop();
    const qualityIcon = exam.isValid === true
        ? <CheckCircle2 className="w-3 h-3 text-[#9CB39E] flex-shrink-0" title="AI 驗算過，答案沒問題" />
        : exam.isValid === false
        ? <span className="flex-shrink-0 text-[12.5px] leading-none px-1.5 py-1 rounded bg-[#FBEFEE] text-[#9A4F47] font-sans whitespace-nowrap"
                title={why || '答案 AI 沒辦法確定，請老師確認'}>請確認答案</span>
        : null;

    return (
        <div
            className={`flex items-center gap-2.5 px-4 py-2.5 hover:bg-[#FAFAF9] border-b last:border-b-0 transition-colors cursor-pointer ${
                isSelected ? 'bg-[#8299A8]/5' : ''
            }`}
            onClick={() => onToggle(exam.id)}
        >
            {/* 勾選 */}
            <div onClick={e => e.stopPropagation()} className="flex-shrink-0">
                {isSelected
                    ? <CheckSquare className="w-3.5 h-3.5 text-[#8299A8]" />
                    : <Square      className="w-3.5 h-3.5 text-[#C8C5BE]" />
                }
            </div>

            {/* #5 品質 */}
            {qualityIcon}

            {/* 課綱：這題考哪一條學習內容（滑過去看內容） */}
            {exam.content?.syllabus?.code && (
                <span className="flex-shrink-0 text-[12.5px] leading-none px-1.5 py-1 rounded bg-[#F4F4F1] text-[#8A8790] font-mono"
                      title={`108 課綱 ${exam.content.syllabus.code}：${exam.content.syllabus.text || ''}`}>
                    {exam.content.syllabus.code}
                </span>
            )}

            {/* 題型標籤 */}
            <span className={`flex-shrink-0 text-xs px-1.5 py-0.5 rounded font-sans ${color}`}>
                {label}
            </span>

            {/* #3 重複警告 */}
            {isDuplicate && (
                <span title="疑似重複題目" className="flex-shrink-0">
                    <AlertTriangle className="w-3 h-3 text-amber-400" />
                </span>
            )}

            {/* 題幹預覽 */}
            <span className="flex-1 text-sm text-[#5D5963] font-sans truncate">
                {stem || exam.title || '（無題幹）'}
            </span>

            {/* #4 108課綱 Bloom 層次 */}
            {exam.bloomLevel && (
                <span className={`flex-shrink-0 text-[12px] px-1.5 py-0.5 rounded-full font-sans border ${
                    BLOOM_COLORS[exam.bloomLevel] || 'bg-gray-50 text-gray-500 border-gray-200'
                }`}>
                    {exam.bloomLevel}
                </span>
            )}

            {/* 難度 */}
            {exam.difficultyLevel > 0 && (
                <span className="text-xs text-[#D4CFA8] font-sans flex-shrink-0 tracking-tighter">
                    {'★'.repeat(exam.difficultyLevel)}
                </span>
            )}

            {/* 操作按鈕 */}
            <div
                className="flex items-center gap-0.5 flex-shrink-0"
                onClick={e => e.stopPropagation()}
            >
                <button onClick={() => onView(exam)}
                    title="查看" className="p-1.5 rounded hover:bg-[#F4F4F1] text-[#C8C5BE] hover:text-[#8299A8] transition-colors">
                    <Eye className="w-3.5 h-3.5" />
                </button>
                <button onClick={() => onEdit(exam)}
                    title="編輯" className="p-1.5 rounded hover:bg-[#EEF5EE] text-[#C8C5BE] hover:text-[#9CB39E] transition-colors">
                    <Edit3 className="w-3.5 h-3.5" />
                </button>
                {/* #8 AI 修題建議 */}
                <button onClick={() => onImprove(exam)}
                    title="AI 修題建議" className="p-1.5 rounded hover:bg-[#F0EEF8] text-[#C8C5BE] hover:text-[#8299A8] transition-colors">
                    <Sparkles className="w-3.5 h-3.5" />
                </button>
                <button onClick={() => onExportSingle(exam.id)}
                    title="單題排版" className="p-1.5 rounded hover:bg-[#F4F4F1] text-[#C8C5BE] hover:text-[#5D5963] transition-colors">
                    <Layout className="w-3.5 h-3.5" />
                </button>
                <button
                    onClick={async () => { if (await confirmDialog('確定要刪除這道題目嗎？', { detail: '刪除後沒辦法復原。' })) onDelete(exam.id); }}
                    disabled={deleting}
                    title="刪除"
                    className="p-1.5 rounded hover:bg-red-50 text-[#C8C5BE] hover:text-[#BA8781] transition-colors disabled:opacity-40"
                >
                    {deleting ? <Loader className="w-3.5 h-3.5 animate-spin" /> : <Trash2 className="w-3.5 h-3.5" />}
                </button>
            </div>
        </div>
    );
}

// ── BatchCard：批次卡片 ──────────────────────────────────────────────────
function BatchCard({ batch, selectedIds, duplicateIds, onToggleBatch, onToggleItem,
    openEditor, onSavePaper, savingPaper, onView, onEdit, onImprove, onDelete, deletingId }) {

    const [collapsed, setCollapsed] = useState(false);
    const allSelected  = batch.exams.length > 0 && batch.exams.every(e => selectedIds.has(e.id));
    const someSelected = batch.exams.some(e => selectedIds.has(e.id));
    const typeStats    = getTypeStats(batch.exams);

    return (
        <div className="morandi-card overflow-hidden">
            {/* 批次標題列 */}
            <div
                className="flex items-center gap-3 px-4 py-3 bg-[#F9F8F6] hover:bg-[#F2F0EC] cursor-pointer transition-colors select-none"
                onClick={() => setCollapsed(v => !v)}
            >
                {/* 全選此批 */}
                <div onClick={e => e.stopPropagation()} className="flex-shrink-0">
                    <input
                        type="checkbox"
                        className="accent-[#8299A8] w-3.5 h-3.5 cursor-pointer"
                        checked={allSelected}
                        ref={el => { if (el) el.indeterminate = someSelected && !allSelected; }}
                        onChange={() => onToggleBatch(batch.exams, !allSelected)}
                    />
                </div>

                {/* 折疊圖示 */}
                {collapsed
                    ? <ChevronRight className="w-4 h-4 text-[#B3B0A6] flex-shrink-0" />
                    : <ChevronDown  className="w-4 h-4 text-[#B3B0A6] flex-shrink-0" />
                }

                {/* 批次資訊 */}
                <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                        {batch.isLegacy
                            ? <span className="text-sm font-medium text-[#B3B0A6] font-sans">舊有資料</span>
                            : <>
                                <span className="text-sm font-medium text-[#5D5963] font-sans">
                                    {batch.subject}
                                    {batch.grade && <span className="text-[#B3B0A6] text-xs ml-1">{batch.grade}</span>}
                                </span>
                                {batch.topic && (
                                    <span className="text-xs text-[#8299A8] font-sans bg-[#8299A8]/10 px-1.5 py-0.5 rounded-full truncate max-w-[180px]">
                                        {batch.topic}
                                    </span>
                                )}
                            </>
                        }
                        {/* 題型分佈 */}
                        {Object.entries(typeStats).map(([t, n]) => (
                            <span key={t} className={`text-xs px-1.5 py-0.5 rounded font-sans ${TYPE_COLORS[t] || 'bg-gray-100 text-gray-600'}`}>
                                {TYPE_LABELS[t] || t}×{n}
                            </span>
                        ))}
                    </div>
                    <div className="text-xs text-[#B3B0A6] font-sans mt-0.5 flex items-center gap-2 flex-wrap">
                        <span>{formatDateTime(batch.createdAt)}</span>
                        <span>·</span>
                        <span>共 {batch.exams.length} 題</span>
                        {/* #4 Bloom 層次 */}
                        {batch.bloomLevel && (
                            <span className={`px-1.5 py-0.5 rounded-full border text-[12px] font-sans ${
                                BLOOM_COLORS[batch.bloomLevel] || 'bg-gray-50 text-gray-500 border-gray-200'
                            }`}>
                                {batch.bloomLevel}
                            </span>
                        )}
                        {/* #3 重複題目警告 */}
                        {batch.exams.some(e => duplicateIds.has(e.id)) && (
                            <span className="flex items-center gap-0.5 text-amber-500 font-sans text-[12px]">
                                <AlertTriangle className="w-3 h-3" />
                                含疑似重複題
                            </span>
                        )}
                    </div>
                </div>

                {/* 存成考卷（放進教材庫，備課直接選）／匯出此批 */}
                <div onClick={e => e.stopPropagation()} className="flex-shrink-0 flex items-center gap-1.5">
                    <button
                        onClick={() => onSavePaper(batch.exams.map(e => e.id), batch)}
                        disabled={savingPaper}
                        title="把這批題目存成一份考卷，放進教材庫的「考卷」，備課時直接選（答案會一起帶入答案卡）"
                        className="flex items-center gap-1 text-xs font-sans px-2.5 py-1.5 rounded-lg border border-[#C9A95B] text-[#9A6B2F] hover:bg-[#E5D298]/40 transition-colors disabled:opacity-50"
                    >
                        {savingPaper ? <Loader className="w-3 h-3 animate-spin" /> : <FileCheck2 className="w-3 h-3" />}
                        存成考卷
                    </button>
                    <button
                        onClick={() => openEditor(batch.exams.map(e => e.id))}
                        className="flex items-center gap-1 text-xs font-sans px-2.5 py-1.5 rounded-lg border border-[#8299A8] text-[#8299A8] hover:bg-[#8299A8] hover:text-white transition-colors"
                    >
                        <Layers className="w-3 h-3" />
                        匯出此批
                    </button>
                </div>
            </div>

            {/* 題目列 */}
            {!collapsed && (
                <div className="divide-y divide-[#F0EEE9]">
                    {batch.exams.map(exam => (
                        <BatchRow
                            key={exam.id}
                            exam={exam}
                            isSelected={selectedIds.has(exam.id)}
                            isDuplicate={duplicateIds.has(exam.id)}
                            onToggle={onToggleItem}
                            onView={onView}
                            onEdit={onEdit}
                            onImprove={onImprove}
                            onExportSingle={id => openEditor([id])}
                            onDelete={onDelete}
                            deleting={deletingId === exam.id}
                        />
                    ))}
                </div>
            )}
        </div>
    );
}

// ── 主元件 ────────────────────────────────────────────────────────────────
export default function DashboardView({ setCurrentView, openEditor }) {
    const [exams,        setExams]        = useState([]);
    const [loading,      setLoading]      = useState(true);
    const [error,        setError]        = useState('');
    const [detailExam,   setDetailExam]   = useState(null);
    const [editExam,     setEditExam]     = useState(null);
    const [improveExam,  setImproveExam]  = useState(null); // #8
    const [deletingId,   setDeletingId]   = useState(null);
    const [searchText,   setSearchText]   = useState('');
    const [filterBloom,  setFilterBloom]  = useState('全部');
    const [filterDifficulty, setFilterDifficulty] = useState(0);
    const [showFilters,  setShowFilters]  = useState(false);
    const [selectedIds,  setSelectedIds]  = useState(new Set());
    const [bulkDeleting, setBulkDeleting] = useState(false);

    useEffect(() => { loadExams(); }, []);

    const loadExams = async () => {
        setLoading(true);
        setError('');
        setSelectedIds(new Set());
        try {
            const data = await ExamService.getAllExams();
            setExams(data);
        } catch (err) {
            setError(friendlyError(err, '無法載入題庫，請稍後再試。'));
        } finally {
            setLoading(false);
        }
    };

    const handleDelete = async (id) => {
        setDeletingId(id);
        try {
            await ExamService.deleteExam(id);
            setExams(prev => prev.filter(e => e.id !== id));
            setSelectedIds(prev => { const s = new Set(prev); s.delete(id); return s; });
        } catch (err) {
            alertDialog(friendlyError(err, '刪除失敗，請稍後再試。'));
        } finally {
            setDeletingId(null);
        }
    };

    // 題目存成一份考卷（教材庫的「考卷」），答案一起存成答案卡；備課選這份就直接帶入
    const [savingPaper, setSavingPaper] = useState(null); // 正在存的是哪一批（或 'selected'）
    const savePaper = async (ids, key = 'selected') => {
        if (!ids.length || savingPaper) return;
        setSavingPaper(key);
        try {
            const m = await MaterialService.saveExamsAsPaper(ids);
            if (key === 'selected') setSelectedIds(new Set());
            await alertDialog(`已存成考卷「${m.filename}」`, {
                detail: `放在教材庫的「考卷」（${m.subject || '未分類'}）。備課時選這份考卷，答案會自動帶入答案卡；上課時也可以直接打開給學生看。`,
            });
        } catch (e) {
            await alertDialog('存成考卷失敗', { detail: friendlyError(e) });
        } finally { setSavingPaper(null); }
    };

    const handleBulkDelete = async () => {
        if (!(await confirmDialog(`確定要刪除選取的 ${selectedIds.size} 道題目嗎？`, { detail: '刪除後沒辦法復原。' }))) return;
        setBulkDeleting(true);
        try {
            await Promise.all([...selectedIds].map(id => ExamService.deleteExam(id)));
            setExams(prev => prev.filter(e => !selectedIds.has(e.id)));
            setSelectedIds(new Set());
        } catch (err) {
            alertDialog(friendlyError(err, '有些題目刪除失敗，請稍後再試。'));
            await loadExams();
        } finally {
            setBulkDeleting(false);
        }
    };

    const handleSaved = (updated) => {
        setExams(prev => prev.map(e => e.id === updated.id ? updated : e));
    };

    const toggleItem = (id) => {
        setSelectedIds(prev => { const s = new Set(prev); s.has(id) ? s.delete(id) : s.add(id); return s; });
    };

    const toggleBatch = (batchExams, select) => {
        setSelectedIds(prev => {
            const s = new Set(prev);
            batchExams.forEach(e => select ? s.add(e.id) : s.delete(e.id));
            return s;
        });
    };

    // ── #3 重複題目偵測（依題幹前段比對）──────────────────────────────
    const duplicateIds = findDuplicates(exams);

    // ── 是否在篩選模式 ──────────────────────────────────────────────────
    const isFiltering = !!(searchText || filterBloom !== '全部' || filterDifficulty > 0);

    const filtered = exams.filter(exam => {
        if (searchText && !exam.title?.toLowerCase().includes(searchText.toLowerCase())
            && !exam.topic?.toLowerCase().includes(searchText.toLowerCase())
            && !(getStemText(exam) || '').toLowerCase().includes(searchText.toLowerCase())
            && !exam.subject?.toLowerCase().includes(searchText.toLowerCase())) return false;
        if (filterBloom !== '全部' && exam.bloomLevel !== filterBloom) return false;
        if (filterDifficulty > 0 && exam.difficultyLevel !== filterDifficulty) return false;
        return true;
    });

    const batches = makeBatches(isFiltering ? filtered : exams);

    const allFilteredSelected = filtered.length > 0 && filtered.every(e => selectedIds.has(e.id));
    const toggleSelectAll = () => {
        if (allFilteredSelected) {
            setSelectedIds(prev => { const s = new Set(prev); filtered.forEach(e => s.delete(e.id)); return s; });
        } else {
            setSelectedIds(prev => { const s = new Set(prev); filtered.forEach(e => s.add(e.id)); return s; });
        }
    };

    // ── Render ──────────────────────────────────────────────────────────
    return (
        <div className="max-w-5xl mx-auto">
            {/* Header */}
            <div className="flex items-center justify-between mb-5">
                <div>
                    <h2 className="text-2xl font-bold text-[#5D5963]">個人題庫</h2>
                    <p className="text-sm text-[#B3B0A6] font-sans mt-0.5">
                        共 {exams.length} 道題目
                        {selectedIds.size > 0 && (
                            <span className="ml-2 text-[#8299A8]">・已選 {selectedIds.size} 題</span>
                        )}
                        {duplicateIds.size > 0 && (
                            <span className="ml-2 text-amber-500 flex-shrink-0 inline-flex items-center gap-1">
                                <AlertTriangle className="w-3 h-3 inline" />
                                偵測到 {duplicateIds.size} 題疑似重複
                            </span>
                        )}
                    </p>
                </div>
                <div className="flex items-center gap-2">
                    <button
                        onClick={() => openEditor && openEditor([])}
                        className="flex items-center gap-1.5 text-sm font-sans px-3 py-2 rounded-lg border border-[#8299A8] text-[#8299A8] hover:bg-[#8299A8] hover:text-white transition-colors"
                    >
                        <Layout className="w-4 h-4" />
                        排版出卷
                    </button>
                    <button onClick={loadExams}
                        className="p-2 rounded-lg text-[#8299A8] hover:text-[#5D5963] hover:bg-[#E8E6E1] transition-colors">
                        <RefreshCw className="w-4 h-4" />
                    </button>
                </div>
            </div>

            {/* #9 覆蓋率統計 */}
            {!loading && exams.length > 0 && <CoverageStats exams={exams} />}

            {/* Search + Filter */}
            {!loading && exams.length > 0 && (
                <div className="mb-4 space-y-2">
                    <div className="flex gap-2">
                        <div className="relative flex-1">
                            <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-[#B3B0A6]" />
                            <input
                                type="text"
                                placeholder="搜尋題目內容、主題、科目…"
                                className="w-full pl-9 pr-8 py-2 border border-[#B3B0A6] rounded-lg font-sans text-sm focus:outline-none focus:border-[#8299A8] bg-white"
                                value={searchText}
                                onChange={e => setSearchText(e.target.value)}
                            />
                            {searchText && (
                                <button onClick={() => setSearchText('')}
                                    className="absolute right-3 top-1/2 -translate-y-1/2 text-[#B3B0A6] hover:text-[#5D5963]">
                                    <X className="w-3.5 h-3.5" />
                                </button>
                            )}
                        </div>
                        <button
                            onClick={() => setShowFilters(!showFilters)}
                            className={`flex items-center gap-1.5 text-sm font-sans px-3 py-2 rounded-lg border transition-colors ${
                                showFilters || filterBloom !== '全部' || filterDifficulty > 0
                                    ? 'bg-[#8299A8] text-white border-[#8299A8]'
                                    : 'border-[#B3B0A6] text-[#8299A8] hover:border-[#8299A8]'
                            }`}
                        >
                            <SlidersHorizontal className="w-4 h-4" />篩選
                        </button>
                    </div>

                    {showFilters && (
                        <div className="bg-white rounded-xl border border-[#E8E6E1] p-4 space-y-3">
                            <div>
                                <label className="text-xs text-[#8299A8] font-sans block mb-2">認知層次（108課綱）</label>
                                <div className="flex flex-wrap gap-1.5">
                                    {BLOOM_OPTIONS.map(b => (
                                        <button key={b} onClick={() => setFilterBloom(b)}
                                            className={`text-xs px-3 py-1 rounded-full font-sans border transition-colors ${
                                                filterBloom === b ? 'bg-[#8299A8] text-white border-[#8299A8]'
                                                    : 'bg-white text-[#5D5963] border-[#B3B0A6] hover:border-[#8299A8]'
                                            }`}>{b}</button>
                                    ))}
                                </div>
                            </div>
                            <div>
                                <label className="text-xs text-[#8299A8] font-sans block mb-2">
                                    難度：{filterDifficulty === 0 ? '全部' : '★'.repeat(filterDifficulty) + '☆'.repeat(5 - filterDifficulty)}
                                </label>
                                <div className="flex gap-1.5">
                                    <button onClick={() => setFilterDifficulty(0)}
                                        className={`text-xs px-3 py-1 rounded-full font-sans border transition-colors ${
                                            filterDifficulty === 0 ? 'bg-[#8299A8] text-white border-[#8299A8]' : 'bg-white text-[#5D5963] border-[#B3B0A6]'
                                        }`}>全部</button>
                                    {[1,2,3,4,5].map(d => (
                                        <button key={d} onClick={() => setFilterDifficulty(d)}
                                            className={`text-xs px-2 py-1 rounded-full font-sans border transition-colors ${
                                                filterDifficulty === d ? 'bg-[#E5D298] text-[#5D5963] border-[#E5D298]' : 'bg-white text-[#5D5963] border-[#B3B0A6]'
                                            }`}>{'★'.repeat(d)}</button>
                                    ))}
                                </div>
                            </div>
                            {(filterBloom !== '全部' || filterDifficulty > 0) && (
                                <button onClick={() => { setFilterBloom('全部'); setFilterDifficulty(0); }}
                                    className="text-xs text-[#BA8781] font-sans hover:underline">清除篩選</button>
                            )}
                        </div>
                    )}
                </div>
            )}

            {/* 多選操作列 */}
            {selectedIds.size > 0 && (
                <div className="mb-3 flex items-center gap-3 bg-[#8299A8]/10 border border-[#8299A8]/30 rounded-xl px-4 py-2.5">
                    <span className="text-xs text-[#8299A8] font-sans">已選 {selectedIds.size} 題</span>
                    <div className="flex items-center gap-2 ml-auto">
                        <button
                            onClick={() => savePaper([...selectedIds])}
                            disabled={!!savingPaper}
                            className="flex items-center gap-1.5 text-xs font-sans px-3 py-1.5 rounded-lg border border-[#C9A95B] text-[#9A6B2F] hover:bg-[#E5D298]/40 transition-colors disabled:opacity-50"
                        >
                            {savingPaper === 'selected' ? <Loader className="w-3.5 h-3.5 animate-spin" /> : <FileCheck2 className="w-3.5 h-3.5" />}
                            存成考卷（{selectedIds.size}）
                        </button>
                        <button
                            onClick={() => { openEditor && openEditor([...selectedIds]); setSelectedIds(new Set()); }}
                            className="flex items-center gap-1.5 text-xs font-sans px-3 py-1.5 rounded-lg border border-[#8299A8] text-[#8299A8] hover:bg-[#8299A8] hover:text-white transition-colors"
                        >
                            <Layers className="w-3.5 h-3.5" />
                            排版出卷（{selectedIds.size}）
                        </button>
                        <button
                            onClick={handleBulkDelete}
                            disabled={bulkDeleting}
                            className="flex items-center gap-1.5 text-xs font-sans px-3 py-1.5 rounded-lg border border-[#BA8781] text-[#BA8781] hover:bg-[#BA8781] hover:text-white transition-colors disabled:opacity-50"
                        >
                            {bulkDeleting ? <Loader className="w-3.5 h-3.5 animate-spin" /> : <Trash2 className="w-3.5 h-3.5" />}
                            刪除（{selectedIds.size}）
                        </button>
                        <button onClick={() => setSelectedIds(new Set())} className="text-[#B3B0A6] hover:text-[#5D5963]">
                            <X className="w-4 h-4" />
                        </button>
                    </div>
                </div>
            )}

            {/* 狀態：載入中 */}
            {loading && (
                <div className="flex items-center justify-center py-24">
                    <Loader className="w-8 h-8 text-[#8299A8] animate-spin" />
                </div>
            )}

            {/* 狀態：錯誤 */}
            {!loading && error && (
                <div className="morandi-card p-8 text-center">
                    <p className="text-[#BA8781] font-sans">{error}</p>
                    <button onClick={loadExams} className="mt-3 text-sm text-[#8299A8] font-sans hover:underline">重試</button>
                </div>
            )}

            {/* 狀態：空題庫 */}
            {!loading && !error && exams.length === 0 && (
                <div className="morandi-card p-16 text-center">
                    <FileText className="w-12 h-12 text-[#B3B0A6] mx-auto mb-4" />
                    <h3 className="text-lg font-bold text-[#5D5963] mb-2">題庫尚無資料</h3>
                    <p className="text-[#8299A8] font-sans text-sm mb-6">請先上傳講義並進行 AI 智能命題</p>
                    <button onClick={() => setCurrentView('upload')}
                        className="glow-btn-blue px-6 py-2 rounded-lg font-sans font-medium inline-flex items-center gap-2">
                        <UploadCloud className="w-4 h-4" />前往上傳講義
                    </button>
                </div>
            )}

            {/* 篩選後無結果 */}
            {!loading && !error && exams.length > 0 && isFiltering && filtered.length === 0 && (
                <div className="morandi-card p-12 text-center">
                    <Search className="w-10 h-10 text-[#B3B0A6] mx-auto mb-3" />
                    <p className="text-[#8299A8] font-sans text-sm">找不到符合條件的題目</p>
                    <button onClick={() => { setSearchText(''); setFilterBloom('全部'); setFilterDifficulty(0); }}
                        className="mt-2 text-sm text-[#8299A8] font-sans hover:underline">清除所有篩選</button>
                </div>
            )}

            {/* ── 篩選模式 ─────────────────────────────────────────────── */}
            {!loading && !error && isFiltering && filtered.length > 0 && (
                <>
                    <div className="flex items-center gap-2 mb-2 px-1">
                        <button onClick={toggleSelectAll}
                            className="flex items-center gap-1.5 text-xs font-sans text-[#B3B0A6] hover:text-[#8299A8] transition-colors">
                            {allFilteredSelected
                                ? <CheckSquare className="w-4 h-4 text-[#8299A8]" />
                                : <Square className="w-4 h-4" />
                            }
                            全選（{filtered.length} 題）
                        </button>
                        <span className="text-xs text-[#B3B0A6] font-sans ml-auto">
                            搜尋結果：{filtered.length} 題
                        </span>
                    </div>
                    <div className="morandi-card overflow-hidden divide-y divide-[#F0EEE9]">
                        {filtered.map(exam => (
                            <BatchRow
                                key={exam.id}
                                exam={exam}
                                isSelected={selectedIds.has(exam.id)}
                                isDuplicate={duplicateIds.has(exam.id)}
                                onToggle={toggleItem}
                                onView={e => setDetailExam(e)}
                                onEdit={e => setEditExam(e)}
                                onImprove={e => setImproveExam(e)}
                                onExportSingle={id => openEditor && openEditor([id])}
                                onDelete={handleDelete}
                                deleting={deletingId === exam.id}
                            />
                        ))}
                    </div>
                </>
            )}

            {/* ── 批次模式 ─────────────────────────────────────────────── */}
            {!loading && !error && !isFiltering && exams.length > 0 && (
                <div className="space-y-3">
                    {batches.map(batch => (
                        <BatchCard
                            key={batch.id}
                            batch={batch}
                            onSavePaper={(ids) => savePaper(ids, batch.id)}
                            savingPaper={savingPaper === batch.id}
                            selectedIds={selectedIds}
                            duplicateIds={duplicateIds}
                            onToggleBatch={toggleBatch}
                            onToggleItem={toggleItem}
                            openEditor={ids => openEditor && openEditor(ids)}
                            onView={e => setDetailExam(e)}
                            onEdit={e => setEditExam(e)}
                            onImprove={e => setImproveExam(e)}
                            onDelete={handleDelete}
                            deletingId={deletingId}
                        />
                    ))}
                </div>
            )}

            {/* Modals */}
            {detailExam && (
                <ExamDetailModal exam={detailExam} onClose={() => setDetailExam(null)}
                    onEdit={e => setEditExam(e)} onDelete={handleDelete}
                    onExportEditor={id => openEditor && openEditor([id])} />
            )}
            {editExam && (
                <ExamEditModal exam={editExam} onClose={() => setEditExam(null)} onSaved={handleSaved} />
            )}
            {/* #8 AI 修題建議 Modal */}
            {improveExam && (
                <ImproveSuggestionModal exam={improveExam} onClose={() => setImproveExam(null)} />
            )}
        </div>
    );
}
