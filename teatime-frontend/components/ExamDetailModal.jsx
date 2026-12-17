// ======================================================================
// 檔案：teatime-frontend/components/ExamDetailModal.jsx
// 這是什麼：題庫裡點一題跳出的詳細資料視窗（題目、選項、答案、解析）。
// ======================================================================

import { X, CheckCircle, BookOpen, Star, Calendar, Edit3, Trash2, Layout } from 'lucide-react';
import { confirmDialog } from './ConfirmDialog.jsx';
import { isScience, splitDataTable } from './examLayoutCore.js';

const BLOOM_COLORS = {
    '記憶': 'bg-blue-100 text-blue-700 border-blue-200',
    '理解': 'bg-green-100 text-green-700 border-green-200',
    '應用': 'bg-yellow-100 text-yellow-700 border-yellow-200',
    '分析': 'bg-orange-100 text-orange-700 border-orange-200',
    '評鑑': 'bg-red-100 text-red-700 border-red-200',
    '創作': 'bg-purple-100 text-purple-700 border-purple-200',
};

const OPTION_LABELS = ['A', 'B', 'C', 'D'];

function extractJsonString(src, key) {
    const keyIdx = src.indexOf(`"${key}"`);
    if (keyIdx === -1) return null;
    const colonIdx = src.indexOf(':', keyIdx);
    if (colonIdx === -1) return null;
    const quoteStart = src.indexOf('"', colonIdx);
    if (quoteStart === -1) return null;
    let value = '';
    for (let i = quoteStart + 1; i < src.length; i++) {
        if (src[i] === '\\' && i + 1 < src.length) {
            const next = src[i + 1];
            value += next === 'n' ? '\n' : next === 't' ? '\t' : next;
            i++;
        } else if (src[i] === '"') {
            return value;
        } else {
            value += src[i];
        }
    }
    return value; // truncated — return what we got
}

function resolveContent(raw) {
    if (raw?.stem) return raw;
    if (raw?.rawContent) {
        let s = raw.rawContent.replace(/```(?:json)?\s*/g, '').trim();
        const start = s.indexOf('{');
        if (start !== -1) s = s.substring(start);
        // Try full JSON parse first
        const end = s.lastIndexOf('}');
        if (end !== -1) {
            try {
                const parsed = JSON.parse(s.substring(0, end + 1));
                if (parsed.stem) return parsed;
            } catch (_) {}
        }
        // Fallback: character-level extraction (handles truncated JSON)
        const result = {};
        const stem = extractJsonString(s, 'stem');
        if (stem) result.stem = stem;
        const answer = extractJsonString(s, 'answer');
        if (answer) result.answer = answer;
        const explanation = extractJsonString(s, 'explanation');
        if (explanation) result.explanation = explanation;
        const optsM = s.match(/"options"\s*:\s*\[([\s\S]*?)\]/);
        if (optsM) {
            const opts = [...optsM[1].matchAll(/"((?:[^"\\]|\\.)*)"/g)].map(m => m[1]);
            if (opts.length > 0) result.options = opts;
        }
        if (result.stem) return result;
    }
    return raw || {};
}

export default function ExamDetailModal({ exam, onClose, onEdit, onDelete, onExportEditor }) {
    if (!exam) return null;

    const content = resolveContent(exam.content);
    const stem = content.stem || '（無題幹內容）';
    const options = Array.isArray(content.options) ? content.options : [];
    const answer = content.answer || '';
    const explanation = content.explanation || '';

    const formatDate = (dateStr) => {
        if (!dateStr) return '—';
        try {
            return new Date(dateStr).toLocaleString('zh-TW', {
                year: 'numeric', month: '2-digit', day: '2-digit',
                hour: '2-digit', minute: '2-digit',
            });
        } catch { return '—'; }
    };

    return (
        <div className="fixed inset-0 bg-black/40 backdrop-blur-sm flex items-center justify-center z-50 p-4">
            <div className="bg-white rounded-2xl shadow-2xl w-full max-w-2xl max-h-[90vh] overflow-y-auto">
                {/* Header */}
                <div className="flex items-start justify-between p-6 border-b border-[#B3B0A6]">
                    <div className="flex-1 pr-4">
                        <div className="flex items-center gap-2 mb-1">
                            {exam.bloomLevel && (
                                <span className={`text-xs px-2 py-0.5 rounded-full font-sans border ${BLOOM_COLORS[exam.bloomLevel] ?? 'bg-gray-100 text-gray-600 border-gray-200'}`}>
                                    {exam.bloomLevel}
                                </span>
                            )}
                            {exam.subject && (
                                <span className="text-xs px-2 py-0.5 rounded-full bg-[#8299A8]/10 text-[#8299A8] font-sans border border-[#8299A8]/20">
                                    {exam.subject}
                                </span>
                            )}
                            {exam.grade && (
                                <span className="text-xs text-[#B3B0A6] font-sans">{exam.grade}</span>
                            )}
                        </div>
                        <h2 className="text-lg font-bold text-[#5D5963] leading-snug">{exam.title}</h2>
                    </div>
                    <button onClick={onClose} className="text-[#B3B0A6] hover:text-[#5D5963] transition-colors flex-shrink-0">
                        <X className="w-6 h-6" />
                    </button>
                </div>

                {/* Meta */}
                <div className="px-6 py-3 bg-[#F4F4F1] border-b border-[#B3B0A6] flex items-center gap-6 text-xs font-sans text-[#8299A8]">
                    <div className="flex items-center gap-1">
                        <Star className="w-3.5 h-3.5" />
                        <span>難度：{'★'.repeat(exam.difficultyLevel || 0)}{'☆'.repeat(Math.max(0, 5 - (exam.difficultyLevel || 0)))}</span>
                    </div>
                    {exam.topic && (
                        <div className="flex items-center gap-1">
                            <BookOpen className="w-3.5 h-3.5" />
                            <span>主題：{exam.topic}</span>
                        </div>
                    )}
                    <div className="flex items-center gap-1">
                        <Calendar className="w-3.5 h-3.5" />
                        <span>{formatDate(exam.createdAt)}</span>
                    </div>
                </div>

                {/* Content */}
                <div className="p-6 space-y-5">
                    {/* 自然科題組：題材（實驗紀錄、數據表）也要看得到，小題才看得懂 */}
                    {isScience(exam.subject) && String(content.group_context || '').trim() && (
                        <div>
                            <h3 className="text-xs font-sans text-[#B3B0A6] uppercase tracking-wider mb-2">題組題材</h3>
                            <div className="text-[#5D5963] leading-relaxed bg-[#F4F4F1] rounded-lg p-4 text-sm space-y-2">
                                {(splitDataTable(content.group_context) || [{ text: content.group_context }]).map((p, k) => p.rows ? (
                                    <table key={k} className="border-collapse mx-auto bg-white">
                                        <tbody>
                                            {p.rows.map((r, ri) => (
                                                <tr key={ri}>{r.map((c, ci) => ri
                                                    ? <td key={ci} className="border border-[#8A8790] px-2 py-0.5 text-center">{c}</td>
                                                    : <th key={ci} className="border border-[#8A8790] px-2 py-0.5 text-center font-bold">{c}</th>)}</tr>
                                            ))}
                                        </tbody>
                                    </table>
                                ) : <p key={k} className="whitespace-pre-wrap">{p.text}</p>)}
                            </div>
                        </div>
                    )}
                    {/* Question stem */}
                    <div>
                        <h3 className="text-xs font-sans text-[#B3B0A6] uppercase tracking-wider mb-2">題目</h3>
                        <p className="text-[#5D5963] leading-relaxed bg-[#F4F4F1] rounded-lg p-4 text-sm">{stem}</p>
                        {content.syllabus?.code && (
                            <p className="mt-2 text-xs font-sans text-[#8A8790]">
                                <span className="font-mono bg-[#F4F4F1] rounded px-1.5 py-0.5 mr-1.5">{content.syllabus.code}</span>
                                108 課綱：{content.syllabus.text}
                            </p>
                        )}
                        {content.ai_check && (
                            // 【System 2 驗算】這題有沒有被另一個 AI 驗過、誰驗的、結果（出題時記下的）
                            <p className={`mt-2 text-xs font-sans ${content.ai_check.status === 'ok' ? 'text-[#7E9A80]'
                                : content.ai_check.status === 'na' ? 'text-[#8A8790]' : 'text-[#9A6B1F]'}`}>
                                {{ ok: '✓ AI 驗算通過', issue: '⚠ AI 驗算有疑問', unchecked: '⚠ 沒有驗算到', na: '這題不用 AI 驗算' }[content.ai_check.status] || 'AI 驗算'}
                                {content.ai_check.by ? `（${content.ai_check.how || '驗算'}：${content.ai_check.by}` : ''}
                                {content.ai_check.by && content.ai_check.made_by ? `；出題：${content.ai_check.made_by}）` : content.ai_check.by ? '）' : ''}
                                {content.ai_check.note ? `：${content.ai_check.note}` : ''}
                            </p>
                        )}
                        {content.ai_check && 'leak_by' in content.ai_check && (
                            // 題組小題：Gemini 另外判斷有沒有洩題（答案題材裡已經寫了）；沒判斷到要讓老師知道
                            <p className={`mt-1 text-xs font-sans ${content.ai_check.leak_by ? 'text-[#7E9A80]' : 'text-[#9A6B1F]'}`}>
                                {content.ai_check.leak_by
                                    ? `✓ 洩題檢查（${content.ai_check.leak_by}）：${content.ai_check.leak_note || '沒有洩題'}`
                                    : `⚠ ${content.ai_check.leak_note || 'Gemini 沒有判斷到洩題'}，請老師看一下答案是不是題材裡就寫了`}
                            </p>
                        )}
                        {content.ai_check?.program && (
                            // 程式依資料畫的圖：程式自己算過答案（哪一地最陡、哪個月最多雨…）
                            <p className="mt-1 text-xs font-sans text-[#7E9A80]">✓ {content.ai_check.program}</p>
                        )}
                        {content.ai_check?.overlap_note && (
                            // 針對弱點出題：Gemini 沒檢查到這題和同一份練習的其他題有沒有重複、互相洩題
                            <p className="mt-1 text-xs font-sans text-[#9A6B1F]">⚠ {content.ai_check.overlap_note}，請老師對照同一份的其他題看一下</p>
                        )}
                        {content.figure?.image && (
                            <img src={content.figure.image} alt="題目附圖"
                                 className="mt-3 max-h-72 max-w-full rounded-lg border border-[#E5E3DC]" />
                        )}
                    </div>

                    {/* Options */}
                    {options.length > 0 && (
                        <div>
                            <h3 className="text-xs font-sans text-[#B3B0A6] uppercase tracking-wider mb-2">選項</h3>
                            <div className="space-y-2">
                                {options.map((opt, i) => {
                                    const letter = OPTION_LABELS[i] ?? String.fromCharCode(65 + i);
                                    const isCorrect = answer === letter;
                                    return (
                                        <div key={i} className={`flex items-start gap-3 p-3 rounded-lg border text-sm font-sans transition-colors ${
                                            isCorrect
                                                ? 'bg-green-50 border-green-200 text-green-800'
                                                : 'bg-white border-[#E8E6E1] text-[#5D5963]'
                                        }`}>
                                            <div className={`flex-shrink-0 w-6 h-6 rounded-full flex items-center justify-center text-xs font-bold ${
                                                isCorrect ? 'bg-green-500 text-white' : 'bg-[#B3B0A6]/20 text-[#8299A8]'
                                            }`}>
                                                {isCorrect ? <CheckCircle className="w-4 h-4" /> : letter}
                                            </div>
                                            <span className="leading-relaxed">{opt}</span>
                                        </div>
                                    );
                                })}
                            </div>
                        </div>
                    )}

                    {/* Answer label when no options */}
                    {options.length === 0 && answer && (
                        <div>
                            <h3 className="text-xs font-sans text-[#B3B0A6] uppercase tracking-wider mb-2">答案</h3>
                            <span className="inline-block bg-green-100 text-green-800 px-3 py-1 rounded-full text-sm font-sans font-medium">{answer}</span>
                        </div>
                    )}

                    {/* Explanation */}
                    {explanation && (
                        <div>
                            <h3 className="text-xs font-sans text-[#B3B0A6] uppercase tracking-wider mb-2">解析</h3>
                            <p className="text-[#5D5963] leading-relaxed bg-blue-50 rounded-lg p-4 text-sm border border-blue-100">{explanation}</p>
                        </div>
                    )}
                </div>

                {/* Actions：有傳進來的才顯示（學生頁看弱點題目時只有刪除） */}
                <div className="px-6 pb-6 flex items-center justify-end gap-3">
                    {onExportEditor && (
                    <button
                        onClick={() => { onExportEditor(exam.id); onClose(); }}
                        className="flex items-center gap-1.5 text-sm font-sans px-4 py-2 rounded-lg border border-[#8299A8] text-[#8299A8] hover:bg-[#8299A8] hover:text-white transition-colors"
                    >
                        <Layout className="w-4 h-4" />
                        匯出排版
                    </button>
                    )}
                    {onEdit && (
                    <button
                        onClick={() => { onEdit(exam); onClose(); }}
                        className="flex items-center gap-1.5 text-sm font-sans px-4 py-2 rounded-lg border border-[#9CB39E] text-[#9CB39E] hover:bg-[#9CB39E] hover:text-white transition-colors"
                    >
                        <Edit3 className="w-4 h-4" />
                        編輯
                    </button>
                    )}
                    {onDelete && (
                    <button
                        onClick={async () => { if (await confirmDialog('確定要刪除這道題目嗎？', { detail: '刪除後沒辦法復原。' })) { onDelete(exam.id); onClose(); } }}
                        className="flex items-center gap-1.5 text-sm font-sans px-4 py-2 rounded-lg border border-[#BA8781] text-[#BA8781] hover:bg-[#BA8781] hover:text-white transition-colors"
                    >
                        <Trash2 className="w-4 h-4" />
                        刪除
                    </button>
                    )}
                </div>
            </div>
        </div>
    );
}
