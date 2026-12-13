// ======================================================================
// 檔案：teatime-frontend/components/MaterialsView.jsx
// 這是什麼：「教材庫」頁：從 Google 雲端匯入（不直接上傳，教材內容不存在 TeaTime）、依科目／年級篩選、改科目年級、刪除。
//          這裡的教材就是 library MCP server 查得到的那些（AI 出題、上課、發布作業都從這裡選）。
// 對應課程（PPT）：【第 12 週 P10、P15】RAG 的知識來源：上傳的和雲端的教材，對 AI 來說都用同一個 MCP 介面讀
// ======================================================================
import { useState, useEffect, useCallback } from 'react';
import { Trash2, BookOpen, FileText, Loader, ChevronDown, ChevronUp, Cloud, Lock, ExternalLink, Upload } from 'lucide-react';
import { MaterialService } from '../services/api.js';
import { pickDriveFiles } from '../src/auth/google.js';
import { CORE_SUBJECTS, coreSubject } from '../src/subjects.js';
import { friendlyError } from '../src/errors.js';
import { confirmDialog } from './ConfirmDialog.jsx';

const SUBJECT_OPTIONS = CORE_SUBJECTS;
const GRADE_OPTIONS   = ['國一', '國二', '國三'];
// 類別：一般教材（課本、講義、習作）和考卷（自己的、出題存的、其他 AI 出的）。備課只列考卷。
const KIND_OPTIONS    = [['material', '教材'], ['exam', '考卷']];
// 「新增教材」那一框：目前打算用內建教材，先不給老師自己加。之後要開放改成 true
const SHOW_ADD_MATERIAL = false;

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

function MaterialCard({ mat, onDelete, expanded, onToggle, onChange, onAttach }) {
    return (
        <div className="bg-white rounded-xl border border-[#E8E6E1] p-4 flex flex-col gap-2">
            <div className="flex items-start justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0">
                    {mat.source === 'drive'
                        ? <Cloud className="w-4 h-4 text-[#5B7FA6] flex-shrink-0" />
                        : <FileText className="w-4 h-4 text-[#8299A8] flex-shrink-0" />}
                    <span className="font-medium text-[#5D5963] text-sm truncate">{mat.filename}</span>
                </div>
                <div className="flex items-center gap-1 flex-shrink-0">
                    {mat.source === 'drive' && (
                        <a href={`https://drive.google.com/file/d/${encodeURIComponent(mat.driveFileId)}/view`} target="_blank" rel="noreferrer"
                           className="p-1.5 rounded-lg text-[#B3B0A6] hover:text-[#5B7FA6] hover:bg-[#F4F4F1] transition-colors" title="在 Google 雲端開啟">
                            <ExternalLink className="w-4 h-4" />
                        </a>
                    )}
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
                {mat.source === 'drive' && (
                    <span className="px-2 py-0.5 rounded-full bg-[#5B7FA6]/10 text-[#5B7FA6] font-medium">Google 雲端</span>
                )}
                <select value={mat.kind || 'material'} onChange={e => onChange(mat.id, { kind: e.target.value })} aria-label="類別"
                        className={`rounded-full px-2 py-0.5 font-medium border-0 cursor-pointer focus:outline-none focus:ring-1 focus:ring-[#8299A8] ${mat.kind === 'exam' ? 'bg-[#E5D298]/50 text-[#9A6B2F]' : 'bg-[#9CB39E]/15 text-[#5F7F62]'}`}>
                    {KIND_OPTIONS.map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                </select>
                {mat.answerKey?.length > 0 && (
                    <span className="px-2 py-0.5 rounded-full bg-[#E5D298]/30 text-[#9A6B2F]" title="從出題存的考卷：備課選這份會直接帶入答案">
                        附答案卡（{mat.answerKey.reduce((n, s) => n + s.items.length, 0)} 題）
                    </span>
                )}
                {/* 科目、年級是從檔名自動判斷的，猜錯可以直接改 */}
                <select value={coreSubject(mat.subject)} onChange={e => onChange(mat.id, { subject: e.target.value })} aria-label="科目"
                        className={`rounded-full px-2 py-0.5 font-medium border-0 cursor-pointer focus:outline-none focus:ring-1 focus:ring-[#8299A8] ${mat.subject ? 'bg-[#8299A8]/10 text-[#8299A8]' : 'bg-[#BA8781]/10 text-[#BA8781]'}`}>
                    <option value="">科目未分類</option>
                    {SUBJECT_OPTIONS.map(s => <option key={s} value={s}>{s}</option>)}
                </select>
                <select value={mat.grade || ''} onChange={e => onChange(mat.id, { grade: e.target.value })} aria-label="年級"
                        className="rounded-full px-2 py-0.5 font-medium border-0 cursor-pointer bg-[#8299A8]/10 text-[#8299A8] focus:outline-none focus:ring-1 focus:ring-[#8299A8]">
                    <option value="">年級未分類</option>
                    {GRADE_OPTIONS.map(g => <option key={g} value={g}>{g}</option>)}
                </select>
                {/* 舊教材當初只存了文字：上課看不到原本的版面，可以補上原始檔 */}
                {mat.source !== 'drive' && !mat.hasFile && !mat.answerKey?.length && (
                    <label className="px-2 py-0.5 rounded-full bg-[#BA8781]/10 text-[#BA8781] font-medium cursor-pointer hover:bg-[#BA8781]/20"
                           title="這份當初只存了文字，上課時不能翻頁、縮放。補上原始 PDF 或圖片就會照原本的版面顯示。">
                        只有文字・補上原始 PDF
                        <input type="file" accept=".pdf,.png,.jpg,.jpeg,.webp" className="hidden"
                               onChange={e => { const f = e.target.files?.[0]; e.target.value = ''; if (f) onAttach(mat.id, f); }} />
                    </label>
                )}
                {mat.fileSize && (
                    <span className="px-2 py-0.5 rounded-full bg-[#F4F4F1] text-[#B3B0A6]">{formatSize(mat.fileSize)}</span>
                )}
                {mat.createdAt && (
                    <span className="px-2 py-0.5 rounded-full bg-[#F4F4F1] text-[#B3B0A6]">{formatDate(mat.createdAt)}</span>
                )}
            </div>

            {mat.source === 'drive' && (
                <p className="text-[12.5px] text-[#B3B0A6] font-sans">檔案留在你的 Google 雲端，TeaTime 只記檔名；用的時候才讀取，不會存到我們的資料庫。刪除這裡不會刪到雲端上的檔案。</p>
            )}

            {/* 雲端教材的預覽直接由 Google 顯示（用你瀏覽器登入的 Google 帳號），不經過 TeaTime 的伺服器 */}
            {expanded && mat.source === 'drive' && (
                <div className="rounded-lg overflow-hidden border border-[#E8E6E1] bg-[#F4F4F1]">
                    <iframe title={`預覽：${mat.filename}`} src={`https://drive.google.com/file/d/${encodeURIComponent(mat.driveFileId)}/preview`}
                            className="w-full h-[70vh] border-0" allow="autoplay" />
                    <p className="text-[12.5px] text-[#B3B0A6] font-sans px-3 py-2 bg-white">
                        看不到的話，按右上角的 <ExternalLink className="w-3 h-3 inline" /> 在 Google 雲端開啟（要用匯入時的那個 Google 帳號）。
                    </p>
                </div>
            )}

            {expanded && mat.source !== 'drive' && <OriginalPreview mat={mat} />}
        </div>
    );
}

// 上傳的教材：直接顯示原始檔（PDF 用瀏覽器內建的檢視器、圖片直接顯示）；沒有原始檔（Word、文字檔、舊教材）才顯示讀到的文字
function OriginalPreview({ mat }) {
    const [state, setState] = useState({ loading: true });
    useEffect(() => {
        let alive = true, url = null;
        MaterialService.getMaterialFile(mat.id, mat)
            .then(f => {
                if (!alive) return;
                if (!f) return setState({ none: true });
                url = URL.createObjectURL(f.blob);
                setState({ url, image: (f.mimeType || '').startsWith('image/') });
            })
            .catch(e => alive && setState({ error: friendlyError(e) }));
        return () => { alive = false; if (url) URL.revokeObjectURL(url); };
    }, [mat.id, mat.hasFile]); // eslint-disable-line react-hooks/exhaustive-deps

    if (state.loading) return <div className="flex items-center gap-2 text-xs text-[#B3B0A6] py-4 justify-center"><Loader className="w-4 h-4 animate-spin" />讀取原始檔…</div>;
    if (state.url) return (
        <div className="rounded-lg overflow-hidden border border-[#E8E6E1] bg-[#F4F4F1]">
            {state.image
                ? <img src={state.url} alt={mat.filename} className="w-full max-h-[70vh] object-contain" />
                : <iframe title={`預覽：${mat.filename}`} src={state.url} className="w-full h-[70vh] border-0" />}
        </div>
    );
    return (
        <div className="space-y-1.5">
            <p className="text-[12.5px] text-[#B3B0A6] font-sans">{state.error || '這份教材沒有原始檔可以顯示，下面是讀到的文字：'}</p>
            {mat.contentPreview && (
                <p className="text-xs text-[#5D5963] bg-[#F4F4F1] rounded-lg p-3 leading-relaxed whitespace-pre-wrap break-words">
                    {mat.contentPreview}{mat.contentLength > 200 ? '…' : ''}
                </p>
            )}
        </div>
    );
}

function Chip({ label, n, active, onClick }) {
    return (
        <button onClick={onClick} disabled={!n && !active}
                className={`px-3 py-1 rounded-full text-xs font-sans border transition-colors ${active ? 'bg-[#8299A8] border-[#8299A8] text-white'
                    : n ? 'border-[#B3B0A6] text-[#5D5963] bg-white hover:bg-[#F4F4F1]' : 'border-[#E8E6E1] text-[#D5D2CA] bg-white cursor-not-allowed'}`}>
            {label}（{n}）
        </button>
    );
}

export default function MaterialsView() {
    const [materials, setMaterials] = useState([]);
    const [loading, setLoading]     = useState(true);
    const [error, setError]         = useState('');
    const [expandedId, setExpandedId] = useState(null);

    const subject = '', grade = ''; // 不讓老師先選：後端從檔名判斷科目、年級，錯了再在教材卡片上改


    // 從 Google 雲端匯入：打開 Google 的檔案選擇器，選好的檔案只把檔名和檔案 ID 記進教材庫
    const [importing, setImporting] = useState(false);
    const importFromDrive = async () => {
        setImporting(true);
        setError('');
        try {
            const files = await pickDriveFiles();
            const added = [];
            for (const f of files) added.push(await MaterialService.addDriveMaterial(f, subject, grade));
            if (added.length) setMaterials(prev => [...added, ...prev.filter(m => !added.some(a => a.id === m.id))]);
        } catch (e) {
            setError(friendlyError(e));
        } finally {
            setImporting(false);
        }
    };

    // 從電腦上傳：PDF、圖片會留原始檔，上課時照原本的版面一頁一頁顯示
    const [uploading, setUploading] = useState(false);
    const uploadFiles = (kind = '') => async (e) => {
        const files = [...(e.target.files || [])];
        e.target.value = '';
        if (!files.length) return;
        setUploading(true);
        setError('');
        try {
            for (const f of files) {
                const m = await MaterialService.uploadMaterial(f, subject, grade, kind);
                setMaterials(prev => [m, ...prev]);
            }
        } catch (err) {
            setError(friendlyError(err));
        } finally {
            setUploading(false);
        }
    };

    const load = useCallback(async () => {
        try {
            setLoading(true);
            const data = await MaterialService.listMaterials();
            setMaterials(data);
        } catch (e) {
            setError(friendlyError(e));
        } finally {
            setLoading(false);
        }
    }, []);

    useEffect(() => { load(); }, [load]);


    const handleChange = async (id, patch) => {
        try {
            const m = await MaterialService.updateMaterial(id, patch);
            setMaterials(prev => prev.map(x => (x.id === id ? m : x)));
        } catch (e) {
            setError(friendlyError(e));
        }
    };
    // 清單上方的科目、年級篩選（兩個可以一起用）
    const [filter, setFilter] = useState(null);
    const [gradeFilter, setGradeFilter] = useState(null);
    const [kindFilter, setKindFilter] = useState(null);
    const byKind = (m, k) => (k === null ? true : (m.kind || 'material') === k);
    const bySubject = (m, s) => (s === null ? true : s === '未分類' ? !m.subject : coreSubject(m.subject) === s);
    const byGrade = (m, g) => (g === null ? true : g === '未分類' ? !m.grade : m.grade === g);
    const shown = materials.filter(m => byKind(m, kindFilter) && bySubject(m, filter) && byGrade(m, gradeFilter));

    const handleAttach = async (id, file) => {
        setError('');
        try {
            const m = await MaterialService.attachMaterialFile(id, file);
            setMaterials(prev => prev.map(x => (x.id === id ? m : x)));
        } catch (e) {
            setError(friendlyError(e));
        }
    };

    const handleDelete = async (id) => {
        if (!(await confirmDialog('確定要刪除這份教材嗎？', { detail: '刪除後沒辦法復原。' }))) return;
        try {
            await MaterialService.deleteMaterial(id);
            setMaterials(prev => prev.filter(m => m.id !== id));
        } catch (e) {
            setError(friendlyError(e));
        }
    };

    return (
        <div className="max-w-3xl mx-auto space-y-6">
            <div>
                <h2 className="text-xl font-bold text-[#5D5963] font-sans tracking-wide">教材庫</h2>
                {/* 先藏起來（目前打算用內建教材）。之後要讓老師自己加教材，把這段註解拿掉就好：
                <p className="text-sm text-[#B3B0A6] font-sans mt-1">課本、講義放「教材」；自己的考卷、題庫出的題目、其他 AI 出的卷子放「考卷」，備課時直接選。題庫的題目按「存成考卷」就會出現在這裡。</p>
                */}
            </div>

            {/* 上傳區（新增教材）：目前打算用內建教材，先藏起來；之後要讓老師自己加教材，把 SHOW_ADD_MATERIAL 改成 true 就會出現
                （裡面有很多 {/* *\/} 註解，JSX 的註解不能包註解，所以用開關藏，不用整段註解） */}
            {SHOW_ADD_MATERIAL && (
            <div className="bg-white rounded-xl border border-[#E8E6E1] p-5 space-y-4">
                <h3 className="text-sm font-semibold text-[#5D5963] font-sans">新增教材</h3>

                <p className="text-xs text-[#B3B0A6] font-sans -mt-2">科目和年級會從檔名自動判斷（例如「國中國文1上_論語選.pdf」→ 國文、國一），判斷錯了可以在下面的教材卡片上直接改。</p>

                {/* 從 Google 雲端匯入（建議）：檔案留在老師自己的雲端 */}
                <div className="rounded-xl border border-[#5B7FA6]/30 bg-[#5B7FA6]/5 p-4 flex flex-col sm:flex-row sm:items-center gap-3">
                    <div className="flex-1 min-w-0">
                        <p className="text-sm text-[#5D5963] font-sans font-medium flex items-center gap-1.5"><Cloud className="w-4 h-4 text-[#5B7FA6]" />從 Google 雲端匯入</p>
                        <p className="text-xs text-[#8299A8] font-sans mt-1 flex items-start gap-1">
                            <Lock className="w-3 h-3 flex-shrink-0 mt-0.5" />
                            檔案留在你的雲端硬碟，TeaTime 只讀得到你在選擇器裡親手選的檔案，看不到其他東西。支援 PDF、Word、Google 文件。
                        </p>
                    </div>
                    <button onClick={importFromDrive} disabled={importing}
                            className="flex items-center justify-center gap-1.5 px-4 py-2 rounded-lg bg-[#5B7FA6] text-white text-sm font-sans font-medium hover:bg-[#4A6D93] disabled:opacity-60 whitespace-nowrap">
                        {importing ? <Loader className="w-4 h-4 animate-spin" /> : <Cloud className="w-4 h-4" />}
                        {importing ? '匯入中…' : '選擇雲端檔案'}
                    </button>
                </div>

                {/* 從電腦或平板上傳：檔案會存在 TeaTime 的伺服器（雲端還沒設定好、或檔案不在雲端時用） */}
                <div className="rounded-xl border border-[#E8E6E1] p-4 flex flex-col sm:flex-row sm:items-center gap-3">
                    <div className="flex-1 min-w-0">
                        <p className="text-sm text-[#5D5963] font-sans font-medium flex items-center gap-1.5"><Upload className="w-4 h-4 text-[#8299A8]" />從電腦上傳</p>
                        <p className="text-xs text-[#8299A8] font-sans mt-1">
                            支援 PDF、圖片（JPG／PNG）、Word、文字檔。PDF 和圖片上課時會照原本的版面一頁一頁顯示。檔案會存在 TeaTime 的伺服器。
                        </p>
                    </div>
                    <label className={`flex items-center justify-center gap-1.5 px-4 py-2 rounded-lg border border-[#8299A8] text-[#8299A8] text-sm font-sans font-medium hover:bg-[#8299A8]/10 whitespace-nowrap cursor-pointer ${uploading ? 'opacity-60 pointer-events-none' : ''}`}>
                        {uploading ? <Loader className="w-4 h-4 animate-spin" /> : <Upload className="w-4 h-4" />}
                        {uploading ? '上傳中…' : '上傳教材'}
                        <input type="file" multiple accept=".pdf,.png,.jpg,.jpeg,.webp,.docx,.txt,.md" className="hidden" onChange={uploadFiles('material')} />
                    </label>
                    <label className={`flex items-center justify-center gap-1.5 px-4 py-2 rounded-lg border border-[#C9A95B] text-[#9A6B2F] text-sm font-sans font-medium hover:bg-[#E5D298]/30 whitespace-nowrap cursor-pointer ${uploading ? 'opacity-60 pointer-events-none' : ''}`}>
                        <Upload className="w-4 h-4" />上傳考卷
                        <input type="file" multiple accept=".pdf,.png,.jpg,.jpeg,.webp,.docx,.txt,.md" className="hidden" onChange={uploadFiles('exam')} />
                    </label>
                </div>


            </div>
            )}

            {/* 錯誤訊息放在上傳區外面：上傳區藏起來時，改科目、刪除等其他動作的錯誤一樣看得到 */}
            {error && (
                <p className="text-sm text-red-500 font-sans">{error}</p>
            )}

            {/* 清單 */}
            <div className="space-y-3">
                {materials.length > 0 && (
                    <div className="flex flex-wrap items-center gap-2">
                        <span className="text-xs font-sans text-[#8299A8] w-8">類別</span>
                        {[[null, '全部'], ...KIND_OPTIONS].map(([k, label]) => {
                            const n = materials.filter(m => byKind(m, k) && bySubject(m, filter) && byGrade(m, gradeFilter)).length;
                            return <Chip key={k || 'all'} label={label} n={n} active={kindFilter === k} onClick={() => setKindFilter(k)} />;
                        })}
                    </div>
                )}
                {materials.length > 0 && (
                    <div className="flex flex-wrap items-center gap-2">
                        <span className="text-xs font-sans text-[#8299A8] w-8">科目</span>
                        {[null, ...SUBJECT_OPTIONS, '未分類'].map(s => {
                            const n = materials.filter(m => byKind(m, kindFilter) && bySubject(m, s) && byGrade(m, gradeFilter)).length;
                            if (s === '未分類' && !n) return null;
                            return <Chip key={s || 'all'} label={s || '全部'} n={n} active={filter === s} onClick={() => setFilter(s)} />;
                        })}
                    </div>
                )}
                {materials.length > 0 && (
                    <div className="flex flex-wrap items-center gap-2">
                        <span className="text-xs font-sans text-[#8299A8] w-8">年級</span>
                        {[null, ...GRADE_OPTIONS, '未分類'].map(g => {
                            const n = materials.filter(m => byKind(m, kindFilter) && byGrade(m, g) && bySubject(m, filter)).length;
                            if (g === '未分類' && !n) return null;
                            return <Chip key={g || 'all'} label={g || '全部'} n={n} active={gradeFilter === g} onClick={() => setGradeFilter(g)} />;
                        })}
                        <span className="text-[12.5px] font-sans text-[#B3B0A6]">科目和年級會從檔名自動判斷，判斷錯了可以直接在卡片上改</span>
                    </div>
                )}
                {loading ? (
                    <div className="flex justify-center py-12">
                        <Loader className="w-6 h-6 text-[#8299A8] animate-spin" />
                    </div>
                ) : materials.length > 0 && shown.length === 0 ? (
                    <p className="text-sm text-[#B3B0A6] font-sans text-center py-8">沒有符合的教材</p>
                ) : materials.length === 0 ? (
                    <div className="flex flex-col items-center gap-3 py-16 text-center">
                        <BookOpen className="w-10 h-10 text-[#B3B0A6]" />
                        <p className="text-sm text-[#B3B0A6] font-sans">{SHOW_ADD_MATERIAL ? '還沒有教材，從 Google 雲端匯入第一份吧！' : '還沒有教材。'}</p>
                    </div>
                ) : (
                    shown.map(mat => (
                        <MaterialCard
                            key={mat.id}
                            mat={mat}
                            onChange={handleChange}
                            onDelete={handleDelete}
                            onAttach={handleAttach}
                            expanded={expandedId === mat.id}
                            onToggle={() => setExpandedId(prev => prev === mat.id ? null : mat.id)}
                        />
                    ))
                )}
            </div>
        </div>
    );
}
