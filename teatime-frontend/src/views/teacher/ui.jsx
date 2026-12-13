// ======================================================================
// 檔案：teatime-frontend/src/views/teacher/ui.jsx
// 這是什麼：老師端各頁共用的小元件：頁面標題、載入中、錯誤框、按鈕、核准對話框、分數條、上課按鈕。
// ======================================================================
import React from 'react';
import { ShieldCheck, X, Loader, AlertTriangle, Plug, Video } from 'lucide-react';
import { friendlyError } from '../../errors.js';

export function PageHeader({ title, desc, children }) {
    return (
        <div className="flex flex-wrap items-end justify-between gap-3 mb-5">
            <div>
                <h2 className="text-2xl font-bold text-[#5D5963] tracking-wide">{title}</h2>
                {desc && <p className="text-sm text-[#8299A8] font-sans mt-1">{desc}</p>}
            </div>
            <div className="flex flex-wrap gap-2">{children}</div>
        </div>
    );
}

// 標示這一塊畫面的資料是從哪個 MCP 工具來的（方便期末 Demo 時說明）
// 顯示「這塊資料來自哪個 MCP server 的哪個工具」，讓老師（和評審）看得到資料來源（第 12 週 P52 透明度）
// 「這塊資料是哪個 MCP 工具給的」標籤：老師用不到，預設不顯示。
// 報告要展示 MCP 時，網址後面加 ?tools=1 打開（會記住）；加 ?tools=0 關掉。
const SHOW_TOOLS = (() => {
    try {
        const q = new URLSearchParams(window.location.search).get('tools');
        if (q === '1' || q === '0') localStorage.setItem('teatime_show_tools', q);
        return localStorage.getItem('teatime_show_tools') === '1';
    } catch { return false; }
})();

export function ToolBadge({ server, tool }) {
    if (!SHOW_TOOLS) return null;
    return (
        <span className="inline-flex items-center gap-1 text-[12.5px] font-mono text-[#8299A8] bg-[#F4F4F1] border border-[#E8E6E1] rounded-full px-2 py-0.5">
            <Plug className="w-3 h-3" />{server}/{tool}
        </span>
    );
}

export function Loading({ text = '讀取中…' }) {
    return <div className="flex items-center gap-2 text-sm text-[#B3B0A6] font-sans py-6"><Loader className="w-4 h-4 animate-spin" />{text}</div>;
}

// 顯示 MCP 錯誤：錯誤碼＋訊息＋server 給的 hint（第 6 週 P7）
export function ErrorBox({ error }) {
    if (!error) return null;
    return (
        <div className="flex items-start gap-2 text-sm font-sans text-[#BA8781] bg-[#BA8781]/10 border border-[#BA8781]/30 rounded-lg px-3 py-2">
            <AlertTriangle className="w-4 h-4 mt-0.5 flex-shrink-0" />
            <div>
                <div>{friendlyError(error)}</div>
                {error.data?.hint && <div className="text-xs text-[#5D5963]/70 mt-0.5">建議：{error.data.hint}</div>}
            </div>
        </div>
    );
}

export function Btn({ children, variant = 'primary', className = '', ...props }) {
    const styles = {
        primary: 'bg-[#8299A8] text-white hover:shadow-[0_0_12px_rgba(130,153,168,0.5)]',
        green: 'bg-[#9CB39E] text-white hover:shadow-[0_0_12px_rgba(156,179,158,0.5)]',
        pink: 'bg-[#BA8781] text-white hover:shadow-[0_0_12px_rgba(186,135,129,0.5)]',
        ghost: 'bg-white text-[#5D5963] border border-[#B3B0A6] hover:bg-[#F4F4F1]',
    };
    return (
        <button
            className={`inline-flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-lg text-sm font-sans font-medium transition-all disabled:opacity-50 disabled:cursor-not-allowed ${styles[variant]} ${className}`}
            {...props}
        >
            {children}
        </button>
    );
}

// Elicitation：AI 或畫面要呼叫 requiresApproval 的工具時，先跳出來問老師（第 5 週 P22–P23）
export function ApprovalDialog({ request, onApprove, onCancel }) {
    if (!request) return null;
    return (
        <div className="fixed inset-0 z-50 bg-black/30 flex items-center justify-center p-4" onClick={onCancel}>
            <div className="morandi-card w-full max-w-md p-5 shadow-xl" onClick={e => e.stopPropagation()}>
                <div className="flex items-start justify-between mb-3">
                    <div className="flex items-center gap-2 text-[#5D5963] font-bold">
                        <ShieldCheck className="w-5 h-5 text-[#9CB39E]" />需要你的核准
                    </div>
                    <button onClick={onCancel} className="text-[#B3B0A6] hover:text-[#5D5963]"><X className="w-4 h-4" /></button>
                </div>
                <p className="text-sm font-sans text-[#5D5963] mb-3">{request.summary || `執行 ${request.server}/${request.tool}`}</p>
                {request.preview && (
                    <pre className="whitespace-pre-wrap text-sm font-sans bg-[#F4F4F1] rounded-lg p-3 mb-3 text-[#5D5963] max-h-60 overflow-auto">{request.preview}</pre>
                )}
                <div className="text-xs font-mono text-[#8299A8] bg-[#F4F4F1] rounded p-2 mb-4 break-all">
                    tools/call {request.server}/{request.tool} {JSON.stringify(request.args)}
                </div>
                <div className="flex justify-end gap-2">
                    <Btn variant="ghost" onClick={onCancel}>取消</Btn>
                    <Btn variant="green" onClick={onApprove}>核准並執行</Btn>
                </div>
            </div>
        </div>
    );
}

export function ScoreBar({ score }) {
    const color = score >= 85 ? '#9CB39E' : score >= 70 ? '#E5D298' : '#BA8781';
    return (
        <div className="w-full h-2 bg-[#F4F4F1] rounded-full overflow-hidden">
            <div className="h-full rounded-full" style={{ width: `${score}%`, backgroundColor: color }} />
        </div>
    );
}

export const fmtDate = (iso) => new Date(iso).toLocaleDateString('zh-TW', { month: 'numeric', day: 'numeric', weekday: 'short' });
export const fmtTime = (iso) => new Date(iso).toLocaleTimeString('zh-TW', { hour: '2-digit', minute: '2-digit', hour12: false });

// 上課按鈕：開課前 10 分鐘才能進教室，課程結束後就不能按
export const JOIN_EARLY_MIN = 10;
export function joinState(c, now = Date.now()) {
    const start = new Date(c.start).getTime(), end = new Date(c.end).getTime();
    if (now >= end) return 'ended';
    if (now < start - JOIN_EARLY_MIN * 60000) return 'early';
    return 'open';
}

/** 每隔一段時間重畫一次，讓「上課」按鈕在時間到的時候自己變成可以按 */
export function useNow(ms = 30000) {
    const [now, setNow] = React.useState(Date.now());
    React.useEffect(() => { const t = setInterval(() => setNow(Date.now()), ms); return () => clearInterval(t); }, [ms]);
    return now;
}

export function JoinButton({ cls, onJoin, now, className = '' }) {
    const state = joinState(cls, now);
    if (state === 'open') {
        return <Btn variant="green" className={className} onClick={onJoin}><Video className="w-3.5 h-3.5" />上課</Btn>;
    }
    return (
        <span className={`inline-flex items-center gap-1 rounded-lg border border-[#E8E6E1] bg-[#F4F4F1] text-[#B3B0A6] text-xs font-sans px-2.5 py-1 cursor-not-allowed ${className}`}
              title={state === 'ended' ? '這堂課已經結束' : `開課前 ${JOIN_EARLY_MIN} 分鐘才能進教室`}>
            <Video className="w-3.5 h-3.5" />{state === 'ended' ? '已結束' : `開課前 ${JOIN_EARLY_MIN} 分鐘可進入`}
        </span>
    );
}
