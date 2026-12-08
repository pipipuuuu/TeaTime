// ======================================================================
// 檔案：teatime-frontend/components/ExamEditModal.jsx
// 這是什麼：修改一題題目的視窗。
// ======================================================================
import { useState, useEffect } from 'react';
import { X, Save, Loader } from 'lucide-react';
import { ExamService } from '../services/api.js';
import { friendlyError } from '../src/errors.js';

const BLOOM_OPTIONS = ['記憶', '理解', '應用', '分析', '評鑑', '創作'];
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
    return value;
}

function resolveContent(raw) {
    if (raw?.stem) return raw;
    if (raw?.rawContent) {
        let s = raw.rawContent.replace(/```(?:json)?\s*/g, '').trim();
        const start = s.indexOf('{');
        if (start !== -1) s = s.substring(start);
        const end = s.lastIndexOf('}');
        if (end !== -1) {
            try {
                const parsed = JSON.parse(s.substring(0, end + 1));
                if (parsed.stem) return parsed;
            } catch (_) {}
        }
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

export default function ExamEditModal({ exam, onClose, onSaved }) {
    const [form, setForm] = useState({
        title: '',
        bloomLevel: '',
        difficultyLevel: 1,
        stem: '',
        options: ['', '', '', ''],
        answer: 'A',
        explanation: '',
    });
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState('');

    useEffect(() => {
        if (!exam) return;
        const c = resolveContent(exam.content);
        setForm({
            title: exam.title || '',
            bloomLevel: exam.bloomLevel || '應用',
            difficultyLevel: exam.difficultyLevel || 2,
            stem: c.stem || '',
            options: Array.isArray(c.options) && c.options.length === 4
                ? [...c.options]
                : ['A. ', 'B. ', 'C. ', 'D. '],
            answer: c.answer || 'A',
            explanation: c.explanation || '',
            figure: c.figure?.image ? c.figure : null,   // 讀圖出題附的圖
        });
    }, [exam]);

    if (!exam) return null;

    const handleOptionChange = (i, val) => {
        const next = [...form.options];
        next[i] = val;
        setForm({ ...form, options: next });
    };

    const handleSave = async () => {
        if (!form.title.trim()) { setError('請填寫題目標題'); return; }
        if (!form.stem.trim()) { setError('請填寫題幹'); return; }
        setLoading(true);
        setError('');
        try {
            const updated = await ExamService.updateExam(exam.id, {
                title: form.title,
                bloomLevel: form.bloomLevel,
                difficultyLevel: form.difficultyLevel,
                content: {
                    ...resolveContent(exam.content),   // 其他欄位（題型、解題步驟…）照舊保留
                    figure: form.figure || undefined,
                    stem: form.stem,
                    options: form.options,
                    answer: form.answer,
                    explanation: form.explanation,
                },
            });
            onSaved(updated);
            onClose();
        } catch (err) {
            setError(friendlyError(err, '儲存失敗'));
        } finally {
            setLoading(false);
        }
    };

    return (
        <div className="fixed inset-0 bg-black/40 backdrop-blur-sm flex items-center justify-center z-50 p-4">
            <div className="bg-white rounded-2xl shadow-2xl w-full max-w-2xl max-h-[90vh] overflow-y-auto">
                {/* Header */}
                <div className="flex items-center justify-between p-6 border-b border-[#B3B0A6]">
                    <h2 className="text-lg font-bold text-[#5D5963]">編輯題目</h2>
                    <button onClick={onClose} className="text-[#B3B0A6] hover:text-[#5D5963]">
                        <X className="w-6 h-6" />
                    </button>
                </div>

                <div className="p-6 space-y-5">
                    {/* Title */}
                    <div>
                        <label className="block text-sm text-[#5D5963] font-sans font-medium mb-1">題目標題</label>
                        <input
                            className="w-full border border-[#B3B0A6] rounded-lg px-3 py-2 font-sans text-sm focus:outline-none focus:border-[#8299A8] bg-white"
                            value={form.title}
                            onChange={e => setForm({ ...form, title: e.target.value })}
                        />
                    </div>

                    {/* Bloom + Difficulty */}
                    <div className="grid grid-cols-2 gap-4">
                        <div>
                            <label className="block text-sm text-[#5D5963] font-sans font-medium mb-1">認知層次 (Bloom)</label>
                            <select
                                className="w-full border border-[#B3B0A6] rounded-lg px-3 py-2 font-sans text-sm focus:outline-none focus:border-[#8299A8] bg-white"
                                value={form.bloomLevel}
                                onChange={e => setForm({ ...form, bloomLevel: e.target.value })}
                            >
                                {BLOOM_OPTIONS.map(b => <option key={b} value={b}>{b}</option>)}
                            </select>
                        </div>
                        <div>
                            <label className="block text-sm text-[#5D5963] font-sans font-medium mb-1">
                                難度：{'★'.repeat(form.difficultyLevel)}{'☆'.repeat(5 - form.difficultyLevel)}
                            </label>
                            <input
                                type="range" min="1" max="5" step="1"
                                className="w-full accent-[#8299A8]"
                                value={form.difficultyLevel}
                                onChange={e => setForm({ ...form, difficultyLevel: parseInt(e.target.value) })}
                            />
                            <div className="flex justify-between text-xs text-[#B3B0A6] font-sans mt-0.5">
                                <span>基礎</span><span>進階</span>
                            </div>
                        </div>
                    </div>

                    {/* Stem */}
                    <div>
                        <label className="block text-sm text-[#5D5963] font-sans font-medium mb-1">題幹</label>
                        <textarea
                            rows={4}
                            className="w-full border border-[#B3B0A6] rounded-lg px-3 py-2 font-sans text-sm focus:outline-none focus:border-[#8299A8] bg-white resize-y"
                            value={form.stem}
                            onChange={e => setForm({ ...form, stem: e.target.value })}
                            placeholder="請輸入完整題幹（含情境描述）"
                        />
                        {form.figure?.image && (
                            <div className="mt-2 flex items-start gap-2">
                                <img src={form.figure.image} alt="題目附圖"
                                     className="max-h-48 max-w-[70%] rounded-lg border border-[#E5E3DC]" />
                                <button type="button" onClick={() => setForm({ ...form, figure: null })}
                                        className="text-xs font-sans text-red-500 hover:text-red-700 border border-red-200 rounded px-2 py-1">
                                    移除附圖
                                </button>
                            </div>
                        )}
                    </div>

                    {/* Options */}
                    <div>
                        <label className="block text-sm text-[#5D5963] font-sans font-medium mb-2">選項（選擇正確答案）</label>
                        <div className="space-y-2">
                            {OPTION_LABELS.map((letter, i) => (
                                <div key={letter} className="flex items-center gap-2">
                                    <button
                                        type="button"
                                        onClick={() => setForm({ ...form, answer: letter })}
                                        className={`flex-shrink-0 w-8 h-8 rounded-full font-sans font-bold text-sm transition-colors ${
                                            form.answer === letter
                                                ? 'bg-[#9CB39E] text-white'
                                                : 'bg-[#F4F4F1] text-[#8299A8] hover:bg-[#8299A8]/20'
                                        }`}
                                    >
                                        {letter}
                                    </button>
                                    <input
                                        className="flex-1 border border-[#B3B0A6] rounded-lg px-3 py-1.5 font-sans text-sm focus:outline-none focus:border-[#8299A8] bg-white"
                                        value={form.options[i]}
                                        onChange={e => handleOptionChange(i, e.target.value)}
                                        placeholder={`${letter}. 選項內容`}
                                    />
                                </div>
                            ))}
                        </div>
                        <p className="text-xs text-[#B3B0A6] font-sans mt-1">點擊字母按鈕設為正確答案</p>
                    </div>

                    {/* Explanation */}
                    <div>
                        <label className="block text-sm text-[#5D5963] font-sans font-medium mb-1">解析說明</label>
                        <textarea
                            rows={3}
                            className="w-full border border-[#B3B0A6] rounded-lg px-3 py-2 font-sans text-sm focus:outline-none focus:border-[#8299A8] bg-white resize-y"
                            value={form.explanation}
                            onChange={e => setForm({ ...form, explanation: e.target.value })}
                            placeholder="請輸入詳細解析，說明正確答案及錯誤選項原因"
                        />
                    </div>

                    {error && (
                        <div className="bg-red-50 border border-red-200 rounded-lg px-3 py-2">
                            <p className="text-red-600 text-sm font-sans">{error}</p>
                        </div>
                    )}
                </div>

                {/* Footer */}
                <div className="px-6 pb-6 flex justify-end gap-3 border-t border-[#B3B0A6] pt-4">
                    <button
                        onClick={onClose}
                        className="px-5 py-2 rounded-lg font-sans text-sm text-[#8299A8] border border-[#B3B0A6] hover:bg-[#F4F4F1] transition-colors"
                    >
                        取消
                    </button>
                    <button
                        onClick={handleSave}
                        disabled={loading}
                        className="glow-btn-green px-5 py-2 rounded-lg font-sans text-sm font-medium flex items-center gap-2 disabled:opacity-60"
                    >
                        {loading ? <Loader className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
                        儲存變更
                    </button>
                </div>
            </div>
        </div>
    );
}
