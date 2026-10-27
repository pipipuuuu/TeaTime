import React, { useRef, useState, useEffect, useCallback } from 'react';
import {
    UploadCloud, Play, CheckCircle, XCircle, AlertTriangle, Loader,
    ChevronDown, ChevronUp, FileText, Plus, Minus, BookOpen, Image,
    AlignLeft, Bell, BellOff, Camera,
} from 'lucide-react';
import { ExamService, MaterialService } from '../services/api.js';

const SUBJECT_OPTIONS = ['國文', '數學', '英文', '自然科學', '物理', '化學', '生物', '歷史', '地理', '公民', '社會'];
const GRADE_OPTIONS   = ['國一', '國二', '國三', '高一', '高二', '高三'];
const BLOOM_OPTIONS   = ['記憶', '理解', '應用', '分析', '評鑑', '創作'];

const QUESTION_TYPES = [
    { type: 'single',      label: '單選題', desc: '四選一，唯一正解',   defaultPoints: 4  },
    { type: 'multiple',    label: '多選題', desc: '多個正確答案',       defaultPoints: 6  },
    { type: 'fill',        label: '填充題', desc: '填入空格',           defaultPoints: 4  },
    { type: 'calculation', label: '計算題', desc: '列式求解',           defaultPoints: 10 },
    { type: 'short',       label: '簡答題', desc: '文字說明作答',       defaultPoints: 8  },
];

const MAX_TOTAL = 30;

const DEFAULT_TYPE_CONFIG = QUESTION_TYPES.map(t => ({
    type:   t.type,
    count:  t.type === 'single' ? 3 : 0,
    points: t.defaultPoints,
}));

// ── #14 瀏覽器通知 ────────────────────────────────────────────────────────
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
    const imageInputRef = useRef(null);

    // ── 教材庫選取 ─────────────────────────────────────────────────────
    const [materials, setMaterials]           = useState([]);
    const [selectedMaterial, setSelectedMaterial] = useState(null);
    const [matLoading, setMatLoading]         = useState(false);

    useEffect(() => {
        setMatLoading(true);
        MaterialService.listMaterials()
            .then(data => setMaterials(data))
            .catch(() => {})
            .finally(() => setMatLoading(false));
    }, []);

    const applyMaterial = useCallback(async (mat) => {
        if (!mat) {
            setSelectedMaterial(null);
            setScanResult('');
            setStatus('idle');
            return;
        }
        try {
            const full = await MaterialService.getMaterialContent(mat.id);
            setSelectedMaterial(mat);
            setScanResult(full.content || '');
            setStatus('configuring');
            setFormData(prev => ({
                ...prev,
                subject: full.subject || prev.subject,
                grade:   full.grade   || prev.grade,
                topic:   full.filename.replace(/\.[^.]+$/, ''),
            }));
        } catch (e) {
            setError(e.message);
        }
    }, []);

    // ── 上傳模式 #6 #7 ─────────────────────────────────────────────────
    // 'file' = 文件上傳（PDF/DOCX/TXT）
    // 'image' = 圖片/截圖/掃描
    // 'text' = 直接貼上文字
    const [inputMode, setInputMode] = useState('file');
    const [imagePreview, setImagePreview] = useState(null); // base64 preview URL

    const [status, setStatus]               = useState('idle');
    const [scanResult, setScanResult]       = useState('');
    const [showScanFull, setShowScanFull]   = useState(false);
    const [error, setError]                 = useState('');
    const [progress, setProgress]           = useState({ current: 0, total: 0 });
    const [savedCount, setSavedCount]       = useState(0);
    const [formData, setFormData]           = useState({
        subject:          '數學',
        grade:            '國二',
        topic:            '',
        difficultyTarget: 2,
        bloomTarget:      '',
    });
    const [typeCfg, setTypeCfg] = useState(DEFAULT_TYPE_CONFIG);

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
    const totalCount = typeCfg.reduce((s, t) => s + t.count, 0);

    const updateType = (type, field, value) => {
        setTypeCfg(prev => prev.map(t =>
            t.type === type ? { ...t, [field]: value } : t
        ));
    };

    const changeCount = (type, delta) => {
        setTypeCfg(prev => {
            const current  = prev.find(t => t.type === type)?.count ?? 0;
            const newCount = Math.max(0, Math.min(current + delta, MAX_TOTAL));
            const other    = prev.filter(t => t.type !== type).reduce((s, t) => s + t.count, 0);
            if (newCount + other > MAX_TOTAL) return prev;
            return prev.map(t => t.type === type ? { ...t, count: newCount } : t);
        });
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
            setScanResult(result);
            setStatus('configuring');
        } catch (err) {
            setError(err.message || '上傳失敗，請確認後端服務是否啟動。');
            setStatus('error');
        }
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
        // 顯示預覽
        const reader = new FileReader();
        reader.onload = ev => setImagePreview(ev.target.result);
        reader.readAsDataURL(file);

        setStatus('uploading');
        setError('');
        try {
            const result = await ExamService.uploadImage(file);
            setScanResult(result);
            setStatus('configuring');
        } catch (err) {
            setError(err.message || '圖片分析失敗，請確認後端服務是否啟動。');
            setStatus('error');
            setImagePreview(null);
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
        setScanResult(directText.trim());
        setStatus('configuring');
        setError('');
    };

    // ── 出題 ─────────────────────────────────────────────────────────────
    const handleGenerate = useCallback(async (e) => {
        if (e?.preventDefault) e.preventDefault();
        if (!formData.topic.trim()) { setError('請填寫主題'); return; }
        if (totalCount === 0)       { setError('請至少設定一種題型的題數'); return; }

        setStatus('generating');
        setProgress({ current: 0, total: totalCount });
        setError('');

        // #14 請求通知權限
        requestNotificationPermission();

        try {
            const questionTypes = typeCfg
                .filter(t => t.count > 0)
                .map(t => ({ type: t.type, count: t.count, points: t.points }));

            const req = {
                subject:         formData.subject,
                grade:           formData.grade,
                topic:           formData.topic,
                questionCount:   totalCount,
                documentContext: scanResult,
                difficultyLevel: formData.difficultyTarget,
                bloomTarget:     formData.bloomTarget || '',
                questionTypes,
            };

            let _savedCount = 0;
            await ExamService.generateExamStream(req,
                ({ current, total }) => setProgress({ current, total }),
                ({ saved }) => {
                    _savedCount = saved;
                    setSavedCount(saved);
                    // #14 傳送瀏覽器通知
                    if (notifyEnabled) {
                        sendNotification(
                            _savedCount >= totalCount ? 'TeaTime 出題完成 ✓' : 'TeaTime 出題部分完成',
                            `已儲存 ${saved} / ${totalCount} 道題目至題庫`
                        );
                    }
                },
            );

            setStatus('done');
            // 全數成功才自動跳轉；有失敗則留在畫面讓老師看清楚原因
            if (_savedCount >= totalCount) {
                setTimeout(() => setCurrentView('dashboard'), 2500);
            }
        } catch (err) {
            setError(err.message || '出題失敗，請稍後再試。');
            setStatus('error');
        }
    }, [formData, totalCount, typeCfg, scanResult, notifyEnabled, setCurrentView]);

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
        setScanResult('');
        setImagePreview(null);
        setDirectText('');
        setError('');
        if (fileInputRef.current)  fileInputRef.current.value  = '';
        if (imageInputRef.current) imageInputRef.current.value = '';
    };

    // ── 完成畫面 ─────────────────────────────────────────────────────────
    if (status === 'done') {
        const allSaved  = savedCount >= totalCount;
        const noneSaved = savedCount === 0;
        const partial   = !allSaved && savedCount > 0;
        const failCount = totalCount - savedCount;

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
                    {allSaved && <span className="text-[#9CB39E]">　正在跳轉…</span>}
                </p>

                {/* 失敗說明區塊 */}
                {(partial || noneSaved) && (
                    <div className="mt-5 bg-amber-50 border border-amber-200 rounded-xl p-4 text-left text-sm font-sans space-y-2">
                        <p className="font-medium text-amber-700 flex items-center gap-2">
                            <AlertTriangle className="w-4 h-4 flex-shrink-0" />
                            {noneSaved
                                ? '所有題目均未能儲存'
                                : `${failCount} 道題目因 AI 驗證失敗而略過`}
                        </p>
                        <p className="text-amber-600 text-xs leading-relaxed">
                            常見原因：AI 回應格式不符合規範、網路逾時、Gemini API 配額耗盡。
                            建議減少單次出題數量（10 題以下）後重試，或稍後再試。
                        </p>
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
                {/* SCAN 結果 */}
                {scanResult && (
                    <div className="morandi-card p-5 mb-5">
                        <div className="flex items-center justify-between mb-2">
                            <h3 className="font-bold text-[#5D5963] text-sm uppercase tracking-wider font-sans flex items-center gap-2">
                                <FileText className="w-4 h-4 text-[#8299A8]" />
                                {inputMode === 'image' ? '圖片識別結果' : inputMode === 'text' ? '輸入的教材內容' : 'SCAN 分析結果'}
                            </h3>
                            <button
                                onClick={() => setShowScanFull(!showScanFull)}
                                className="text-xs text-[#8299A8] font-sans flex items-center gap-1 hover:text-[#5D5963]"
                            >
                                {showScanFull
                                    ? <><ChevronUp   className="w-3.5 h-3.5" />收起</>
                                    : <><ChevronDown className="w-3.5 h-3.5" />展開全文</>
                                }
                            </button>
                        </div>
                        {imagePreview && inputMode === 'image' && (
                            <img src={imagePreview} alt="上傳圖片"
                                className="w-full max-h-40 object-contain rounded-lg mb-3 border border-[#E8E6E1]" />
                        )}
                        <p className={`text-[#8299A8] font-sans text-sm whitespace-pre-wrap leading-relaxed ${showScanFull ? '' : 'line-clamp-4'}`}>
                            {scanResult}
                        </p>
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

                    {/* 科目 + 年級 */}
                    <div className="grid grid-cols-2 gap-4">
                        <div>
                            <label className="block text-sm text-[#5D5963] font-sans mb-1">科目</label>
                            <select className="w-full border border-[#B3B0A6] rounded-lg px-3 py-2 font-sans text-sm focus:outline-none focus:border-[#8299A8] bg-white"
                                value={formData.subject}
                                onChange={e => setFormData({ ...formData, subject: e.target.value })}>
                                {SUBJECT_OPTIONS.map(s => <option key={s} value={s}>{s}</option>)}
                            </select>
                        </div>
                        <div>
                            <label className="block text-sm text-[#5D5963] font-sans mb-1">年級</label>
                            <select className="w-full border border-[#B3B0A6] rounded-lg px-3 py-2 font-sans text-sm focus:outline-none focus:border-[#8299A8] bg-white"
                                value={formData.grade}
                                onChange={e => setFormData({ ...formData, grade: e.target.value })}>
                                {GRADE_OPTIONS.map(g => <option key={g} value={g}>{g}</option>)}
                            </select>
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

                    {/* 題型配置 */}
                    <div>
                        <div className="flex items-center justify-between mb-2">
                            <label className="block text-sm text-[#5D5963] font-sans">
                                <BookOpen className="inline w-4 h-4 mr-1 text-[#8299A8]" />
                                題型配置
                            </label>
                            <span className={`text-xs font-sans font-medium px-2 py-0.5 rounded-full ${
                                totalCount > 0 ? 'bg-[#8299A8] text-white' : 'bg-[#E8E6E1] text-[#B3B0A6]'
                            }`}>
                                合計 {totalCount} 題{totalCount >= MAX_TOTAL ? '（已達上限）' : ''}
                            </span>
                        </div>

                        <div className="border border-[#E8E6E1] rounded-lg overflow-hidden">
                            <div className="grid grid-cols-[1fr_auto_auto] gap-2 px-4 py-2 bg-[#F4F4F1] text-xs text-[#8299A8] font-sans uppercase tracking-wider">
                                <span>題型</span>
                                <span className="text-center w-24">題數</span>
                                <span className="text-right w-20">配分/題</span>
                            </div>

                            {QUESTION_TYPES.map((qt, idx) => {
                                const cfg = typeCfg.find(t => t.type === qt.type);
                                const active = cfg && cfg.count > 0;
                                return (
                                    <div key={qt.type}
                                        className={`grid grid-cols-[1fr_auto_auto] gap-2 items-center px-4 py-3 font-sans text-sm transition-colors ${
                                            idx % 2 === 0 ? 'bg-white' : 'bg-[#FAFAF9]'
                                        } ${active ? 'border-l-2 border-[#8299A8]' : 'border-l-2 border-transparent'}`}
                                    >
                                        <div>
                                            <span className={`font-medium ${active ? 'text-[#5D5963]' : 'text-[#B3B0A6]'}`}>
                                                {qt.label}
                                            </span>
                                            <span className="text-xs text-[#B3B0A6] ml-2 hidden sm:inline">{qt.desc}</span>
                                        </div>
                                        <div className="flex items-center gap-1 w-24 justify-center">
                                            <button type="button"
                                                onClick={() => changeCount(qt.type, -1)}
                                                disabled={!cfg || cfg.count === 0}
                                                className="w-7 h-7 rounded border border-[#B3B0A6] flex items-center justify-center text-[#8299A8] hover:border-[#5D5963] hover:text-[#5D5963] disabled:opacity-30 disabled:cursor-not-allowed transition-colors">
                                                <Minus className="w-3 h-3" />
                                            </button>
                                            <span className={`w-6 text-center text-sm font-medium ${active ? 'text-[#5D5963]' : 'text-[#B3B0A6]'}`}>
                                                {cfg?.count ?? 0}
                                            </span>
                                            <button type="button"
                                                onClick={() => changeCount(qt.type, +1)}
                                                disabled={totalCount >= MAX_TOTAL}
                                                className="w-7 h-7 rounded border border-[#B3B0A6] flex items-center justify-center text-[#8299A8] hover:border-[#5D5963] hover:text-[#5D5963] disabled:opacity-30 disabled:cursor-not-allowed transition-colors">
                                                <Plus className="w-3 h-3" />
                                            </button>
                                        </div>
                                        <div className="flex items-center gap-1 w-20 justify-end">
                                            <input
                                                type="number" min="1" max="100"
                                                disabled={!active}
                                                className="w-12 border border-[#B3B0A6] rounded px-1.5 py-1 text-xs text-center focus:outline-none focus:border-[#8299A8] bg-white disabled:bg-[#F4F4F1] disabled:text-[#B3B0A6]"
                                                value={cfg?.points ?? qt.defaultPoints}
                                                onChange={e => updateType(qt.type, 'points', Number(e.target.value))}
                                            />
                                            <span className="text-xs text-[#B3B0A6]">分</span>
                                        </div>
                                    </div>
                                );
                            })}

                            {/* 小計 */}
                            {totalCount > 0 && (
                                <div className="px-4 py-2 bg-[#F4F4F1] border-t border-[#E8E6E1] flex justify-between items-center">
                                    <span className="text-xs text-[#8299A8] font-sans">預估總分</span>
                                    <span className="text-sm font-bold text-[#5D5963] font-sans">
                                        {typeCfg.reduce((s, t) => s + t.count * t.points, 0)} 分
                                    </span>
                                </div>
                            )}
                        </div>
                    </div>

                    {/* 難度 */}
                    <div>
                        <label className="block text-sm text-[#5D5963] font-sans mb-1">
                            難度：{'★'.repeat(formData.difficultyTarget)}{'☆'.repeat(5 - formData.difficultyTarget)}
                        </label>
                        <input type="range" min="1" max="5" step="1"
                            className="w-full accent-[#E5D298]"
                            value={formData.difficultyTarget}
                            onChange={e => setFormData({ ...formData, difficultyTarget: parseInt(e.target.value) })} />
                        <div className="flex justify-between text-xs text-[#B3B0A6] font-sans mt-0.5">
                            <span>基礎</span><span>進階</span>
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

                    {/* 錯誤提示 */}
                    {error && (
                        <div className="bg-red-50 border border-red-200 rounded-lg px-3 py-2">
                            <p className="text-red-600 text-sm font-sans">{error}</p>
                        </div>
                    )}

                    {/* 操作按鈕 */}
                    <div className="flex gap-3">
                        <button type="button" onClick={reset}
                            className="px-5 py-2.5 rounded-lg font-sans text-sm text-[#8299A8] border border-[#B3B0A6] hover:bg-[#F4F4F1] transition-colors">
                            重新上傳
                        </button>
                        <button type="submit" disabled={status === 'generating' || totalCount === 0}
                            className="flex-1 glow-btn-green px-6 py-2.5 rounded-lg font-sans font-medium inline-flex items-center justify-center space-x-2 disabled:opacity-50 disabled:cursor-not-allowed">
                            {status === 'generating' ? (
                                <><Loader className="w-5 h-5 animate-spin" />
                                <span>
                                    {progress.current > 0
                                        ? `出題中（第 ${progress.current}／${progress.total} 題）…`
                                        : 'AI 準備中…'}
                                </span></>
                            ) : (
                                <><Play className="w-5 h-5" />
                                <span>開始 AI 智能命題（共 {totalCount} 題）</span></>
                            )}
                        </button>
                    </div>
                    <p className="text-xs text-[#B3B0A6] font-sans text-center">
                        提示：<kbd className="bg-[#F4F4F1] px-1.5 py-0.5 rounded text-[10px] border border-[#E8E6E1]">Ctrl</kbd>
                        +<kbd className="bg-[#F4F4F1] px-1.5 py-0.5 rounded text-[10px] border border-[#E8E6E1]">Enter</kbd> 快速開始出題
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
                    上傳教材，AI 萃取關鍵知識後自動命題。
                </p>
            </div>

            {/* ── 教材庫快選 ───────────────────────────────────────────── */}
            {materials.length > 0 && (
                <div className="mb-4 bg-white rounded-xl border border-[#E8E6E1] p-4">
                    <label className="block text-xs font-semibold text-[#8299A8] font-sans mb-2 flex items-center gap-1.5">
                        <BookOpen className="w-3.5 h-3.5" />
                        從教材庫選取（選後直接出題）
                    </label>
                    <div className="flex gap-2">
                        <select
                            className="flex-1 border border-[#B3B0A6] rounded-lg px-3 py-2 text-sm font-sans focus:outline-none focus:border-[#8299A8] bg-white text-[#5D5963]"
                            value={selectedMaterial?.id || ''}
                            onChange={e => {
                                const mat = materials.find(m => m.id === e.target.value) || null;
                                applyMaterial(mat);
                            }}
                        >
                            <option value="">— 選擇教材 —</option>
                            {materials.map(m => (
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
                — 或上傳新教材 —
            </p>

            {/* ── #6/#7 輸入模式切換 Tab ────────────────────────────────── */}
            <div className="flex bg-[#F4F4F1] rounded-xl p-1 mb-4 gap-1">
                {[
                    { id: 'file',  icon: FileText, label: '文件上傳',  desc: 'PDF / DOCX / TXT' },
                    { id: 'image', icon: Camera,   label: '圖片 / 截圖', desc: 'JPG / PNG / WEBP' },
                    { id: 'text',  icon: AlignLeft, label: '直接輸入', desc: '貼上教材文字' },
                ].map(m => (
                    <button key={m.id} onClick={() => { setInputMode(m.id); setError(''); }}
                        className={`flex-1 flex flex-col items-center py-2.5 px-2 rounded-lg text-xs font-sans transition-colors ${
                            inputMode === m.id
                                ? 'bg-white shadow-sm text-[#5D5963] font-medium'
                                : 'text-[#B3B0A6] hover:text-[#8299A8]'
                        }`}>
                        <m.icon className="w-4 h-4 mb-0.5" />
                        <span>{m.label}</span>
                        <span className={`text-[10px] hidden sm:block ${inputMode === m.id ? 'text-[#B3B0A6]' : 'text-[#D4D1CD]'}`}>
                            {m.desc}
                        </span>
                    </button>
                ))}
            </div>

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
                <button onClick={() => { setScanResult(''); setStatus('configuring'); }}
                    className="text-sm text-[#B3B0A6] font-sans hover:text-[#8299A8] underline">
                    沒有教材？直接設定出題參數
                </button>
            </div>
        </div>
    );
}
