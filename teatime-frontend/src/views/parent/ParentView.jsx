// ======================================================================
// 檔案：teatime-frontend/src/views/parent/ParentView.jsx
// 這是什麼：家長端示範頁（之後改成 LINE）。家長只看得到自己孩子的：成效、接下來的課、老師傳來的訊息。
// 用到的 MCP 工具：records/get_student_performance、calendar/get_upcoming_reminders、notify/list_messages
// 對應課程（PPT）：
//   【第 9 週 P20–P22】情境式授權：頁面下面有兩顆「權限測試」按鈕，故意去查別人的孩子，示範 server 會擋下（-32002）
//   【第 11 週 P35】共享資源層：家長和老師讀的是同一個 server、同一份資料
// ======================================================================
import { useState } from 'react';
import { LogOut, ShieldAlert, TrendingUp, TrendingDown, Minus } from 'lucide-react';
import { callTool } from '../../mcp/client.js';
import { useTool } from '../../mcp/useTool.js';
import { ToolBadge, Loading, ErrorBox, ScoreBar, fmtDate, fmtTime } from '../teacher/ui.jsx';

// 家長端預覽（訪客模式）。
// 正式版會改成 LINE 官方帳號：家長在 LINE 收到老師核准過的報告和繳費提醒。
// 這頁用來展示「家長只看得到自己孩子的資料」（第 9 週 RBAC、情境式授權、資料最小化）。
export default function ParentView({ user, onLogout }) {
    const childId = user.studentId;
    const perf = useTool('records', 'get_student_performance', { student_id: childId });
    const upcoming = useTool('calendar', 'get_upcoming_reminders', { student_id: childId, within_hours: 168 });
    const inbox = useTool('notify', 'list_messages', { student_id: childId });
    const [denied, setDenied] = useState([]);
    const messages = inbox.data?.messages || [];
    const next = upcoming.data?.reminders?.[0];

    // 兩種被拒絕：角色不對（瀏覽器就先擋）、資料不是你的（server 檢查後拒絕）
    const tryForbidden = async (server, tool, args) => {
        try { await callTool(server, tool, args); }
        catch (e) { setDenied(d => [...d.filter(x => x.tool !== tool), { tool, error: e }]); }
    };

    const p = perf.data;
    const TrendIcon = p?.trend === 'up' ? TrendingUp : p?.trend === 'down' ? TrendingDown : Minus;

    return (
        <div className="min-h-screen bg-[#EAF0E6] flex justify-center font-sans">
            <div className="w-full max-w-md bg-[#F4F4F1] min-h-screen flex flex-col shadow-lg">
                <div className="h-14 bg-[#06C755] text-white flex items-center justify-between px-4 flex-shrink-0">
                    <div>
                        <div className="font-bold text-sm">TeaTime 家教班</div>
                        <div className="text-[12.5px] opacity-80">LINE 官方帳號（示範畫面）</div>
                    </div>
                    <button onClick={onLogout} className="p-1.5 rounded hover:bg-white/20"><LogOut className="w-4 h-4" /></button>
                </div>

                <div className="flex-1 overflow-auto p-4 space-y-3">
                    <div className="bg-white rounded-2xl p-4 shadow-sm">
                        <div className="flex items-center justify-between mb-2">
                            <div className="font-bold text-[#5D5963]">{p?.studentName || '孩子'}的學習成效</div>
                            <ToolBadge server="records" tool="get_student_performance" />
                        </div>
                        <ErrorBox error={perf.error} />
                        {perf.loading && !p ? <Loading /> : p && (
                            <>
                                <div className="flex items-end gap-2 mb-3">
                                    <span className="text-3xl font-bold text-[#5D5963]">{p.average}</span>
                                    <span className="text-sm text-[#8299A8] mb-1 flex items-center gap-1"><TrendIcon className="w-4 h-4" />平均分數</span>
                                </div>
                                <div className="space-y-2">
                                    {p.history.slice().reverse().map((h, i) => (
                                        <div key={i} className="grid grid-cols-[minmax(0,1fr)_64px_30px] gap-2 items-center text-xs text-[#5D5963]">
                                            <div className="min-w-0">
                                                <div className="leading-snug line-clamp-2">{h.unit || h.subject || '成績'}</div>
                                                <div className="text-[12.5px] text-[#B3B0A6] whitespace-nowrap">{fmtDate(h.date)}{h.subject ? `・${h.subject}` : ''}</div>
                                            </div>
                                            <ScoreBar score={h.score} />
                                            <span className="text-right">{h.score}</span>
                                        </div>
                                    ))}
                                </div>
                            </>
                        )}
                    </div>

                    <div className="bg-white rounded-2xl p-4 shadow-sm">
                        <div className="flex items-center justify-between mb-1">
                            <div className="font-bold text-[#5D5963] text-sm">下一堂課</div>
                            <ToolBadge server="calendar" tool="get_upcoming_reminders" />
                        </div>
                        <ErrorBox error={upcoming.error} />
                        {next ? <div className="text-sm text-[#5D5963]">{fmtDate(next.start)} {fmtTime(next.start)}・{next.teacherName}・{next.subject}「{next.title}」</div>
                            : !upcoming.loading && <div className="text-xs text-[#B3B0A6]">這週沒有排課</div>}
                    </div>

                    <div className="text-center text-[12.5px] text-[#B3B0A6]">老師傳來的訊息</div>
                    <ErrorBox error={inbox.error} />
                    {messages.length === 0 ? (
                        <div className="text-center text-xs text-[#B3B0A6] py-2">還沒有訊息（老師在「家長通知」核准送出後會出現在這裡）</div>
                    ) : messages.map((m, i) => (
                        <div key={i} className="flex">
                            <div className="bg-white rounded-2xl rounded-tl-sm px-3 py-2 text-sm text-[#5D5963] whitespace-pre-wrap max-w-[85%] shadow-sm">
                                {m.kind === 'payment' && <div className="text-[12.5px] text-[#BA8781] mb-0.5">繳費提醒</div>}
                                {m.kind === 'class_report' && <div className="text-[12.5px] text-[#6E8B71] mb-0.5">課堂回報</div>}
                                {m.text}
                                <div className="text-[12px] text-[#B3B0A6] mt-1 text-right">{new Date(m.at).toLocaleTimeString('zh-TW', { hour: '2-digit', minute: '2-digit' })}</div>
                            </div>
                        </div>
                    ))}

                    <div className="bg-white/60 rounded-xl p-3 text-xs text-[#5D5963]">
                        <div className="flex items-center gap-1 font-medium mb-1"><ShieldAlert className="w-3.5 h-3.5" />權限測試</div>
                        家長角色只能看自己孩子的資料。按下面的按鈕試試看：
                        <button onClick={() => tryForbidden('records', 'list_students', {})} className="block mt-2 text-[#8299A8] underline">讀全班名單（records/list_students）</button>
                        <button onClick={() => tryForbidden('records', 'get_student_performance', { student_id: 's03' })} className="block mt-1 text-[#8299A8] underline">看別的孩子的成績（get_student_performance s03）</button>
                        {denied.map(d => <div key={d.tool} className="mt-2"><ErrorBox error={d.error} /></div>)}
                    </div>
                </div>
            </div>
        </div>
    );
}
