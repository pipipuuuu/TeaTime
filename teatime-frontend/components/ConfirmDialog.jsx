// ======================================================================
// 檔案：teatime-frontend/components/ConfirmDialog.jsx
// 這是什麼：網站風格的確認框和提示框，取代瀏覽器內建的 confirm()／alert()。
// 用法：if (await confirmDialog('確定要刪除嗎？')) { … }；await alertDialog('刪除失敗，請稍後再試。')
// ======================================================================
import { useEffect } from 'react';
import { createRoot } from 'react-dom/client';
import { AlertTriangle, Info } from 'lucide-react';

function Dialog({ message, detail, okText, cancelText, danger, onDone }) {
    useEffect(() => {
        const onKey = (e) => {
            if (e.key === 'Escape') onDone(false);
            if (e.key === 'Enter') onDone(true);
        };
        document.addEventListener('keydown', onKey);
        return () => document.removeEventListener('keydown', onKey);
    }, [onDone]);
    const Icon = danger ? AlertTriangle : Info;
    return (
        <div className="fixed inset-0 bg-black/40 backdrop-blur-sm flex items-center justify-center z-[100] p-4"
            onMouseDown={(e) => { if (e.target === e.currentTarget) onDone(false); }}>
            <div className="bg-white rounded-2xl shadow-2xl w-full max-w-sm p-6" role="dialog" aria-modal="true">
                <div className="flex items-start gap-3">
                    <div className={`flex-shrink-0 w-9 h-9 rounded-full flex items-center justify-center ${danger ? 'bg-[#BA8781]/15 text-[#BA8781]' : 'bg-[#8299A8]/15 text-[#8299A8]'}`}>
                        <Icon className="w-5 h-5" />
                    </div>
                    <div className="pt-1.5">
                        <p className="font-sans text-[#5D5963] leading-relaxed">{message}</p>
                        {detail && <p className="mt-1 text-sm font-sans text-[#8299A8]">{detail}</p>}
                    </div>
                </div>
                <div className="mt-6 flex justify-end gap-2">
                    {cancelText && (
                        <button type="button" onClick={() => onDone(false)}
                            className="px-4 py-2 rounded-lg font-sans text-sm text-[#8299A8] border border-[#B3B0A6] hover:bg-[#F4F4F1] transition-colors">
                            {cancelText}
                        </button>
                    )}
                    <button type="button" autoFocus onClick={() => onDone(true)}
                        className={`px-4 py-2 rounded-lg font-sans text-sm text-white transition-colors ${danger ? 'bg-[#BA8781] hover:bg-[#A9766F]' : 'bg-[#8299A8] hover:bg-[#71889A]'}`}>
                        {okText}
                    </button>
                </div>
            </div>
        </div>
    );
}

function open(props) {
    return new Promise((resolve) => {
        const host = document.createElement('div');
        document.body.appendChild(host);
        const root = createRoot(host);
        const onDone = (ok) => {
            root.unmount();
            host.remove();
            resolve(ok);
        };
        root.render(<Dialog {...props} onDone={onDone} />);
    });
}

/** 確認框：按「確定」回傳 true，按「取消」、Esc、點外面回傳 false */
export function confirmDialog(message, { detail = '', okText = '刪除', cancelText = '取消', danger = true } = {}) {
    return open({ message, detail, okText, cancelText, danger });
}

/** 提示框：只有一個「好」 */
export function alertDialog(message, { detail = '' } = {}) {
    return open({ message, detail, okText: '好', cancelText: '', danger: false });
}
