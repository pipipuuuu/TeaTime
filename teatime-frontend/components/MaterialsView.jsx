import React, { useState, useEffect, useRef, useCallback } from 'react';
import { UploadCloud, Trash2, BookOpen, FileText, Loader, ChevronDown, ChevronUp } from 'lucide-react';
import { MaterialService } from '../services/api.js';

const SUBJECT_OPTIONS = ['國文', '數學', '英文', '自然科學', '物理', '化學', '生物', '歷史', '地理', '公民', '社會'];
const GRADE_OPTIONS   = ['國一', '國二', '國三', '高一', '高二', '高三'];

function formatSize(bytes) {
    if (!bytes) return '';
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

function formatDate(iso) {
    if (!iso) return '';
    return new Date(iso).toLocaleDateString('zh-TW', { month: 'short', day: 'numeric', year: 'numeric' });
}

function MaterialCard({ mat, onDelete, expanded, onToggle }) {
    return (
        <div className="bg-white rounded-xl border border-[#E8E6E1] p-4 flex flex-col gap-2">
            <div className="flex items-start justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0">
                    <FileText className="w-4 h-4 text-[#8299A8] flex-shrink-0" />
                    <span className="font-medium text-[#5D5963] text-sm truncate">{mat.filename}</span>
                </div>
                <div className="flex items-center gap-1 flex-shrink-0">
                    <button
                        onClick={onToggle}
                        className="p-1.5 rounded-lg text-[#B3B0A6] hover:text-[#8299A8] hover:bg-[#F4F4F1] transition-colors"
                        title="預覽內容"
                    >
                        {expanded ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
                    </button>
                    <button
                        onClick={() => onDelete(mat.id)}
                        className="p-1.5 rounded-lg text-[#B3B0A6] hover:text-red-400 hover:bg-red-50 transition-colors"
                        title="刪除"
                    >
                        <Trash2 className="w-4 h-4" />
                    </button>
                </div>
            </div>

            <div className="flex flex-wrap gap-1.5 text-xs">
                {mat.subject && (
                    <span className="px-2 py-0.5 rounded-full bg-[#8299A8]/10 text-[#8299A8] font-medium">{mat.subject}</span>
                )}
                {mat.grade && (
                    <span className="px-2 py-0.5 rounded-full bg-[#8299A8]/10 text-[#8299A8] font-medium">{mat.grade}</span>
                )}
                {mat.fileSize && (
                    <span className="px-2 py-0.5 rounded-full bg-[#F4F4F1] text-[#B3B0A6]">{formatSize(mat.fileSize)}</span>
                )}
                {mat.contentLength > 0 && (
                    <span className="px-2 py-0.5 rounded-full bg-[#F4F4F1] text-[#B3B0A6]">{mat.contentLength.toLocaleString()} 字</span>
                )}
                {mat.createdAt && (
                    <span className="px-2 py-0.5 rounded-full bg-[#F4F4F1] text-[#B3B0A6]">{formatDate(mat.createdAt)}</span>
                )}
            </div>

            {expanded && mat.contentPreview && (
                <p className="text-xs text-[#5D5963] bg-[#F4F4F1] rounded-lg p-3 leading-relaxed whitespace-pre-wrap break-words">
                    {mat.contentPreview}{mat.contentLength > 200 ? '…' : ''}
                </p>
            )}
        </div>
    );
}

export default function MaterialsView() {
    const [materials, setMaterials] = useState([]);
    const [loading, setLoading]     = useState(true);
    const [uploading, setUploading] = useState(false);
    const [error, setError]         = useState('');
    const [expandedId, setExpandedId] = useState(null);
    const [dragOver, setDragOver]   = useState(false);

    const [subject, setSubject] = useState('');
    const [grade, setGrade]     = useState('');

    const fileRef = useRef(null);

    const load = useCallback(async () => {
        try {
            setLoading(true);
            const data = await MaterialService.listMaterials();
            setMaterials(data);
        } catch (e) {
            setError(e.message);
        } finally {
            setLoading(false);
        }
    }, []);

    useEffect(() => { load(); }, [load]);

    const handleFiles = useCallback(async (files) => {
        const file = files[0];
        if (!file) return;
        const ext = file.name.split('.').pop().toLowerCase();
        if (!['pdf', 'docx', 'txt', 'md'].includes(ext)) {
            setError('僅支援 PDF、DOCX、TXT、MD 格式');
            return;
        }
        setUploading(true);
        setError('');
        try {
            const mat = await MaterialService.uploadMaterial(file, subject, grade);
            setMaterials(prev => [mat, ...prev]);
        } catch (e) {
            setError(e.message);
        } finally {
            setUploading(false);
        }
    }, [subject, grade]);

    const onDrop = useCallback((e) => {
        e.preventDefault();
        setDragOver(false);
        handleFiles(e.dataTransfer.files);
    }, [handleFiles]);

    const handleDelete = async (id) => {
        if (!window.confirm('確定要刪除這份教材嗎？')) return;
        try {
            await MaterialService.deleteMaterial(id);
            setMaterials(prev => prev.filter(m => m.id !== id));
        } catch (e) {
            setError(e.message);
        }
    };

    return (
        <div className="max-w-3xl mx-auto space-y-6">
            <div>
                <h2 className="text-xl font-bold text-[#5D5963] font-sans tracking-wide">教材庫</h2>
                <p className="text-sm text-[#B3B0A6] font-sans mt-1">上傳課本或講義，出題和 AI 助教都可以直接選取使用。</p>
            </div>

            {/* 上傳區 */}
            <div className="bg-white rounded-xl border border-[#E8E6E1] p-5 space-y-4">
                <h3 className="text-sm font-semibold text-[#5D5963] font-sans">上傳新教材</h3>

                <div className="grid grid-cols-2 gap-3">
                    <div>
                        <label className="block text-xs text-[#8299A8] font-sans mb-1">科目（可選）</label>
                        <select
                            value={subject}
                            onChange={e => setSubject(e.target.value)}
                            className="w-full border border-[#B3B0A6] rounded-lg px-2.5 py-1.5 text-sm font-sans focus:outline-none focus:border-[#8299A8] bg-white"
                        >
                            <option value="">未分類</option>
                            {SUBJECT_OPTIONS.map(s => <option key={s}>{s}</option>)}
                        </select>
                    </div>
                    <div>
                        <label className="block text-xs text-[#8299A8] font-sans mb-1">年級（可選）</label>
                        <select
                            value={grade}
                            onChange={e => setGrade(e.target.value)}
                            className="w-full border border-[#B3B0A6] rounded-lg px-2.5 py-1.5 text-sm font-sans focus:outline-none focus:border-[#8299A8] bg-white"
                        >
                            <option value="">未分類</option>
                            {GRADE_OPTIONS.map(g => <option key={g}>{g}</option>)}
                        </select>
                    </div>
                </div>

                <div
                    onDragOver={e => { e.preventDefault(); setDragOver(true); }}
                    onDragLeave={() => setDragOver(false)}
                    onDrop={onDrop}
                    onClick={() => !uploading && fileRef.current?.click()}
                    className={`border-2 border-dashed rounded-xl p-8 flex flex-col items-center gap-3 cursor-pointer transition-colors ${
                        dragOver ? 'border-[#8299A8] bg-[#8299A8]/5' : 'border-[#B3B0A6] hover:border-[#8299A8] hover:bg-[#F4F4F1]'
                    } ${uploading ? 'pointer-events-none opacity-60' : ''}`}
                >
                    {uploading ? (
                        <Loader className="w-8 h-8 text-[#8299A8] animate-spin" />
                    ) : (
                        <UploadCloud className="w-8 h-8 text-[#B3B0A6]" />
                    )}
                    <div className="text-center">
                        <p className="text-sm text-[#5D5963] font-sans font-medium">
                            {uploading ? '上傳中…' : '拖放檔案到這裡，或點擊選取'}
                        </p>
                        <p className="text-xs text-[#B3B0A6] font-sans mt-0.5">支援 PDF、DOCX、TXT、MD，最大 20 MB</p>
                    </div>
                </div>
                <input
                    ref={fileRef}
                    type="file"
                    accept=".pdf,.docx,.txt,.md"
                    className="hidden"
                    onChange={e => handleFiles(e.target.files)}
                />

                {error && (
                    <p className="text-sm text-red-500 font-sans">{error}</p>
                )}
            </div>

            {/* 清單 */}
            <div className="space-y-3">
                {loading ? (
                    <div className="flex justify-center py-12">
                        <Loader className="w-6 h-6 text-[#8299A8] animate-spin" />
                    </div>
                ) : materials.length === 0 ? (
                    <div className="flex flex-col items-center gap-3 py-16 text-center">
                        <BookOpen className="w-10 h-10 text-[#B3B0A6]" />
                        <p className="text-sm text-[#B3B0A6] font-sans">還沒有教材，上傳第一份吧！</p>
                    </div>
                ) : (
                    materials.map(mat => (
                        <MaterialCard
                            key={mat.id}
                            mat={mat}
                            onDelete={handleDelete}
                            expanded={expandedId === mat.id}
                            onToggle={() => setExpandedId(prev => prev === mat.id ? null : mat.id)}
                        />
                    ))
                )}
            </div>
        </div>
    );
}
