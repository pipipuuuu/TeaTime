// ======================================================================
// 檔案：teatime-frontend/components/UploadView.jsx
// 這是什麼：「智能出題」頁：選教材（課本單元／上傳／貼上）和範圍、設定題型題數，AI 一題一題出（串流顯示進度）。
//          出題全程走 MCP：課本單元用 library 的工具讀（CurriculumPicker.jsx），出題呼叫 questions 的 generate_exam，
//          進度用 MCP 的 progress notification 回來，按「取消出題」就中斷連線（server 收到取消，刪掉這次已存的題目）。
// 對應課程（PPT）：【第 10 週 P34】串流與漸進式結果；【第 12 週 P3】先取教材範圍（Retrieval）再交給 AI 出題
// ======================================================================
import { useRef, useState, useEffect, useCallback } from 'react';
import {
    UploadCloud, Play, CheckCircle, XCircle, AlertTriangle, Loader,
    ChevronDown, ChevronUp, FileText, Plus, Minus, BookOpen, Image,
    AlignLeft, Bell, BellOff, Camera, Layers, X, Crosshair, Library, Sparkles,
} from 'lucide-react';
import { ExamService, MaterialService } from '../services/api.js';
import { friendlyError } from '../src/errors.js';
import { callTool, ERR } from '../src/mcp/client.js';
import { CurriculumPicker, CurriculumScope } from './CurriculumPicker.jsx';
import { CORE_SUBJECTS, coreSubject } from '../src/subjects.js';
import AiFirstPicker from '../src/AiFirstPicker.jsx';
import { getAiFirst } from '../src/aiFirst.js';
import { generateExam } from '../src/mcp/generateExam.js';
import { SUBJECT_SECTIONS, rowCount, defaultSections, toSections } from '../src/examSections.js';
import { openDoc } from '../src/classroom/doc.js';
import { cropFigure } from '../src/figureCrop.js';
import { confirmDialog } from './ConfirmDialog.jsx';
import { SMART_EXAM_PRESET, applyPresetRows, isSmartPresetUnits, sameAsPresetRows } from '../src/demoPresets.js';

// 出題的教材來源：目前只用內建的課本單元。文件上傳、圖片／截圖、直接輸入先藏起來，要再開放改成 true 就好
const SHOW_UPLOAD_SOURCES = false;

// 國中家教系統：只有國中五科、國一～國三
const SUBJECT_OPTIONS = ['國文', '數學', '英文', '自然科學', '社會'];
const GRADE_OPTIONS   = ['國一', '國二', '國三'];
// 英文課本出題用的內容（和後端 services/parts_service.py 的 PART_NAMES 一樣）
const PART_OPTIONS  = ['課文', '單字', '文法', '習題'];
const DEFAULT_PARTS = ['課文', '單字', '文法'];
const BLOOM_OPTIONS   = ['記憶', '理解', '應用', '分析', '評鑑', '創作'];

// ── 試卷結構 ─────────────────────────────────────────────────────────────
// 參考國中段考卷：依「一、二、三…」大題順序排列。每個大題都能切換「單題／題組」：
//   單題：count 題，每題獨立（subType 決定專屬出題指示）
//   題組：sizes = 每一組各自的小題數；每組由 AI 先寫共用題材，再出該題型的小題
//         groupType 為專屬題組寫法（克漏字、閱讀測驗、數學情境…），沒有則用通用題材
// 從檔名猜科目、年級（和後端 routers/materials.py 的 guess_subject／guess_grade 同一套規則）
const SUBJECT_WORDS = [
    ['國文', ['國文', '國語', '語文']],
    ['英文', ['英文', '英語', 'english']],
    ['數學', ['數學', 'math']],
    ['社會', ['社會', '歷史', '地理', '公民']],
    ['自然科學', ['自然', '理化', '生物', '物理', '化學', '地科', '地球科學']],
];
const guessSubject = (name) => {
    const t = (name || '').toLowerCase();
    const hit = SUBJECT_WORDS.find(([, words]) => words.some(w => t.includes(w)));
    return hit ? hit[0] : null;
};
const guessGrade = (name) => {
    const t = name || '';
    let m = t.match(/國([一二三])/);
    if (m) return '國' + m[1];
    m = t.match(/([七八九])年級/);
    if (m) return { 七: '國一', 八: '國二', 九: '國三' }[m[1]];
    m = t.match(/(?:^|[^\d])([123])\s*[上下]/);
    if (m) return { 1: '國一', 2: '國二', 3: '國三' }[m[1]];
    return null;
};

const CN_NUM = ['一', '二', '三', '四', '五', '六', '七', '八', '九', '十'];
const DEFAULT_GROUP_SIZE = 3;
// 後端單次最多出 30 題（backend-py/services/exam_service.py 的 MAX_QUESTIONS），超過的會被略過，所以前端先擋
const MAX_TOTAL = 30;
// 教材平均每題少於這麼多字，考點容易不夠分、題目容易重複（只提醒，不擋）
const CHARS_PER_QUESTION = 100;


function Stepper({ value, unit, onDec, onInc, onSet, min = 0, decDisabled, incDisabled, active }) {
    const btn = 'w-7 h-7 rounded border border-[#B3B0A6] flex items-center justify-center text-[#8299A8] hover:border-[#5D5963] hover:text-[#5D5963] disabled:opacity-30 disabled:cursor-not-allowed transition-colors';
    return (
        <div className="flex items-center gap-1">
            <button type="button" onClick={onDec} disabled={decDisabled} className={btn}><Minus className="w-3 h-3" /></button>
            <input type="number" min={min} inputMode="numeric"
                value={value}
                onChange={e => onSet(e.target.value === '' ? min : parseInt(e.target.value, 10))}
                onFocus={e => e.target.select()}
                className={`w-10 text-center text-sm font-medium bg-transparent rounded focus:outline-none focus:ring-1 focus:ring-[#8299A8] [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none ${active ? 'text-[#5D5963]' : 'text-[#B3B0A6]'}`} />
            <button type="button" onClick={onInc} disabled={incDisabled} className={btn}><Plus className="w-3 h-3" /></button>
            {unit && <span className="text-xs text-[#B3B0A6] w-4">{unit}</span>}
        </div>
    );
}

// ── 自訂下拉選單（原生 select 的 hover 色由作業系統決定，無法改色）──────────
function ThemedSelect({ value, options, onChange }) {
    const [open, setOpen] = useState(false);
    const ref = useRef(null);

    useEffect(() => {
        if (!open) return;
        const onDown = (e) => { if (ref.current && !ref.current.contains(e.target)) setOpen(false); };
        const onKey  = (e) => { if (e.key === 'Escape') setOpen(false); };
        document.addEventListener('mousedown', onDown);
        document.addEventListener('keydown', onKey);
        return () => {
            document.removeEventListener('mousedown', onDown);
            document.removeEventListener('keydown', onKey);
        };
    }, [open]);

    return (
        <div ref={ref} className="relative">
            <button type="button"
                onClick={() => setOpen(o => !o)}
                className={`w-full flex items-center justify-between border rounded-lg px-3 py-2 font-sans text-sm bg-white text-left text-[#5D5963] focus:outline-none transition-colors ${
                    open ? 'border-[#8299A8]' : 'border-[#B3B0A6] hover:border-[#8299A8]'
                }`}>
                <span>{value}</span>
                <ChevronDown className={`w-4 h-4 text-[#8299A8] transition-transform ${open ? 'rotate-180' : ''}`} />
            </button>
            {open && (
                <ul className="absolute z-20 mt-1 w-full bg-white border border-[#E8E6E1] rounded-lg shadow-lg py-1 max-h-72 overflow-auto">
                    {options.map(opt => (
                        <li key={opt}>
                            <button type="button"
                                onClick={() => { onChange(opt); setOpen(false); }}
                                className={`w-full text-left px-3 py-2 font-sans text-sm transition-colors hover:bg-[#8299A8] hover:text-white ${
                                    opt === value ? 'bg-[#8299A8]/15 text-[#5D5963] font-medium' : 'text-[#5D5963]'
                                }`}>
                                {opt}
                            </button>
                        </li>
                    ))}
                </ul>
            )}
        </div>
    );
}

// ── #14 瀏覽器通知 ────────────────────────────────────────────────────────
// 上傳的 PDF／圖片（或從教材庫選的）直接顯示原始檔，和教材庫一樣用瀏覽器內建的 PDF 檢視器：
// 讀到的文字常常不完整（圖、表格、注音讀不到），老師看原檔才知道 AI 拿到的是什麼教材
function SourcePreview({ src }) {
    const [state, setState] = useState({ loading: true });
    useEffect(() => {
        let alive = true, url = null;
        (src.kind === 'file'
            ? Promise.resolve({ blob: src.file, mimeType: src.file.type, filename: src.file.name })
            : src.kind === 'unit' ? MaterialService.getCurriculumFile(src.id)
            : MaterialService.getMaterialFile(src.id, src.meta))
            .then(f => {
                if (!alive) return;
                if (!f) return setState({ none: true });
                url = URL.createObjectURL(f.blob);
                setState({ url, name: f.filename, image: (f.mimeType || '').startsWith('image/') || /\.(png|jpe?g|webp)$/i.test(f.filename || '') });
            })
            .catch(e => alive && setState({ error: friendlyError(e) }));
        return () => { alive = false; if (url) URL.revokeObjectURL(url); };
    }, [src]);

    if (state.loading) return <div className="flex items-center gap-2 text-xs text-[#B3B0A6] py-6 justify-center"><Loader className="w-4 h-4 animate-spin" />讀取原始檔…</div>;
    if (!state.url) return <p className="text-[12.5px] text-[#B3B0A6] font-sans mb-2">{state.error || '這份教材沒有原始檔可以顯示，下面是讀到的文字。'}</p>;
    return (
        <div className="rounded-lg overflow-hidden border border-[#E8E6E1] bg-[#F4F4F1] mb-3">
            {state.image
                ? <img src={state.url} alt={state.name || '上傳的圖片'} className="w-full max-h-[60vh] object-contain" />
                : <iframe title={`預覽：${state.name || 'PDF'}`} src={state.url} className="w-full h-[60vh] border-0" />}
        </div>
    );
}

function requestNotificationPermission() {
    if (!('Notification' in window)) return;
    if (Notification.permission === 'default') Notification.requestPermission();
}

function sendNotification(title, body) {
    if (!('Notification' in window) || Notification.permission !== 'granted') return;
    try {
        new Notification(title, { body, icon: '/favicon.ico', badge: '/favicon.ico' });
    } catch (_) {}
}

export default function UploadView({ setCurrentView }) {
    const fileInputRef  = useRef(null);
    const abortRef      = useRef(null);   // 出題中的連線，按「取消出題」時中斷
    const imageInputRef = useRef(null);

    // ── 教材庫選取 ─────────────────────────────────────────────────────
    const [materials, setMaterials]           = useState([]);
    const [selectedMaterial, setSelectedMaterial] = useState(null);
    const [matSubject, setMatSubject] = useState('');   // 教材庫選單的篩選：科目
    const [matGrade, setMatGrade]     = useState('');   // 教材庫選單的篩選：年級
    const [matLoading, setMatLoading]         = useState(false);

    // ── 讀圖出題：教材是 PDF／圖片時，先請 AI「看圖」把每張圖寫成文字（看過的教材存在後端，下次不用再看），
    //    出題時只給文字說明（Cloudflare、Gemini 都能出），出完把題目要的那張圖裁下來附上，再看著圖驗算一次 ──
    const figSrcRef  = useRef(null);   // { kind:'file', file } 或 { kind:'material', id, meta }
    const figDocRef  = useRef(null);   // { doc, key }：打開的文件、檔案內容的 SHA-256（後端用來記哪份教材看過了）
    const figPageRef = useRef(new Map());   // 畫好的頁（頁碼 → canvas），看圖和裁圖共用
    const [figAvail, setFigAvail] = useState(false);   // 目前教材有 PDF／圖片可以讀
    const [figSrc, setFigSrc]     = useState(null);    // 同 figSrcRef，給畫面顯示原檔用
    const [figOn, setFigOn]       = useState(false);
    const [figNote, setFigNote]   = useState('');      // 出完題告訴老師讀圖的結果（找不到圖、這次沒辦法讀圖…）
    const [planPoints, setPlanPoints] = useState([]);  // 這份考卷對到的 108 課綱學習內容（出完題顯示）
    const setFigSource = (src) => {
        figSrcRef.current = src; setFigSrc(src); figDocRef.current?.doc?.close?.(); figDocRef.current = null;
        figPageRef.current = new Map();
        setFigAvail(!!src); setFigOn(false);
    };
    const isPageFile = (mime = '', name = '') =>
        /pdf|^image\//i.test(mime) || /\.(pdf|png|jpe?g|webp)$/i.test(name);
    const openFigDoc = async () => {
        if (figDocRef.current) return figDocRef.current;
        const src = figSrcRef.current;
        if (!src) return null;
        let blob, mime, name;
        if (src.kind === 'file') { blob = src.file; mime = src.file.type; name = src.file.name; }
        else if (src.kind === 'unit') {   // 課本單元：讀課本原檔裡的圖（自然科）
            const f = await MaterialService.getCurriculumFile(src.id);
            blob = f.blob; mime = f.mimeType; name = f.filename;
        } else {
            const f = await MaterialService.getMaterialFile(src.id, src.meta);
            if (!f) throw new Error('這份教材沒有原始檔，沒辦法讀圖');
            blob = f.blob; mime = f.mimeType; name = f.filename;
        }
        const hash = await crypto.subtle.digest('SHA-256', await blob.arrayBuffer());
        const key = [...new Uint8Array(hash)].map(b => b.toString(16).padStart(2, '0')).join('');
        figDocRef.current = { doc: await openDoc(blob, mime, name), key };
        return figDocRef.current;
    };
    const figPage = async (pg) => {   // 第 pg 頁（從 1 開始）畫成 1100px 寬
        const m = figPageRef.current;
        if (!m.has(pg)) m.set(pg, await (await openFigDoc()).doc.render(pg - 1, 1100));
        return m.get(pg);
    };
    // 挑要給 AI 看的頁：有圖的頁（不用 AI：看這頁有沒有畫點陣圖、有沒有很多線條）；有填教材範圍就只挑那一段；最多 12 頁
    const pickFigurePages = async (doc, range) => {
        const scores = await doc.figureScores();
        let pages = scores.map((sc, i) => (sc.images > 0 || sc.paths >= 25) ? i + 1 : 0).filter(Boolean);
        if (range && doc.pages > 1) {
            const texts = await doc.pageTexts();
            const words = range.split(/[\s,，、~～至到\-]+/).filter(w => w.length >= 2);
            const anchors = texts.map((t, i) => words.some(w => t.replace(/\s/g, '').includes(w)) ? i + 1 : 0).filter(Boolean);
            if (anchors.length) {   // 範圍出現的頁和後面 3 頁
                const near = new Set(anchors.flatMap(a => [a, a + 1, a + 2, a + 3]));
                pages = pages.filter(pg => near.has(pg));
            }
        }
        return pages.slice(0, 12);
    };
    // 看圖：先問後端哪些頁看過了，沒看過的才畫成圖片送去。回傳 [{id:'圖1', page, box_2d, kind, description}]
    const readFigures = async (signal, range) => {
        const { doc, key } = await openFigDoc();
        const pages = await pickFigurePages(doc, range);
        if (!pages.length) return { figs: [], note: '教材裡找不到圖，這次照一般方式出題。' };
        let r = await callTool('questions', 'read_figures', { doc_key: key, pages: pages.map(page => ({ page })) }, { signal });
        if (r.need?.length) {
            setProgress({ current: 0, total: totalCount, message: `AI 正在看教材裡的圖（${r.need.length} 頁）…` });
            const imgs = [];
            for (const page of r.need) imgs.push({ page, data: (await figPage(page)).toDataURL('image/jpeg', 0.75).split(',')[1] });
            r = await callTool('questions', 'read_figures', { doc_key: key, pages: imgs }, { signal });
        }
        const figs = (r.figures || []).slice(0, 15).map((f, i) => ({ ...f, id: `圖${i + 1}` }));
        return { figs, note: figs.length ? (r.partial ? '有幾頁的圖這次沒看成功，下次出題會再看一次。' : '')
                                         : '教材裡沒有可以出題的圖，這次照一般方式出題。' };
    };
    const [matError, setMatError]             = useState(false);   // 教材清單載入失敗

    const filteredMaterials = materials.filter(m =>
        m.id === selectedMaterial?.id ||
        ((!matSubject || coreSubject(m.subject) === matSubject) && (!matGrade || m.grade === matGrade)));

    useEffect(() => {
        setMatLoading(true);
        MaterialService.listMaterials()
            .then(data => { setMaterials(data); setMatError(false); })
            .catch(e => { console.warn('[TeaTime] 教材清單載入失敗', e); setMatError(true); })
            .finally(() => setMatLoading(false));
    }, []);

    const applyMaterial = useCallback(async (mat) => {
        if (!mat) {
            setSelectedMaterial(null);
            setScanResult('');
            setFigSource(null);
            setStatus('idle');
            return;
        }
        try {
            const full = await MaterialService.getMaterialContent(mat.id);
            if (!full.content?.trim() && full.textError) throw new Error(full.textError); // 例如超過 20 MB
            // 教材庫的科目可能是「自然」「歷史」「理化」，出題頁用五科（自然叫「自然科學」）
            const core = coreSubject(full.subject);
            const subj = core === '自然' ? '自然科學' : (SUBJECT_OPTIONS.includes(core) ? core : '');
            const grade = GRADE_OPTIONS.includes(full.grade) ? full.grade : '';
            setUnits([]);
            // 記下教材決定了哪些欄位：有寫科目／年級的教材，下一頁就鎖住不能改（要改就按「重新選擇」）
            setSelectedMaterial({ ...mat, lockSubject: subj, lockGrade: grade });
            setScanResult(full.content || '');
            setFigSource(isPageFile(full.mimeType, full.filename)
                ? { kind: 'material', id: mat.id,
                    meta: { source: full.source, driveFileId: full.driveFileId, mimeType: full.mimeType, filename: full.filename } }
                : null);
            setStatus('configuring');
            setFormData(prev => ({
                ...prev,
                subject: subj  || prev.subject,
                grade:   grade || prev.grade,
                topic:   full.filename.replace(/\.[^.]+$/, ''),
            }));
            // 教材帶了科目：試卷結構也換成該科的段考範本（和手動點科目一樣），不然會停在數學範本
            if (subj && SUBJECT_SECTIONS[subj]) setTypeCfg(defaultSections(subj));
        } catch (e) {
            setError(friendlyError(e));
        }
    }, []);

    // ── 上傳模式 #6 #7 ─────────────────────────────────────────────────
    // 'curriculum' = 課本單元（康軒，選科目、冊別、單元）
    // 'file' = 文件上傳（PDF/DOCX/TXT）
    // 'image' = 圖片/截圖/掃描
    // 'text' = 直接貼上文字
    const [inputMode, setInputMode] = useState('curriculum');
    // 課本單元：選了就用課本內容出題（不用 scanResult）。lastUnits：按「重新選單元」回來時保留上次的選擇
    const [units, setUnits]             = useState([]);
    const [useExamples, setUseExamples] = useState(true);
    const [unitChars, setUnitChars]     = useState(0);
    const [examplesUsed, setExamplesUsed] = useState(0);
    const [lastUnits, setLastUnits] = useState([]);
    const unitMode = units.length > 0;

    const [status, setStatus]               = useState('idle');
    const [scanResult, setScanResult]       = useState('');
    const [showScanFull, setShowScanFull]   = useState(false);
    const [error, setError]                 = useState('');
    const [progress, setProgress]           = useState({ current: 0, total: 0, message: '' });
    const [savedCount, setSavedCount]       = useState(0);
    const [skippedList, setSkippedList]     = useState([]);   // 後端沒存的題目和原因（例如重複題）
    const [flaggedList, setFlaggedList]     = useState([]);
    const [verification, setVerification]   = useState(null);   // 這次出題的 AI 驗算結果（幾題驗過、誰驗的、幾題沒驗到）   // 答案 AI 沒辦法確定、換不到更好的題目，存進題庫標記「請確認答案」的題目
    const [formData, setFormData]           = useState({
        subject:          '數學',
        grade:            '國二',
        topic:            '',
        bloomTarget:      '',
        materialRange:    '',
    });
    const [typeCfg, setTypeCfg] = useState(() => defaultSections('數學'));
    // 出題範圍的即時檢查結果：null＝還沒檢查；{ found, missing, chars, parts?, partsOk? } 或 { error }
    const [rangeCheck, setRangeCheck] = useState(null);
    // 英文課本只用哪幾段出題（後端照課本的英文小標題切：Dialogue、Word Bank、Grammar、Say and Write…）。預設不要課本習題
    const [parts, setParts] = useState(DEFAULT_PARTS);
    const useParts = formData.subject === '英文' && !!scanResult && !unitMode;
    const partsApplied = useParts && !!rangeCheck?.partsOk;   // 分得出段落：AI 只看勾的那幾段

    // #14 通知權限
    const [notifyEnabled, setNotifyEnabled] = useState(false);

    useEffect(() => {
        // 若已授權，自動開啟通知
        if ('Notification' in window && Notification.permission === 'granted') {
            setNotifyEnabled(true);
        }
    }, []);

    const toggleNotify = () => {
        if (!('Notification' in window)) return;
        if (Notification.permission === 'default') {
            Notification.requestPermission().then(p => {
                setNotifyEnabled(p === 'granted');
            });
        } else {
            setNotifyEnabled(v => !v);
        }
    };

    // ── 工具 ─────────────────────────────────────────────────────────────
    const totalCount = typeCfg.reduce((s, r) => s + rowCount(r), 0);
    const totalScore = typeCfg.reduce((s, r) => s + rowCount(r) * r.points, 0);
    // AI 實際看得到的教材字數：有出題範圍就是範圍那段（最多 8,000 字），沒有就是濃縮後的約 4,000 字
    const usableChars = unitMode ? Math.min(unitChars, 8000)   // 課本單元：合起來最多 8,000 字
        : !scanResult ? 0
        : ((formData.materialRange.trim() || partsApplied) && rangeCheck && rangeCheck.chars > 0) ? Math.min(rangeCheck.chars, 8000)
        : Math.min(scanResult.replace(/\s+/g, '').length, 4000);
    const thinMaterial = usableChars > 0 && totalCount > 0 && totalCount <= MAX_TOTAL
        && usableChars / totalCount < CHARS_PER_QUESTION;
    // 預估出題時間：Cloudflare 一次出 3 題（每批約 15 秒）、題組一組一批；
    // 要驗算的大題每批再多一次 Gemini（含間隔約 8 秒）。只是估計，實際看 AI 當下的速度。
    const estSeconds = typeCfg.reduce((sec, r) => {
        const n = rowCount(r);
        if (!n) return sec;
        const batches = r.mode === 'group' ? r.sizes.length : Math.ceil(n / 3);
        return sec + batches * 15 + batches * 10;   // 出題約 15 秒＋另一個 AI 驗算／審題約 10 秒（每一批）
    }, 10);
    const estMin = Math.max(1, Math.floor(estSeconds / 60));
    const estText = estSeconds < 60 ? '不到 1 分鐘' : `約 ${estMin}–${estMin + 1} 分鐘`;
    // 出題中已經過了幾秒
    const [elapsed, setElapsed] = useState(0);
    useEffect(() => {
        if (status !== 'generating') { setElapsed(0); return; }
        const t0 = Date.now();
        const id = setInterval(() => setElapsed(Math.floor((Date.now() - t0) / 1000)), 1000);
        return () => clearInterval(id);
    }, [status]);
    const elapsedText = `${Math.floor(elapsed / 60)}:${String(elapsed % 60).padStart(2, '0')}`;

    // 換科目時，試卷結構換成該科的段考範本
    const handleSubjectChange = (subject) => {
        setFormData(prev => ({ ...prev, subject }));
        setTypeCfg(defaultSections(subject));
    };

    const updateType = (key, field, value) => {
        setTypeCfg(prev => prev.map(r => r.key === key ? { ...r, [field]: value } : r));
    };

    // 題數不設上限
    const setCount = (key, value) => {
        const v = Number.isFinite(value) ? Math.max(0, value) : 0;
        setTypeCfg(prev => prev.map(r => r.key === key ? { ...r, count: v } : r));
    };

    // 題組：每一組各自設定小題數（至少 1 題），可新增或刪除單一組
    const setGroupSize = (key, gi, value) => {
        const v = Number.isFinite(value) ? Math.max(1, value) : 1;
        setTypeCfg(prev => prev.map(r => r.key === key
            ? { ...r, sizes: r.sizes.map((n, i) => i === gi ? v : n) } : r));
    };
    const addGroupTo = (key) => {
        setTypeCfg(prev => prev.map(r => r.key === key
            ? { ...r, sizes: [...r.sizes, r.sizes.length ? r.sizes[r.sizes.length - 1] : DEFAULT_GROUP_SIZE] } : r));
    };
    const removeGroupFrom = (key, gi) => {
        setTypeCfg(prev => prev.map(r => r.key === key
            ? { ...r, sizes: r.sizes.filter((_, i) => i !== gi) } : r));
    };

    // 單題 ⇄ 題組：各自的題數分開保留；第一次切到題組時自動建立一組
    const setMode = (key, mode) => {
        setTypeCfg(prev => prev.map(r => {
            if (r.key !== key || r.mode === mode) return r;
            if (mode === 'group' && r.sizes.length === 0)
                return { ...r, mode, sizes: [Math.max(1, r.count || DEFAULT_GROUP_SIZE)] };
            return { ...r, mode };
        }));
    };

    // ── 出題範圍：停止打字 0.5 秒後檢查（只用程式找，不花 AI 額度）───────
    useEffect(() => {
        const range = formData.materialRange.trim();
        if ((!range && !useParts) || !scanResult) { setRangeCheck(null); return; }
        let alive = true;
        setRangeCheck({ checking: true });
        const t = setTimeout(async () => {
            try {
                const r = await ExamService.previewRange(scanResult, range, useParts ? parts : undefined);
                if (alive) setRangeCheck(r);
            } catch (err) {
                if (alive) setRangeCheck({ error: friendlyError(err, '檢查失敗') });
            }
        }, 500);
        return () => { alive = false; clearTimeout(t); };
    }, [formData.materialRange, scanResult, useParts, parts]);

    // 出完題：題目要附的圖從那頁裁下來交給後端存好，後端再請 Gemini 看著圖驗算（對不上的回傳原因）
    const attachFigures = async (jobs, ids) => {
        const flags = [];
        for (const job of jobs) {
            try {
                const out = cropFigure(await figPage(job.page), job.box_2d);
                if (!out) continue;
                const r = await callTool('questions', 'attach_figure', {
                    exam_id: job.id, image: out.toDataURL('image/jpeg', 0.85), width: out.width, height: out.height });
                if (!r.ok) flags.push({ order: ids.indexOf(job.id) + 1, stem: r.stem, reason: r.reason });
            } catch (e) {
                console.warn('[TeaTime] 附圖失敗', job.id, e);   // 附不上就算了，題目本身還在
            }
        }
        return flags;
    };

    // ── 文件上傳（原有）────────────────────────────────────────────────
    const handleUploadClick = () => fileInputRef.current?.click();

    const handleFileChange = async (e) => {
        const file = e.target.files[0];
        if (!file) return;
        setStatus('uploading');
        setError('');
        try {
            const result = await ExamService.uploadDocument(file);
            setUnits([]);
            setScanResult(result);
            setFigSource(isPageFile(file.type, file.name) ? { kind: 'file', file } : null);
            applyGuessFromName(file.name);
            setStatus('configuring');
        } catch (err) {
            setError(friendlyError(err, '上傳失敗，請稍後再試。'));
            setStatus('error');
        }
    };

    // 上傳的檔名看得出科目／年級就自動選好（例如「國中國文1上_論語選.pdf」→ 國文、國一），試卷結構也換成該科範本
    const applyGuessFromName = (name) => {
        const subject = guessSubject(name);
        const grade = guessGrade(name);
        const topic = (name || '').replace(/\.[^.]+$/, '');
        setFormData(prev => ({ ...prev, ...(subject ? { subject } : {}), ...(grade ? { grade } : {}), topic: prev.topic || topic }));
        if (subject && SUBJECT_SECTIONS[subject]) setTypeCfg(defaultSections(subject));
    };

    // ── #6/#7 圖片 / 掃描上傳 ─────────────────────────────────────────
    const handleImageClick = () => imageInputRef.current?.click();

    const handleImageChange = async (e) => {
        const file = e.target.files[0];
        if (!file) return;
        if (!file.type.startsWith('image/')) {
            setError('請上傳圖片格式（JPG / PNG / WEBP）');
            return;
        }
        setStatus('uploading');
        setError('');
        try {
            const result = await ExamService.uploadImage(file);
            setUnits([]);
            setScanResult(result);
            setFigSource({ kind: 'file', file });   // 照片裡的圖也能讀
            applyGuessFromName(file.name);
            setStatus('configuring');
        } catch (err) {
            setError(friendlyError(err, '圖片分析失敗，請稍後再試。'));
            setStatus('error');
        }
    };

    // 拖放圖片
    const handleImageDrop = (e) => {
        e.preventDefault();
        const file = e.dataTransfer.files[0];
        if (file) handleImageChange({ target: { files: [file] } });
    };

    // ── #7 直接輸入文字 ────────────────────────────────────────────────
    const [directText, setDirectText] = useState('');
    const handleDirectTextSubmit = () => {
        if (!directText.trim()) { setError('請先貼上教材內容'); return; }
        setUnits([]);
        setScanResult(directText.trim());
        setFigSource(null);
        setStatus('configuring');
        setError('');
    };

    // ── 課本單元選好：科目、年級、主題跟著單元走，試卷結構換成該科的段考範本 ──
    const applyUnits = (picked) => {
        const head = picked[0];
        const subject = head.subject === '自然' ? '自然科學' : head.subject;
        setLastUnits(picked);
        setUnits(picked);
        setUnitChars(0);
        setSelectedMaterial(null);
        setScanResult('');
        // 自然科：看圖題用課本原檔裡的圖（顯微鏡、細胞、消化系統…都是課本的圖，不是程式畫的示意圖）。
        // 選好幾個單元時讀第一個單元的課本
        const sciFig = subject === '自然科學' && head.unit_id;
        setFigSource(sciFig ? { kind: 'unit', id: head.unit_id, label: head.label } : null);
        if (sciFig) setFigOn(true);
        setError('');
        setFormData(prev => ({ ...prev, subject, grade: head.grade, materialRange: '',
                               topic: picked.map(u => u.label).join('、') }));
        // 期末 demo 預設的那幾課（src/demoPresets.js）：題型照預設
        setTypeCfg(isSmartPresetUnits(picked) ? applyPresetRows(defaultSections(subject), SMART_EXAM_PRESET.rows)
                                              : defaultSections(subject));
        setStatus('configuring');
    };

    // ── 出題 ─────────────────────────────────────────────────────────────
    const handleGenerate = useCallback(async (e) => {
        if (e?.preventDefault) e.preventDefault();
        if (status === 'generating') return;
        if (!formData.topic.trim()) { setError('請填寫主題'); return; }
        if (formData.materialRange.trim() && rangeCheck && !rangeCheck.checking && rangeCheck.chars === 0) {
            setError('出題範圍在教材裡找不到，請修改或清空「出題範圍」'); return;
        }
        if (useParts && !parts.length) { setError('「出題用的內容」至少要勾一項'); return; }
        if (totalCount === 0)       { setError('請至少設定一種題型的題數'); return; }
        if (totalCount > MAX_TOTAL) { setError(`單次最多出 ${MAX_TOTAL} 題（目前 ${totalCount} 題），請減少題數，或分兩次出題`); return; }

        setStatus('generating');
        setProgress({ current: 0, total: totalCount, message: '' });
        setError('');
        setSkippedList([]);
        setFlaggedList([]);
        setExamplesUsed(0);

        // #14 請求通知權限
        requestNotificationPermission();

        try {
            // 依大題順序送出；後端依序生成並記錄「一、二、三…」大題資訊
            const sections = toSections(typeCfg);

            // 【MCP】出題呼叫 questions 的 generate_exam：教材是課本單元（unit_ids）或上傳／貼上的文字（document_context）
            const args = {
                sections,
                subject:     formData.subject,
                grade:       formData.grade,
                topic:       formData.topic,
                bloom_target: formData.bloomTarget || undefined,
                ai_first:    getAiFirst(),   // 老師選的「先用哪個 AI」（上面的 AiFirstPicker）
                ...(unitMode
                    ? { unit_ids: units.map(u => u.unit_id), use_examples: useExamples }
                    : { document_context: scanResult || undefined,
                        material_range:   formData.materialRange.trim() || undefined,
                        material_parts:   useParts ? parts : undefined }),
            };

            abortRef.current = new AbortController();
            const signal = abortRef.current.signal;
            // 期末 demo 預設的那幾課、題型也一樣（src/demoPresets.js）：後端用事先出好、檢查過的題目
            // （services/demo_practice.py），對課綱、看課本圖的結果也在裡面，這兩步不用再叫 AI
            const prepared = unitMode && isSmartPresetUnits(units) && sameAsPresetRows(typeCfg, SMART_EXAM_PRESET.rows);
            const step = (message, ms) => {
                setProgress({ current: 0, total: totalCount, message });
                return new Promise((resolve, reject) => {
                    const t = setTimeout(resolve, ms);
                    signal.addEventListener('abort', () => { clearTimeout(t); reject(new DOMException('已取消', 'AbortError')); }, { once: true });
                });
            };
            // 【對課綱考點】出題前先看教材對到哪幾條 108 課綱學習內容，題目平均分到這些條目（重複題比較少）。
            // 老師要的題數比教材能出的明顯多：先問一下，不要出完才說「教材太少，沒存」
            setPlanPoints([]);
            setProgress({ current: 0, total: totalCount, message: '正在分析教材對到哪些課綱內容…' });
            if (prepared) await step('正在分析教材對到哪些課綱內容…', 600);
            else try {
                const plan = await callTool('questions', 'plan_exam', {
                    total: totalCount, subject: args.subject, grade: args.grade, topic: args.topic,
                    ...(unitMode ? { unit_ids: units.map(u => u.unit_id) }
                                 : { document_context: scanResult || undefined,
                                     material_range: formData.materialRange.trim() || undefined,
                                     material_parts: useParts ? parts : undefined }),
                }, { signal });
                if (plan.supported && plan.points?.length) {
                    args.syllabus_plan = plan.points.map(({ code, focus }) => ({ code, focus }));
                    setPlanPoints(plan.points);
                    const max = plan.max_questions;
                    if (max && totalCount > max) {
                        const go = await confirmDialog(`這份教材大概只夠出 ${max} 題不重複的題目`, {
                            detail: `教材對到 ${plan.points.length} 條課綱內容（${plan.points.map(p => p.code).join('、')}）。`
                                + `你要出 ${totalCount} 題，可能會有幾題出不來，或題目比較像。可以減少題數，或多加一些教材再出。`,
                            okText: `還是出 ${totalCount} 題`, cancelText: '回去改題數', danger: false,
                        });
                        if (!go) { setStatus('configuring'); return; }
                    }
                }
            } catch (e) {
                if (e.cancelled || e.code === ERR.CANCELLED || e.name === 'AbortError') throw e;
                console.warn('[TeaTime] 對課綱考點失敗，照原本方式出題', e);   // 不擋出題
            }

            // 讀圖出題第一步：AI 看教材裡的圖，寫成文字說明（看不了就照一般方式出題，不擋）
            setFigNote('');
            if (prepared) await step('正在找教材裡的圖…', 500);
            else if (figOn && figSrcRef.current && (!unitMode || figSrcRef.current.kind === 'unit')) {
                setProgress({ current: 0, total: totalCount, message: '正在找教材裡的圖…' });
                try {
                    const { figs, note } = await readFigures(signal, formData.materialRange.trim());
                    if (figs.length) args.figures = figs.map(({ id, page, box_2d, kind, description }) =>
                        ({ id, page, box_2d, kind: kind || '', description }));
                    setFigNote(note);
                } catch (e) {
                    if (e.cancelled || e.code === ERR.CANCELLED || e.name === 'AbortError') throw e;
                    console.warn('[TeaTime] 看圖失敗', e);
                    setFigNote(`這次沒辦法讀圖（${friendlyError(e, '讀圖失敗')}），照一般方式出題。`);
                }
            }

            // 連線中途斷掉（出題超過 4 分半）會自動改成查進度接著等（generateExam.js）
            const result = await generateExam(args, {
                signal,
                onProgress: ({ progress: current, total, message }) =>
                    setProgress({ current, total: total || totalCount, message: message || '' }),
            });
            const { saved = 0, skipped, flagged, examples_used: used = 0, ids = [], figures: figJobs = [], verification: vf = null } = result;
            if (result.plan_points?.length) setPlanPoints(result.plan_points);   // 事先出好的那組：真的出題那次對到的課綱
            if (result.fig_note) setFigNote(result.fig_note);
            let figFlags = [];
            if (figJobs.length) {
                setProgress({ current: saved, total: totalCount, message: '正在把圖附到題目上、看圖驗算…' });
                figFlags = await attachFigures(figJobs, ids);
            }
            const _savedCount = saved;
            const allFlags = [...(Array.isArray(flagged) ? flagged : []), ...figFlags];
            const _flagged = allFlags.length;
            setSavedCount(saved);
            setSkippedList(Array.isArray(skipped) ? skipped : []);
            setFlaggedList(allFlags);
            setExamplesUsed(used);
            setVerification(vf);
            // #14 傳送瀏覽器通知
            if (notifyEnabled) {
                sendNotification(
                    _savedCount >= totalCount ? 'TeaTime 出題完成 ✓' : 'TeaTime 出題部分完成',
                    `已儲存 ${saved} / ${totalCount} 道題目至題庫`
                );
            }

            setStatus('done');
            // 全數成功、也都驗算過才自動跳轉；有失敗或沒驗算到的題目就留在畫面讓老師看清楚原因
            if (_savedCount >= totalCount && _flagged === 0 && !(vf && vf.unchecked)) {
                setTimeout(() => setCurrentView('dashboard'), 2500);
            }
        } catch (err) {
            if (err.cancelled || err.code === ERR.CANCELLED || err.name === 'AbortError') {
                // 老師自己按了取消：回到設定畫面，後端會把這次已經存的題目刪掉
                setError('已取消出題');
                setTimeout(() => setError(prev => (prev === '已取消出題' ? '' : prev)), 3000);   // 3 秒後自動消失
                setStatus('configuring');
            } else {
                setError(friendlyError(err, '出題失敗，請稍後再試。'));
                setStatus('error');
            }
        } finally {
            abortRef.current = null;
        }
    }, [formData, totalCount, typeCfg, scanResult, notifyEnabled, setCurrentView, rangeCheck, status, unitMode, units, useExamples, figOn, useParts, parts]);

    // ── #17 鍵盤快捷鍵 ────────────────────────────────────────────────
    useEffect(() => {
        const handler = (e) => {
            if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
                if (status === 'configuring' || status === 'error') {
                    e.preventDefault();
                    handleGenerate();
                }
            }
        };
        document.addEventListener('keydown', handler);
        return () => document.removeEventListener('keydown', handler);
    }, [status, handleGenerate]);

    const reset = () => {
        setStatus('idle');
        setUnits([]);
        setScanResult('');
        setFigSource(null);
        setDirectText('');
        setSelectedMaterial(null);   // 回到第一頁重新選科目、年級、教材
        setError('');
        setFormData(prev => ({ ...prev, materialRange: '' }));
        if (fileInputRef.current)  fileInputRef.current.value  = '';
        if (imageInputRef.current) imageInputRef.current.value = '';
    };

    // ── 完成畫面 ─────────────────────────────────────────────────────────
    if (status === 'done') {
        const allSaved  = savedCount >= totalCount;
        const noneSaved = savedCount === 0;
        const partial   = !allSaved && savedCount > 0;
        const failCount = totalCount - savedCount;
        const dupCount  = Math.min(skippedList.length, failCount);   // 重複題被擋掉的
        const aiFail    = failCount - dupCount;                       // AI 沒出成功的

        return (
            <div className="max-w-xl mx-auto mt-16 text-center px-4">
                {noneSaved
                    ? <XCircle className="w-16 h-16 text-[#BA8781] mx-auto mb-4" />
                    : <CheckCircle className="w-16 h-16 text-[#9CB39E] mx-auto mb-4" />
                }
                <h2 className="text-2xl font-bold text-[#5D5963]">
                    {allSaved ? '題目生成完成！' : noneSaved ? '題目生成失敗' : '生成部分完成'}
                </h2>
                <p className="text-[#8299A8] mt-2 font-sans">
                    已儲存{' '}
                    <span className="font-bold text-[#5D5963]">{savedCount}</span>
                    {' '}/ {totalCount} 道題目至題庫
                    {allSaved && flaggedList.length === 0 && !verification?.unchecked && <span className="text-[#9CB39E]">　正在跳轉…</span>}
                </p>
                {examplesUsed > 0 && (
                    <p className="text-xs text-[#B3B0A6] font-sans mt-1 inline-flex items-center gap-1">
                        <Sparkles className="w-3.5 h-3.5 text-[#C49A5A]" />
                        參考了 {examplesUsed} 題康軒試卷題目的出題風格（題目都是重新出的）
                    </p>
                )}
                {planPoints.length > 0 && (
                    <p className="text-xs text-[#8A8790] font-sans mt-1" title={planPoints.map(p => `${p.code} ${p.text}`).join('\n')}>
                        這份考卷考到的 108 課綱內容：{planPoints.map(p => p.code).join('、')}
                    </p>
                )}
                {figNote && (
                    <p className="text-xs text-[#8A8790] font-sans mt-1 inline-flex items-center gap-1">
                        <Image className="w-3.5 h-3.5 text-[#8299A8]" />{figNote}
                    </p>
                )}
                {/* 【System 2 驗算】另一個 AI 有沒有真的驗過這些題目：驗過顯示誰驗的；沒驗到一定要讓老師知道（以前會悄悄跳過） */}
                {verification && verification.total > 0 && (
                    verification.unchecked > 0 ? (
                        <div className="mt-4 bg-[#FFF8E6] border border-[#EBD9A8] rounded-xl p-3 text-left text-xs font-sans text-[#8A6A1F] flex gap-2">
                            <AlertTriangle className="w-4 h-4 flex-shrink-0 mt-0.5" />
                            <span>AI 驗算：{verification.message}。在題庫點開題目可以看到每一題有沒有驗過。</span>
                        </div>
                    ) : (
                        <p className="text-xs text-[#8A8790] font-sans mt-1 inline-flex items-center gap-1">
                            <CheckCircle className="w-3.5 h-3.5 text-[#9CB39E]" />AI 驗算：{verification.message}
                        </p>
                    )
                )}
                {/* 答案 AI 沒辦法確定、也換不到更好的題目：已存進題庫，標記「請確認答案」 */}
                {flaggedList.length > 0 && (
                    <div className="mt-5 bg-[#FBEFEE] border border-[#E6C3BF] rounded-xl p-4 text-left text-sm font-sans space-y-2">
                        <p className="font-medium text-[#9A4F47] flex items-center gap-2">
                            <AlertTriangle className="w-4 h-4 flex-shrink-0" />
                            {flaggedList.length} 題的答案請老師確認一下
                        </p>
                        <p className="text-xs text-[#9A4F47]">
                            AI 另外算了一次，結果和題目給的答案不一樣，換了幾題也沒有更好的。題目已經存進題庫，標著「請確認答案」：
                        </p>
                        <ul className="list-disc pl-5 text-xs text-[#9A4F47] space-y-0.5">
                            {flaggedList.slice(0, 5).map((f, i) => (
                                <li key={i}>第 {f.order} 題{f.stem ? `「${f.stem.length > 24 ? f.stem.slice(0, 24) + '…' : f.stem}」` : ''}：{f.reason}</li>
                            ))}
                            {flaggedList.length > 5 && <li>還有 {flaggedList.length - 5} 題</li>}
                        </ul>
                    </div>
                )}

                {/* 失敗說明區塊 */}
                {(partial || noneSaved) && (
                    <div className="mt-5 bg-amber-50 border border-amber-200 rounded-xl p-4 text-left text-sm font-sans space-y-2">
                        <p className="font-medium text-amber-700 flex items-center gap-2">
                            <AlertTriangle className="w-4 h-4 flex-shrink-0" />
                            {noneSaved
                                ? '所有題目均未能儲存'
                                : `${failCount} 道題目沒有存進題庫`}
                        </p>
                        {dupCount > 0 && (
                            <div className="text-amber-700 text-xs leading-relaxed">
                                <p>{dupCount} 題出不來，沒有存進題庫：</p>
                                <ul className="list-disc pl-5 mt-1 space-y-0.5">
                                    {skippedList.slice(0, 5).map((s, i) => (
                                        <li key={i}>第 {s.order} 題{s.stem ? `「${s.stem.length > 24 ? s.stem.slice(0, 24) + '…' : s.stem}」` : ''}：{s.reason}</li>
                                    ))}
                                    {skippedList.length > 5 && <li>還有 {skippedList.length - 5} 題</li>}
                                </ul>
                            </div>
                        )}
                        {aiFail > 0 && (
                            <p className="text-amber-600 text-xs leading-relaxed">
                                {dupCount > 0 ? `另外 ${aiFail} 題` : `${aiFail} 題`}是 AI 沒有出成功。常見原因：AI 回應格式不符合規範、網路逾時、AI 今日免費額度用完（台灣時間早上 8 點重置）。
                                建議減少單次出題數量（10 題以下）後重試，或稍後再試。
                            </p>
                        )}
                        {savedCount > 0 && (
                            <p className="text-[#9CB39E] text-xs">
                                ✓ 已成功儲存的 {savedCount} 題可在題庫中查看並使用。
                            </p>
                        )}
                    </div>
                )}

                {/* 操作按鈕 */}
                <div className="mt-6 flex items-center justify-center gap-3 flex-wrap">
                    {(partial || noneSaved) && (
                        <button
                            onClick={reset}
                            className="px-5 py-2 rounded-lg border border-[#8299A8] text-[#8299A8] font-sans text-sm hover:bg-[#8299A8] hover:text-white transition-colors"
                        >
                            重新出題
                        </button>
                    )}
                    <button
                        onClick={() => setCurrentView('dashboard')}
                        className="glow-btn-blue px-5 py-2 rounded-lg font-sans font-medium text-sm inline-flex items-center gap-1.5"
                    >
                        前往題庫 →
                    </button>
                </div>
            </div>
        );
    }

    // ── 設定與生成畫面 ───────────────────────────────────────────────────
    if (status === 'configuring' || status === 'generating' || status === 'error') {
        return (
            <div className="max-w-3xl mx-auto mt-6 px-2 sm:px-0">
                {/* 課本單元：每個單元的內容、原檔、命題範例（經過 library MCP） */}
                {unitMode && (
                    <CurriculumScope key={units.map(u => u.unit_id).join(',')} units={units}
                        useExamples={useExamples} onUseExamples={setUseExamples}
                        onChars={setUnitChars} disabled={status === 'generating'} />
                )}
                {/* SCAN 結果 */}
                {scanResult && (
                    <div className="morandi-card p-5 mb-5">
                        <div className="flex items-center justify-between mb-2">
                            <h3 className="font-bold text-[#5D5963] text-sm uppercase tracking-wider font-sans flex items-center gap-2">
                                <FileText className="w-4 h-4 text-[#8299A8]" />
                                {figSrc ? '教材原檔' : inputMode === 'text' ? '輸入的教材內容' : '讀到的教材內容'}
                            </h3>
                            <button
                                onClick={() => setShowScanFull(!showScanFull)}
                                className="text-xs text-[#8299A8] font-sans flex items-center gap-1 hover:text-[#5D5963]"
                            >
                                {showScanFull
                                    ? <><ChevronUp   className="w-3.5 h-3.5" />{figSrc ? '收起文字' : '收起'}</>
                                    : <><ChevronDown className="w-3.5 h-3.5" />{figSrc ? '看讀到的文字' : '展開全文'}</>
                                }
                            </button>
                        </div>
                        {/* PDF、圖片：顯示原檔（和教材庫一樣）；讀到的文字收在按鈕裡。Word、文字檔沒有版面可看，照舊顯示文字 */}
                        {figSrc && <SourcePreview src={figSrc} />}
                        {(!figSrc || showScanFull) && (
                            <>
                                {figSrc && <p className="text-[12.5px] text-[#B3B0A6] font-sans mb-1">AI 出題時讀的是這些文字（圖、表格、注音可能讀不完整）：</p>}
                                <p className={`text-[#8299A8] font-sans text-sm leading-relaxed whitespace-pre-line ${showScanFull ? 'max-h-[50vh] overflow-y-auto' : 'line-clamp-4'}`}>
                                    {scanResult.replace(/\r/g, '').replace(/\n{3,}/g, '\n\n').replace(/ {2,}/g, ' ').trim()}
                                </p>
                            </>
                        )}
                    </div>
                )}

                <form onSubmit={handleGenerate} className="morandi-card p-6 space-y-5">
                    <div className="flex items-center justify-between">
                        <h3 className="font-bold text-[#5D5963] text-lg">設定出題參數</h3>
                        {/* #14 通知開關 */}
                        <button type="button" onClick={toggleNotify}
                            title={notifyEnabled ? '關閉完成通知' : '開啟完成通知'}
                            className={`flex items-center gap-1.5 text-xs font-sans px-2.5 py-1.5 rounded-lg border transition-colors ${
                                notifyEnabled
                                    ? 'bg-[#9CB39E]/20 border-[#9CB39E] text-[#9CB39E]'
                                    : 'border-[#B3B0A6] text-[#B3B0A6] hover:border-[#8299A8] hover:text-[#8299A8]'
                            }`}>
                            {notifyEnabled ? <Bell className="w-3.5 h-3.5" /> : <BellOff className="w-3.5 h-3.5" />}
                            {notifyEnabled ? '通知已開' : '完成通知'}
                        </button>
                    </div>

                    {/* 出題中鎖定：fieldset disabled 會停用裡面所有按鈕與輸入框 */}
                    <fieldset disabled={status === 'generating'}
                        className={`space-y-5 min-w-0 transition-opacity ${status === 'generating' ? 'opacity-55 pointer-events-none select-none' : ''}`}>

                    {/* 科目 + 年級（課本單元、教材庫的教材決定了就鎖住，要換按下方「重新選擇」回第一頁） */}
                    {selectedMaterial && !unitMode && (
                        <p className="text-xs font-sans text-[#8299A8] leading-relaxed">
                            教材：{selectedMaterial.filename}
                            {(selectedMaterial.lockSubject || selectedMaterial.lockGrade) && '（科目、年級照教材設定，要換請按下方「重新選擇科目／年級／教材」）'}
                        </p>
                    )}
                    <div className="grid grid-cols-2 gap-4">
                        <div>
                            <label className="block text-sm text-[#5D5963] font-sans mb-1">科目</label>
                            {unitMode || selectedMaterial?.lockSubject ? (
                                <div className="w-full border border-[#E8E6E1] rounded-lg px-3 py-2 font-sans text-sm bg-[#F4F4F1] text-[#5D5963]"
                                    title={unitMode ? '由課本單元決定' : '由教材決定，要換請按下方「重新選擇」'}>{formData.subject}</div>
                            ) : (
                                <ThemedSelect value={formData.subject} options={SUBJECT_OPTIONS}
                                    onChange={handleSubjectChange} />
                            )}
                        </div>
                        <div>
                            <label className="block text-sm text-[#5D5963] font-sans mb-1">年級</label>
                            {unitMode ? (
                                <div className="w-full border border-[#E8E6E1] rounded-lg px-3 py-2 font-sans text-sm bg-[#F4F4F1] text-[#5D5963]"
                                    title="由課本單元決定">{formData.grade}{units[0].semester}學期</div>
                            ) : selectedMaterial?.lockGrade ? (
                                <div className="w-full border border-[#E8E6E1] rounded-lg px-3 py-2 font-sans text-sm bg-[#F4F4F1] text-[#5D5963]"
                                    title="由教材決定，要換請按下方「重新選擇」">{formData.grade}</div>
                            ) : (
                                <ThemedSelect value={formData.grade} options={GRADE_OPTIONS}
                                    onChange={grade => setFormData(prev => ({ ...prev, grade }))} />
                            )}
                        </div>
                    </div>

                    {/* 主題 */}
                    <div>
                        <label className="block text-sm text-[#5D5963] font-sans mb-1">主題 / 單元名稱</label>
                        <input className="w-full border border-[#B3B0A6] rounded-lg px-3 py-2 font-sans text-sm focus:outline-none focus:border-[#8299A8] bg-white"
                            placeholder="例如：等差數列、聲音的傳播、文言文閱讀"
                            value={formData.topic}
                            onChange={e => setFormData({ ...formData, topic: e.target.value })}
                            required />
                    </div>

                    {/* 出題範圍：教材很大但只要其中幾課／某個觀念 */}
                    {scanResult && (
                        <div>
                            <label className="block text-sm text-[#5D5963] font-sans mb-1">
                                <Crosshair className="inline w-4 h-4 mr-1 text-[#8299A8]" />
                                出題範圍
                                <span className="text-xs text-[#B3B0A6] ml-2">選填，不填就用整份教材</span>
                            </label>
                            <input className="w-full border border-[#B3B0A6] rounded-lg px-3 py-2 font-sans text-sm focus:outline-none focus:border-[#8299A8] bg-white"
                                placeholder="例如：第 3 課、第 5 課　／　論語選　／　一元一次方程式"
                                value={formData.materialRange}
                                onChange={e => setFormData({ ...formData, materialRange: e.target.value })} />
                            {/* 英文課本：只用課文／單字／文法出題，課本習題（Say and Write、Listening…）不要 */}
                            {useParts && (
                                <div className="mt-3">
                                    <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-sm font-sans text-[#5D5963]">
                                        <span className="text-[#5D5963]">出題用的內容</span>
                                        {PART_OPTIONS.map(name => (
                                            <label key={name} className="inline-flex items-center gap-1.5 cursor-pointer select-none">
                                                <input type="checkbox" checked={parts.includes(name)}
                                                    onChange={e => setParts(prev => e.target.checked
                                                        ? PART_OPTIONS.filter(n => n === name || prev.includes(n))
                                                        : prev.filter(n => n !== name))} />
                                                {name}
                                                {rangeCheck?.partsOk && rangeCheck.parts?.[name] != null && (
                                                    <span className="text-xs text-[#B3B0A6]">{rangeCheck.parts[name].toLocaleString()} 字</span>
                                                )}
                                            </label>
                                        ))}
                                    </div>
                                    {rangeCheck && !rangeCheck.checking && !rangeCheck.error && rangeCheck.partsOk === false && (
                                        <p className="mt-1 text-xs font-sans text-[#C49A5A]">
                                            這份教材分不出課文、單字、文法和習題（找不到 Dialogue、Word Bank、Grammar 這類小標題），會整份交給 AI。
                                        </p>
                                    )}
                                    {useParts && !parts.length && (
                                        <p className="mt-1 text-xs font-sans text-red-500">至少要勾一項。</p>
                                    )}
                                </div>
                            )}
                            <div className="mt-1.5 text-xs font-sans min-h-[1.25rem]">
                                {partsApplied && !formData.materialRange.trim() ? (
                                    rangeCheck.chars > 0 && (
                                        <span className={rangeCheck.chars > 8000 ? 'text-[#C49A5A]' : 'text-[#B3B0A6]'}>
                                            AI 會看到勾選的內容，共 {rangeCheck.chars.toLocaleString()} 字
                                            {rangeCheck.chars > 8000 ? '（太長，AI 只會看濃縮後的 8,000 字，建議填上要考的課）' : ''}
                                        </span>
                                    )
                                ) : !formData.materialRange.trim() ? (
                                    scanResult.length > 4000 && (
                                        <span className="text-[#C49A5A]">
                                            這份教材約 {scanResult.length.toLocaleString()} 字，不填範圍時 AI 只會看到其中一小部分，建議填上要考的課。
                                        </span>
                                    )
                                ) : rangeCheck?.checking ? (
                                    <span className="text-[#B3B0A6] inline-flex items-center gap-1"><Loader className="w-3 h-3 animate-spin" />尋找中…</span>
                                ) : rangeCheck?.error ? (
                                    <span className="text-red-500">無法檢查範圍：{rangeCheck.error}</span>
                                ) : rangeCheck && (
                                    <div className="flex flex-wrap items-center gap-1.5">
                                        {rangeCheck.found.map(f => (
                                            <span key={f} className="inline-flex items-center gap-1 rounded-full bg-[#9CB39E]/15 text-[#5E7D61] px-2 py-0.5">
                                                <CheckCircle className="w-3 h-3" />{f}
                                            </span>
                                        ))}
                                        {rangeCheck.missing.map(m => (
                                            <span key={m} className="inline-flex items-center gap-1 rounded-full bg-red-50 text-red-500 px-2 py-0.5">
                                                <XCircle className="w-3 h-3" />找不到「{m}」
                                            </span>
                                        ))}
                                        {rangeCheck.chars > 0 && (
                                            <span className="text-[#B3B0A6]">共 {rangeCheck.chars.toLocaleString()} 字{rangeCheck.chars > 8000 ? '（太長，AI 只會看濃縮後的 8,000 字）' : ''}</span>
                                        )}
                                    </div>
                                )}
                            </div>
                        </div>
                    )}

                    {/* 試卷結構（大題順序參考國中段考卷；題組為其中一個大題） */}
                    <div>
                        <div className="flex items-center justify-between mb-2">
                            <label className="block text-sm text-[#5D5963] font-sans">
                                <BookOpen className="inline w-4 h-4 mr-1 text-[#8299A8]" />
                                試卷結構
                                <span className="text-xs text-[#B3B0A6] ml-2">依段考卷大題順序，題數設 0 即不出</span>
                            </label>
                            <span className={`text-xs font-sans font-medium px-2 py-0.5 rounded-full ${
                                totalCount > MAX_TOTAL ? 'bg-[#BA8781] text-white'
                                : totalCount > 0 ? 'bg-[#8299A8] text-white' : 'bg-[#E8E6E1] text-[#B3B0A6]'
                            }`}>
                                合計 {totalCount} 題{totalCount > MAX_TOTAL && `（上限 ${MAX_TOTAL}）`}
                            </span>
                        </div>
                        {thinMaterial && (
                            <p className="text-xs font-sans text-amber-700 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2">
                                教材內容約 {usableChars.toLocaleString()} 字，要出 {totalCount} 題，平均每題不到 {CHARS_PER_QUESTION} 字，考點容易不夠分、題目容易重複。
                                {unitMode ? '建議減少題數，或多選幾個單元。' : '建議減少題數，或在「出題範圍」多填幾課。'}
                            </p>
                        )}

                        <div className="border border-[#E8E6E1] rounded-lg overflow-hidden">
                            <div className="grid grid-cols-[1fr_auto_auto] gap-2 px-4 py-2 bg-[#F4F4F1] text-xs text-[#8299A8] font-sans tracking-wider">
                                <span>大題</span>
                                <span className="text-center w-44">題數</span>
                                <span className="text-right w-20">配分/題</span>
                            </div>

                            {(() => {
                                let n = 0;
                                return typeCfg.map((r, idx) => {
                                    const cnt    = rowCount(r);
                                    const active = cnt > 0;
                                    const num    = active ? `${CN_NUM[n++] ?? n}、` : '';
                                    const isGroup = r.mode === 'group';
                                    return (
                                        <div key={r.key}
                                            className={`grid grid-cols-[1fr_auto_auto] gap-2 items-center px-4 py-3 font-sans text-sm transition-colors ${
                                                idx % 2 === 0 ? 'bg-white' : 'bg-[#FAFAF9]'
                                            } ${active ? 'border-l-2 border-[#8299A8]' : 'border-l-2 border-transparent'}`}
                                        >
                                            <div>
                                                <span className={`font-medium ${active ? 'text-[#5D5963]' : 'text-[#B3B0A6]'}`}>
                                                    {num}{r.label}
                                                </span>
                                                <span className="text-xs text-[#B3B0A6] ml-2 hidden sm:inline">{r.desc}</span>
                                                <div className="flex items-center gap-2 mt-1.5">
                                                    <div className="inline-flex rounded-full border border-[#B3B0A6] overflow-hidden text-[12.5px]">
                                                        {[['single', '單題'], ['group', '題組']].map(([m, txt]) => (
                                                            <button key={m} type="button" onClick={() => setMode(r.key, m)}
                                                                className={`px-2.5 py-0.5 flex items-center gap-0.5 transition-colors ${
                                                                    r.mode === m
                                                                        ? 'bg-[#8299A8] text-white'
                                                                        : 'bg-white text-[#8299A8] hover:bg-[#8299A8]/15'
                                                                }`}>
                                                                {m === 'group' && <Layers className="w-3 h-3" />}{txt}
                                                            </button>
                                                        ))}
                                                    </div>
                                                </div>
                                            </div>

                                            <div className="w-44 flex flex-col items-end gap-1.5">
                                                {isGroup ? (
                                                    <span className={`text-sm font-medium pr-1 ${active ? 'text-[#5D5963]' : 'text-[#B3B0A6]'}`}>
                                                        {active ? `${r.sizes.length} 組・共 ${cnt} 題` : '尚未新增'}
                                                    </span>
                                                ) : (
                                                    <Stepper value={r.count} unit="題" active={active}
                                                        onDec={() => setCount(r.key, r.count - 1)}
                                                        onInc={() => setCount(r.key, r.count + 1)}
                                                        onSet={v => setCount(r.key, v)}
                                                        decDisabled={r.count === 0} />
                                                )}
                                            </div>

                                            <div className="flex items-center gap-1 w-20 justify-end">
                                                <input
                                                    type="number" min="1" max="100"
                                                    disabled={!active}
                                                    className="w-12 border border-[#B3B0A6] rounded px-1.5 py-1 text-xs text-center focus:outline-none focus:border-[#8299A8] bg-white disabled:bg-[#F4F4F1] disabled:text-[#B3B0A6]"
                                                    value={r.points}
                                                    onChange={e => updateType(r.key, 'points', Number(e.target.value))}
                                                />
                                                <span className="text-xs text-[#B3B0A6]">分</span>
                                            </div>

                                            {isGroup && (
                                                <div className="col-span-3 mt-1 flex flex-wrap items-center gap-2">
                                                    {r.sizes.map((n, gi) => (
                                                        <div key={gi}
                                                            className="flex items-center gap-2 rounded-lg border border-[#E8E6E1] bg-white pl-3 pr-1.5 py-1.5 shadow-[0_1px_2px_rgba(93,89,99,0.06)]">
                                                            <span className="text-xs font-medium text-[#8299A8] whitespace-nowrap">第 {gi + 1} 組</span>
                                                            <Stepper value={n} unit="題" active min={1}
                                                                onDec={() => setGroupSize(r.key, gi, n - 1)}
                                                                onInc={() => setGroupSize(r.key, gi, n + 1)}
                                                                onSet={v => setGroupSize(r.key, gi, v)}
                                                                decDisabled={n <= 1} />
                                                            <button type="button" onClick={() => removeGroupFrom(r.key, gi)}
                                                                className="w-6 h-6 rounded flex items-center justify-center text-[#B3B0A6] hover:bg-[#F4F4F1] hover:text-[#5D5963] transition-colors" title="刪除這一組">
                                                                <X className="w-3.5 h-3.5" />
                                                            </button>
                                                        </div>
                                                    ))}
                                                    <button type="button" onClick={() => addGroupTo(r.key)}
                                                        className="flex items-center gap-1 rounded-lg border border-dashed border-[#8299A8]/60 px-3 py-[11px] text-xs font-sans text-[#8299A8] hover:bg-[#8299A8]/10 hover:border-[#8299A8] transition-colors">
                                                        <Plus className="w-3 h-3" /> 新增一組
                                                    </button>
                                                </div>
                                            )}
                                        </div>
                                    );
                                });
                            })()}

                            {totalCount > 0 && (
                                <div className="px-4 py-2 bg-[#F4F4F1] border-t border-[#E8E6E1] flex justify-between items-center">
                                    <span className="text-xs text-[#8299A8] font-sans">預估總分</span>
                                    <span className="text-sm font-bold text-[#5D5963] font-sans">{totalScore} 分</span>
                                </div>
                            )}
                        </div>
                    </div>

                    {/* Bloom 認知層次 */}
                    <div>
                        <label className="block text-sm text-[#5D5963] font-sans mb-1">目標認知層次（選填）</label>
                        <div className="flex flex-wrap gap-2">
                            {BLOOM_OPTIONS.map(b => (
                                <button key={b} type="button"
                                    onClick={() => setFormData({ ...formData, bloomTarget: formData.bloomTarget === b ? '' : b })}
                                    className={`text-xs px-3 py-1 rounded-full font-sans border transition-colors ${
                                        formData.bloomTarget === b
                                            ? 'bg-[#8299A8] text-white border-[#8299A8]'
                                            : 'bg-white text-[#5D5963] border-[#B3B0A6] hover:border-[#8299A8]'
                                    }`}>
                                    {b}
                                </button>
                            ))}
                        </div>
                    </div>

                    {/* 先用哪個 AI（課後作業出題也共用這個設定） */}
                    <AiFirstPicker />

                    {/* 讀圖出題：教材是 PDF／圖片才有 */}
                    {figAvail && (!unitMode || figSrc?.kind === 'unit') && (
                        <div className="border border-[#D9D6CC] rounded-lg px-3 py-2.5 bg-[#FAF9F6]">
                            <label className="flex items-center gap-2 cursor-pointer select-none">
                                <input type="checkbox" checked={figOn} onChange={e => setFigOn(e.target.checked)} />
                                <Image size={15} className="text-[#8299A8]" />
                                <span className="text-sm font-sans text-[#5D5963]">讀圖出題（題目可以附教材裡的圖）</span>
                            </label>
                            {figOn && (
                                <p className="mt-1.5 pl-6 text-xs font-sans text-[#8A8790] leading-relaxed">
                                    {figSrc?.kind === 'unit'
                                        ? `AI 會看「${figSrc.label || '課本'}」課本裡有圖的頁，題目附的是課本原圖；同一份課本看過一次就記住了。`
                                        : 'AI 會自己找教材裡有圖的頁（有填教材範圍就只找那一段），同一份教材看過一次就記住了。'}
                                </p>
                            )}
                        </div>
                    )}
                    </fieldset>

                    {/* 錯誤提示 */}
                    {error && (
                        <div className="bg-red-50 border border-red-200 rounded-lg px-3 py-2">
                            <p className="text-red-600 text-sm font-sans">{error}</p>
                        </div>
                    )}

                    {/* 操作按鈕 */}
                    <div className="flex gap-3">
                        {status === 'generating' ? (
                            <button type="button" onClick={() => abortRef.current?.abort()}
                                className="px-5 py-2.5 rounded-lg font-sans text-sm text-red-600 border border-red-300 hover:bg-red-50 transition-colors">
                                取消出題
                            </button>
                        ) : (
                            <button type="button" onClick={reset}
                                className="px-5 py-2.5 rounded-lg font-sans text-sm text-[#8299A8] border border-[#B3B0A6] hover:bg-[#F4F4F1] transition-colors">
                                {unitMode ? '重新選單元' : selectedMaterial ? '重新選擇科目／年級／教材' : '重新上傳'}
                            </button>
                        )}
                        <button type="submit" disabled={status === 'generating' || totalCount === 0 || totalCount > MAX_TOTAL}
                            className="flex-1 glow-btn-green px-6 py-2.5 rounded-lg font-sans font-medium inline-flex items-center justify-center space-x-2 disabled:opacity-50 disabled:cursor-not-allowed">
                            {status === 'generating' ? (
                                <><Loader className="w-5 h-5 animate-spin" />
                                <span>
                                    {progress.current > 0
                                        ? `出題中（第 ${progress.current}／${progress.total} 題）…`
                                        : progress.message || 'AI 準備中…'}
                                </span></>
                            ) : (
                                <><Play className="w-5 h-5" />
                                <span>開始 AI 智能命題（共 {totalCount} 題）</span></>
                            )}
                        </button>
                    </div>
                    {totalCount > 0 && totalCount <= MAX_TOTAL && (
                        status === 'generating' ? (
                            <p className="text-xs text-[#8299A8] font-sans text-center leading-relaxed">
                                已經過 {elapsedText}（預估{estText}）。AI 正在出題，請不要關閉或離開這個頁面。
                            </p>
                        ) : (
                            <p className="text-xs text-[#8299A8] font-sans text-center leading-relaxed">
                                預估需要{estText}。題數越多越久。
                            </p>
                        )
                    )}
                    <p className="text-xs text-[#B3B0A6] font-sans text-center">
                        提示：<kbd className="bg-[#F4F4F1] px-1.5 py-0.5 rounded text-[12px] border border-[#E8E6E1]">Ctrl</kbd>
                        +<kbd className="bg-[#F4F4F1] px-1.5 py-0.5 rounded text-[12px] border border-[#E8E6E1]">Enter</kbd> 快速開始出題
                    </p>
                </form>
            </div>
        );
    }

    // ── 上傳畫面（初始）──────────────────────────────────────────────────
    return (
        <div className="max-w-3xl mx-auto mt-6 px-2 sm:px-0">
            <div className="text-center mb-6">
                <h2 className="text-2xl sm:text-3xl font-bold text-[#5D5963] mb-3">
                    語義文件佈局分析 (SCAN)
                </h2>
                <p className="text-[#8299A8] font-sans text-sm sm:text-base">
                    {SHOW_UPLOAD_SOURCES ? '選課本單元或上傳教材，AI 萃取關鍵知識後自動命題。' : '選課本單元，AI 萃取關鍵知識後自動命題。'}
                </p>
            </div>

            {/* ── 教材庫快選 ───────────────────────────────────────────── */}
            {matError && (
                <div className="mb-4 bg-red-50 border border-red-200 rounded-lg px-3 py-2 text-sm font-sans text-red-600">教材清單載入失敗，請重新整理頁面再試。</div>
            )}
            {materials.length > 0 && (
                <div className="mb-4 bg-white rounded-xl border border-[#E8E6E1] p-4">
                    <label className="block text-xs font-semibold text-[#8299A8] font-sans mb-2 flex items-center gap-1.5">
                        <BookOpen className="w-3.5 h-3.5" />
                        從教材庫選取（選好後設定出題參數）
                    </label>
                    <div className="flex flex-wrap sm:flex-nowrap gap-2">
                        {/* 先選科目、年級，下面的教材清單只列符合的 */}
                        <select aria-label="篩選科目" value={matSubject} onChange={e => setMatSubject(e.target.value)}
                            className="border border-[#B3B0A6] rounded-lg px-2 py-2 text-sm font-sans focus:outline-none focus:border-[#8299A8] bg-white text-[#5D5963]">
                            <option value="">全部科目</option>
                            {CORE_SUBJECTS.map(s => <option key={s} value={s}>{s}</option>)}
                        </select>
                        <select aria-label="篩選年級" value={matGrade} onChange={e => setMatGrade(e.target.value)}
                            className="border border-[#B3B0A6] rounded-lg px-2 py-2 text-sm font-sans focus:outline-none focus:border-[#8299A8] bg-white text-[#5D5963]">
                            <option value="">全部年級</option>
                            {['國一', '國二', '國三'].map(g => <option key={g} value={g}>{g}</option>)}
                        </select>
                        <select
                            className="flex-1 min-w-0 border border-[#B3B0A6] rounded-lg px-3 py-2 text-sm font-sans focus:outline-none focus:border-[#8299A8] bg-white text-[#5D5963]"
                            value={selectedMaterial?.id || ''}
                            onChange={e => {
                                const mat = materials.find(m => m.id === e.target.value) || null;
                                applyMaterial(mat);
                            }}
                        >
                            <option value="">{filteredMaterials.length ? '— 選擇教材 —' : '— 沒有符合的教材 —'}</option>
                            {filteredMaterials.map(m => (
                                <option key={m.id} value={m.id}>
                                    {m.filename}{m.subject ? ` [${m.subject}]` : ''}{m.grade ? ` ${m.grade}` : ''}
                                </option>
                            ))}
                        </select>
                        {selectedMaterial && (
                            <button
                                onClick={() => applyMaterial(null)}
                                className="px-3 py-2 text-xs rounded-lg border border-[#B3B0A6] text-[#B3B0A6] hover:border-red-300 hover:text-red-400 transition-colors font-sans"
                            >
                                清除
                            </button>
                        )}
                    </div>
                    {selectedMaterial && (
                        <p className="text-xs text-[#9CB39E] font-sans mt-1.5 flex items-center gap-1">
                            ✓ 已載入「{selectedMaterial.filename}」，可直接設定出題參數
                        </p>
                    )}
                </div>
            )}

            <p className="text-xs text-[#B3B0A6] font-sans text-center mb-3">
                {SHOW_UPLOAD_SOURCES ? '— 或選課本單元、上傳新教材 —' : '— 或選課本單元 —'}
            </p>

            {/* ── #6/#7 輸入模式切換 Tab ────────────────────────────────── */}
            {/* 只剩課本單元時不用顯示切換列 */}
            {/* 手機上排成 2×2（四個擠一排時「圖片 / 截圖」會斷成兩行） */}
            {SHOW_UPLOAD_SOURCES && <div className="grid grid-cols-2 sm:flex bg-[#F4F4F1] rounded-xl p-1 mb-4 gap-1">
                {[
                    { id: 'curriculum', icon: Library, label: '課本單元', desc: '康軒・各科各冊' },
                    { id: 'file',  icon: FileText, label: '文件上傳',  desc: 'PDF / DOCX / TXT' },
                    { id: 'image', icon: Camera,   label: '圖片 / 截圖', desc: 'JPG / PNG / WEBP' },
                    { id: 'text',  icon: AlignLeft, label: '直接輸入', desc: '貼上教材文字' },
                ].map(m => (
                    <button key={m.id} onClick={() => { setInputMode(m.id); setError(''); }}
                        className={`flex-1 flex flex-col items-center py-2.5 px-2 rounded-lg text-xs font-sans whitespace-nowrap transition-colors ${
                            inputMode === m.id
                                ? 'bg-white shadow-sm text-[#5D5963] font-medium'
                                : 'text-[#B3B0A6] hover:text-[#8299A8]'
                        }`}>
                        <m.icon className="w-4 h-4 mb-0.5" />
                        <span>{m.label}</span>
                        <span className={`text-[12px] hidden sm:block ${inputMode === m.id ? 'text-[#B3B0A6]' : 'text-[#D4D1CD]'}`}>
                            {m.desc}
                        </span>
                    </button>
                ))}
            </div>}

            {/* ── 課本單元（科目 → 冊別 → 單元）────────────────────────── */}
            {inputMode === 'curriculum' && (
                <CurriculumPicker initialUnits={lastUnits} onConfirm={applyUnits} />
            )}

            {/* ── 文件上傳 ─────────────────────────────────────────────── */}
            {inputMode === 'file' && (
                <div
                    className="morandi-card border-dashed border-2 border-[#8299A8] bg-white p-10 sm:p-12 text-center cursor-pointer hover:border-[#5D5963] transition-colors"
                    onClick={status === 'idle' ? handleUploadClick : undefined}
                    onDragOver={e => e.preventDefault()}
                    onDrop={e => {
                        e.preventDefault();
                        const file = e.dataTransfer.files[0];
                        if (file) handleFileChange({ target: { files: [file] } });
                    }}
                >
                    {status === 'uploading' ? (
                        <>
                            <Loader className="w-14 h-14 text-[#8299A8] mx-auto mb-4 animate-spin" />
                            <p className="text-[#5D5963] font-sans font-medium">文件分析中，請稍候…</p>
                            <p className="text-[#B3B0A6] font-sans text-sm mt-1">正在萃取文字內容</p>
                        </>
                    ) : (
                        <>
                            <UploadCloud className="w-14 h-14 text-[#8299A8] mx-auto mb-4" />
                            <h3 className="text-lg font-bold text-[#5D5963] mb-2">拖曳檔案至此，或點擊上傳</h3>
                            <p className="text-sm text-[#B3B0A6] font-sans mb-4">支援 PDF、DOCX、TXT，最大 20MB</p>
                            {error && (
                                <div className="bg-red-50 border border-red-200 rounded-lg px-3 py-2 mb-4 inline-block">
                                    <p className="text-red-600 text-sm font-sans">{error}</p>
                                </div>
                            )}
                            <input type="file" ref={fileInputRef} className="hidden"
                                accept=".pdf,.docx,.txt" onChange={handleFileChange} />
                            <button onClick={e => { e.stopPropagation(); handleUploadClick(); }}
                                className="glow-btn-blue px-6 py-3 rounded-lg font-sans font-medium text-base inline-flex items-center gap-2">
                                <FileText className="w-5 h-5" />選擇文件
                            </button>
                        </>
                    )}
                </div>
            )}

            {/* ── #6/#7 圖片 / 截圖上傳 ────────────────────────────────── */}
            {inputMode === 'image' && (
                <div
                    className="morandi-card border-dashed border-2 border-[#9CB39E] bg-white p-10 sm:p-12 text-center cursor-pointer hover:border-[#7A9E7E] transition-colors"
                    onClick={status === 'idle' ? handleImageClick : undefined}
                    onDragOver={e => e.preventDefault()}
                    onDrop={status === 'idle' ? handleImageDrop : undefined}
                >
                    {status === 'uploading' ? (
                        <>
                            <Loader className="w-14 h-14 text-[#9CB39E] mx-auto mb-4 animate-spin" />
                            <p className="text-[#5D5963] font-sans font-medium">圖片識別中，請稍候…</p>
                            <p className="text-[#B3B0A6] font-sans text-sm mt-1">AI 正在分析圖片內容</p>
                        </>
                    ) : (
                        <>
                            <Camera className="w-14 h-14 text-[#9CB39E] mx-auto mb-4" />
                            <h3 className="text-lg font-bold text-[#5D5963] mb-2">上傳課本截圖或掃描件</h3>
                            <p className="text-sm text-[#B3B0A6] font-sans mb-1">支援 JPG / PNG / WEBP，最大 10MB</p>
                            <p className="text-xs text-[#B3B0A6] font-sans mb-4">
                                適合：課本頁面截圖、手寫筆記、舊試卷掃描
                            </p>
                            {error && (
                                <div className="bg-red-50 border border-red-200 rounded-lg px-3 py-2 mb-4 inline-block">
                                    <p className="text-red-600 text-sm font-sans">{error}</p>
                                </div>
                            )}
                            <input type="file" ref={imageInputRef} className="hidden"
                                accept="image/*" onChange={handleImageChange} />
                            <button onClick={e => { e.stopPropagation(); handleImageClick(); }}
                                className="px-6 py-3 rounded-lg font-sans font-medium text-base inline-flex items-center gap-2 bg-[#9CB39E] text-white hover:bg-[#7A9E7E] transition-colors">
                                <Image className="w-5 h-5" />選擇圖片
                            </button>
                        </>
                    )}
                </div>
            )}

            {/* ── #7 直接貼上文字 ──────────────────────────────────────── */}
            {inputMode === 'text' && (
                <div className="morandi-card p-6 space-y-4">
                    <div>
                        <label className="block text-sm font-medium text-[#5D5963] font-sans mb-2">
                            貼上或輸入教材內容
                        </label>
                        <textarea
                            className="w-full h-48 border border-[#B3B0A6] rounded-xl px-3 py-2.5 font-sans text-sm focus:outline-none focus:border-[#8299A8] bg-white resize-none leading-relaxed"
                            placeholder="在此貼上課文、講義、筆記內容…&#10;&#10;AI 將根據這些文字出題，內容越詳細，題目品質越高。"
                            value={directText}
                            onChange={e => setDirectText(e.target.value)}
                        />
                        <p className="text-xs text-[#B3B0A6] font-sans mt-1 text-right">
                            {directText.length} 字
                        </p>
                    </div>
                    {error && (
                        <div className="bg-red-50 border border-red-200 rounded-lg px-3 py-2">
                            <p className="text-red-600 text-sm font-sans">{error}</p>
                        </div>
                    )}
                    <button
                        onClick={handleDirectTextSubmit}
                        disabled={!directText.trim()}
                        className="w-full glow-btn-blue py-3 rounded-xl font-sans font-medium inline-flex items-center justify-center gap-2 disabled:opacity-40"
                    >
                        <Play className="w-5 h-5" />
                        使用此內容出題
                    </button>
                </div>
            )}

            <div className="mt-4 text-center">
                <button onClick={() => { setUnits([]); setScanResult(''); setStatus('configuring'); }}
                    className="text-sm text-[#B3B0A6] font-sans hover:text-[#8299A8] underline">
                    沒有教材？直接設定出題參數
                </button>
            </div>
        </div>
    );
}
