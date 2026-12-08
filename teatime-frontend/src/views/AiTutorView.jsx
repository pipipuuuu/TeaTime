// ======================================================================
// 檔案：teatime-frontend/src/views/AiTutorView.jsx
// 這是什麼：在老師端裡面嵌入星星助教（iframe，老師模式），並把教材庫的教材傳給它。
// ======================================================================
import { useState, useEffect, useRef, useCallback } from 'react';
import { BookOpen, X } from 'lucide-react';
import { MaterialService } from '../../services/api.js';

// open：'new' 直接打開新發布、'history' 直接看發布紀錄（從學生資料的「課後作業」彈窗打開時用）
export default function AiTutorView({ open = '' }) {
    const [materials, setMaterials]         = useState([]);
    const [selectedId, setSelectedId]       = useState('');
    const [selectedMat, setSelectedMat]     = useState(null);
    const [injected, setInjected]           = useState(false);
    const [loadError, setLoadError]         = useState('');   // 教材清單或教材內容載入失敗
    const iframeRef                         = useRef(null);

    useEffect(() => {
        MaterialService.listMaterials().then(setMaterials)
            .catch(e => { console.warn('[TeaTime] 教材清單載入失敗', e); setLoadError('教材清單載入失敗，請重新整理頁面再試。'); });
    }, []);

    const inject = useCallback(async (id) => {
        if (!id) {
            setSelectedMat(null);
            setInjected(false);
            try { localStorage.removeItem('teatime_ai_material'); } catch (_) {}
            return;
        }
        try {
            const full = await MaterialService.getMaterialContent(id);
            if (!full.content?.trim() && full.textError) { setLoadError(full.textError); return; } // 例如超過 20 MB
            setSelectedMat(full);
            localStorage.setItem('teatime_ai_material', JSON.stringify({
                content: full.content,
                subject: full.subject || '',
                filename: full.filename,
            }));
            setInjected(true);
            setLoadError('');
            // 重新載入 iframe 讓它讀到 localStorage
            if (iframeRef.current) {
                iframeRef.current.src = iframeRef.current.src;
            }
        } catch (e) {
            console.warn('[TeaTime] 教材載入失敗', e);
            setLoadError('教材載入失敗，請再選一次，或重新整理頁面。');
        }
    }, []);

    const handleChange = (e) => {
        const id = e.target.value;
        setSelectedId(id);
        inject(id);
    };

    const clear = () => {
        setSelectedId('');
        inject('');
        setInjected(false);
    };

    return (
        <div className="flex flex-col h-full">
            {/* 教材選擇器列 */}
            {loadError && (
                <div className="flex-shrink-0 bg-red-50 border-b border-red-200 px-4 py-2 text-sm font-sans text-red-600">{loadError}</div>
            )}
            {materials.length > 0 && (
                <div className="flex-shrink-0 bg-white border-b border-[#E8E6E1] px-4 py-2.5 flex items-center gap-2">
                    <BookOpen className="w-4 h-4 text-[#8299A8] flex-shrink-0" />
                    <span className="text-xs text-[#8299A8] font-sans font-medium whitespace-nowrap">教材：</span>
                    <select
                        value={selectedId}
                        onChange={handleChange}
                        className="flex-1 min-w-0 text-xs font-sans border border-[#E8E6E1] rounded-lg px-2.5 py-1.5 focus:outline-none focus:border-[#8299A8] bg-white text-[#5D5963]"
                    >
                        <option value="">— 不指定教材 —</option>
                        {materials.map(m => (
                            <option key={m.id} value={m.id}>
                                {m.filename}{m.subject ? ` [${m.subject}]` : ''}{m.grade ? ` ${m.grade}` : ''}
                            </option>
                        ))}
                    </select>
                    {injected && selectedMat && (
                        <>
                            <span className="text-xs text-[#9CB39E] font-sans whitespace-nowrap hidden sm:inline">
                                ✓ 已載入
                            </span>
                            <button
                                onClick={clear}
                                className="p-1 rounded text-[#B3B0A6] hover:text-red-400 transition-colors flex-shrink-0"
                                title="清除教材"
                            >
                                <X className="w-3.5 h-3.5" />
                            </button>
                        </>
                    )}
                </div>
            )}

            <iframe
                ref={iframeRef}
                src={`/ai-tutor/index.html?mode=teacher${open ? `&open=${open}` : ''}`}
                className="flex-1 border-0 w-full"
                title="課後作業"
                allow="microphone"
            />
        </div>
    );
}
