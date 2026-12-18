// ======================================================================
// 檔案：teatime-frontend/components/SourcePreview.jsx
// 這是什麼：智能出題頁顯示教材原檔（PDF／圖片），用瀏覽器內建的 PDF 檢視器，和教材庫一樣。
//   讀到的文字常常不完整（圖、表格、注音讀不到），老師看原檔才知道 AI 拿到的是什麼教材。
//   src：{ kind:'file', file }（剛上傳的）、{ kind:'unit', id }（課本單元）、{ kind:'material', id, meta }（教材庫）
//   UploadView（上傳／教材庫）和 CurriculumPicker（課本單元的「預覽課本」）共用
// ======================================================================
import { useEffect, useState } from 'react';
import { Loader } from 'lucide-react';
import { MaterialService } from '../services/api.js';
import { friendlyError } from '../src/errors.js';

export default function SourcePreview({ src, height = 'h-[60vh]', loadingText = '讀取原始檔…' }) {
    const [state, setState] = useState({ loading: true });
    useEffect(() => {
        let alive = true, url = null;
        setState({ loading: true });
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

    if (state.loading) return <div className="flex items-center gap-2 text-xs text-[#B3B0A6] py-6 justify-center"><Loader className="w-4 h-4 animate-spin" />{loadingText}</div>;
    if (!state.url) return <p className="text-[12.5px] text-[#B3B0A6] font-sans mb-2">{state.error || '這份教材沒有原始檔可以顯示，下面是讀到的文字。'}</p>;
    return (
        <div className="rounded-lg overflow-hidden border border-[#E8E6E1] bg-[#F4F4F1] mb-3">
            {state.image
                ? <img src={state.url} alt={state.name || '上傳的圖片'} className="w-full max-h-[60vh] object-contain" />
                : <iframe title={`預覽：${state.name || 'PDF'}`} src={state.url} className={`w-full ${height} border-0`} />}
        </div>
    );
}
