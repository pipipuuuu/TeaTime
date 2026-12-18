// ======================================================================
// 檔案：teatime-frontend/src/views/teacher/ParentNotifyView.jsx
// 這是什麼：「家長通知」頁。左邊家長列表，右邊和某位家長的訊息紀錄；可以請 AI 草擬報告，老師改過、按核准才送出。
//          下課時先存起來的家長報告草稿（標日期）也在這裡：按「使用」放進打字框，改好再送出。
// 用到的 MCP 工具：notify/list_parents、list_messages、draft_parent_report、send_line_message、send_class_report（要核准）
// 對應課程（PPT）：【第 6 週 P9 使用者同意】【第 9 週 P33 資料最小化】
// ======================================================================
import { useEffect, useMemo, useRef, useState } from 'react';
import { Send, Bell, Search, ArrowLeft, ChevronRight, Link2Off, Sparkles, MessageCircle, FileText, Trash2, Save, X } from 'lucide-react';
import { callTool } from '../../mcp/client.js';
import { useTool } from '../../mcp/useTool.js';
import { PageHeader, ToolBadge, Loading, ErrorBox, Btn, ApprovalDialog } from './ui.jsx';
import { useParentDrafts, saveParentDraft, deleteParentDraft, draftDate } from '../../notify/parentDrafts.js';
import { DEMO_PARENT_REPORTS, demoWait } from '../../demoPresets.js';

// 家長通知：AI 草擬、老師核准後才透過 LINE 送出（human-in-the-loop）。
// 繳費只做「提醒」，不經手任何金流。
const fmtAt = (iso) => new Date(iso).toLocaleString('zh-TW', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false });

// 從學生資料按「家長報告」進來時，返回會回到那位學生的頁面（onBack）
export default function ParentNotifyView({ initialStudentId, onBack }) {
    const [selected, setSelected] = useState(initialStudentId || null);

    if (selected) {
        const backToStudent = onBack && selected === initialStudentId;
        return (
            <div className="max-w-3xl mx-auto">
                <button onClick={() => (backToStudent ? onBack() : setSelected(null))} className="flex items-center gap-1 text-sm font-sans text-[#8299A8] hover:text-[#5D5963] mb-4">
                    <ArrowLeft className="w-4 h-4" />{backToStudent ? '回到學生資料' : '回到家長列表'}
                </button>
                <Conversation key={selected} studentId={selected} autoDraft={selected === initialStudentId} />
            </div>
        );
    }
    return <ParentList onOpen={setSelected} />;
}

// 上方搜尋，下方每位家長一張卡片
// 左邊：家長列表（LINE 綁定狀態、最後一則訊息、未繳學費）
function ParentList({ onOpen }) {
    const { data, error, loading } = useTool('notify', 'list_parents', {});
    const [q, setQ] = useState('');
    const keyword = q.trim();
    const parents = useMemo(() => (data?.parents || []).filter(p =>
        !keyword || [p.parentName, p.studentName, p.grade].some(v => v.includes(keyword))), [data, keyword]);

    return (
        <div className="max-w-6xl mx-auto">
            <PageHeader title="家長通知" desc="成效報告和繳費提醒，送出前都要你按核准。LINE 之後再接，現在是示範模式。" />
            <div className="relative mb-4">
                <Search className="w-4 h-4 absolute left-3 top-3 text-[#B3B0A6]" />
                <input value={q} onChange={e => setQ(e.target.value)} placeholder="搜尋家長或學生姓名"
                       className="w-full bg-white border border-[#E8E6E1] rounded-xl pl-9 pr-3 py-2.5 text-sm font-sans focus:outline-none focus:border-[#8299A8]" />
            </div>
            <ErrorBox error={error} />
            {loading && !data ? <Loading /> : (
                <>
                    {parents.length === 0 && <div className="text-sm font-sans text-[#B3B0A6] py-8 text-center">找不到符合「{keyword}」的家長</div>}
                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                        {parents.map(p => (
                            <button key={p.studentId} onClick={() => onOpen(p.studentId)}
                                    className="morandi-card p-4 text-left hover:shadow-md hover:-translate-y-0.5 transition-all">
                                <div className="flex items-start gap-3">
                                    <span className="w-11 h-11 rounded-full bg-[#A89BB0] text-white flex items-center justify-center flex-shrink-0">
                                        <MessageCircle className="w-5 h-5" />
                                    </span>
                                    <span className="flex-1 min-w-0">
                                        <span className="block font-bold text-[#5D5963]">{p.parentName}</span>
                                        <span className="block text-xs font-sans text-[#8299A8] truncate">{p.studentName}（{p.grade}）的家長</span>
                                        <span className="flex flex-wrap gap-1 mt-1.5">
                                            {p.lineLinked
                                                ? <span className="text-[12.5px] font-sans bg-[#06C755]/10 text-[#06A045] rounded-full px-2 py-0.5">已綁定 LINE</span>
                                                : <span className="text-[12.5px] font-sans bg-[#BA8781]/10 text-[#BA8781] rounded-full px-2 py-0.5">未綁定 LINE</span>}
                                            {p.unpaid && <span className="text-[12.5px] font-sans bg-[#E5D298]/40 text-[#9A8540] rounded-full px-2 py-0.5">學費未繳</span>}
                                        </span>
                                    </span>
                                    <ChevronRight className="w-4 h-4 text-[#B3B0A6] flex-shrink-0 mt-1" />
                                </div>
                                <div className="mt-3 pt-3 border-t border-[#F4F4F1] text-xs font-sans">
                                    {p.lastMessage ? (
                                        <>
                                            <div className="text-[#B3B0A6] mb-0.5">{fmtAt(p.lastMessage.at)}{p.lastMessage.kind === 'payment' && '・繳費提醒'}{p.lastMessage.kind === 'class_report' && '・課堂回報'}</div>
                                            <div className="text-[#5D5963] line-clamp-2">{p.lastMessage.text}</div>
                                        </>
                                    ) : <div className="text-[#B3B0A6]">還沒有傳過訊息</div>}
                                </div>
                            </button>
                        ))}
                    </div>
                </>
            )}
            <div className="mt-3"><ToolBadge server="notify" tool="list_parents" /></div>
        </div>
    );
}

// 一位家長的訊息紀錄 + 傳新訊息
// 右邊：訊息紀錄＋草擬／送出
function Conversation({ studentId, autoDraft }) {
    const parents = useTool('notify', 'list_parents', {});
    const history = useTool('notify', 'list_messages', { student_id: studentId });
    const [text, setText] = useState('');
    const [drafting, setDrafting] = useState(false);
    const [error, setError] = useState(null);
    const [approval, setApproval] = useState(null);
    const bottom = useRef(null);
    const box = useRef(null);
    const drafts = useParentDrafts(studentId);
    const [using, setUsing] = useState(null); // 正在用的草稿：送出成功後刪掉它
    const pickDraft = (d) => { setText(d.text); setUsing(d); setTimeout(() => box.current?.focus(), 0); };
    const saveAsDraft = () => {
        // 正在改某一份草稿：存回那一份（日期更新成今天）；不然存一份新的
        const d = saveParentDraft({ id: using?.id, studentId, text, kind: using?.kind || 'text', sessionId: using?.sessionId || null });
        setUsing(null); setText('');
        return d;
    };

    const p = parents.data?.parents.find(x => x.studentId === studentId);
    const messages = history.data?.messages || [];

    useEffect(() => { bottom.current?.scrollIntoView({ block: 'nearest' }); }, [messages.length]);
    // 打開就把家長傳來的新訊息標成已讀（學生頁「家長報告」前面的未讀數、AI 助理首頁的提醒會跟著消失）
    const unread = messages.filter(m => m.fromParent && !m.read).length;
    useEffect(() => {
        if (!unread) return;
        callTool('notify', 'mark_parent_messages_read', { student_id: studentId })
            .then(() => window.dispatchEvent(new Event('teatime:parent-read'))).catch(() => {});
    }, [unread, studentId]);

    const draft = async (period) => {
        setDrafting(true); setError(null);
        try {
            // 期末 demo：林小明用寫好的報告（src/demoPresets.js），轉一下就出來，不叫 AI
            const demo = DEMO_PARENT_REPORTS[studentId]?.[period];
            if (demo) { await demoWait(); setText(demo); return; }
            // AI（先用 Gemini）讀成績、上課表現、錯題寫成給家長的訊息；AI 不能用時後端退回範本，note 寫原因
            const r = await callTool('notify', 'draft_parent_report', { student_id: studentId, period });
            setText(r.text);
            if (r.note) setError({ message: r.note });
        }
        catch (e) { setError(e); }
        finally { setDrafting(false); }
    };
    // 從「管理學生」按「家長報告」進來時，先幫老師草擬本週報告
    useEffect(() => { if (autoDraft) draft('week'); }, []); // eslint-disable-line react-hooks/exhaustive-deps

    const run = async () => {
        const req = approval;
        setApproval(null); setError(null);
        try {
            await callTool(req.server, req.tool, req.args, { approved: true });
            if (req.tool === 'send_line_message' || req.tool === 'send_class_report') {
                setText('');
                if (req.draftId) deleteParentDraft(req.draftId); // 草稿傳出去了就不用留
                setUsing(null);
            }
            history.reload(); parents.reload();
        } catch (e) { setError(e); }
    };

    if (parents.loading && !p) return <div className="morandi-card p-6"><Loading /></div>;
    if (!p) return <div className="morandi-card p-6"><ErrorBox error={parents.error || { message: '找不到這位家長' }} /></div>;

    return (
        <div className="morandi-card flex flex-col overflow-hidden">
            <div className="flex flex-wrap items-center justify-between gap-2 px-5 py-4 border-b border-[#E8E6E1]">
                <div>
                    <div className="font-bold text-[#5D5963]">{p.parentName}</div>
                    <div className="text-xs font-sans text-[#8299A8]">{p.studentName}（{p.grade}）的家長</div>
                </div>
                {p.lineLinked
                    ? <span className="text-xs font-sans bg-[#06C755]/10 text-[#06A045] rounded-full px-2.5 py-1">已綁定 LINE</span>
                    : <span className="flex items-center gap-1 text-xs font-sans text-[#BA8781]"><Link2Off className="w-3.5 h-3.5" />家長還沒綁定 LINE，無法傳訊息</span>}
            </div>

            <div className="bg-[#F4F4F1] px-4 py-4 space-y-3 min-h-60 max-h-[55vh] overflow-auto">
                {history.loading && !history.data ? <Loading /> : messages.length === 0 ? (
                    <div className="text-center text-sm font-sans text-[#B3B0A6] py-10">還沒有傳過訊息</div>
                ) : messages.map((m, i) => (
                    // 家長傳來的放左邊（白底），老師傳的放右邊（藍底），跟 LINE 聊天室一樣
                    m.fromParent ? (
                        <div key={i} className="flex justify-start">
                            <div className="max-w-[85%]">
                                <div className="text-[12.5px] font-sans text-[#8299A8] mb-1">{p.parentName || '家長'}</div>
                                <div className="bg-white text-[#5D5963] border border-[#E8E6E1] rounded-2xl rounded-tl-sm px-3.5 py-2 text-sm font-sans whitespace-pre-wrap">
                                    {m.text}
                                </div>
                                <div className="text-[12.5px] font-sans text-[#B3B0A6] mt-1">{fmtAt(m.at)}</div>
                            </div>
                        </div>
                    ) : (
                    <div key={i} className="flex justify-end">
                        <div className="max-w-[85%]">
                            <div className="bg-[#8299A8] text-white rounded-2xl rounded-tr-sm px-3.5 py-2 text-sm font-sans whitespace-pre-wrap">
                                {m.kind === 'payment' && <div className="text-[12.5px] text-white/80 mb-0.5">繳費提醒</div>}
                                {m.kind === 'class_report' && <div className="text-[12.5px] text-white/80 mb-0.5">課堂回報</div>}
                                {m.text}
                            </div>
                            <div className="text-[12.5px] font-sans text-[#B3B0A6] mt-1 text-right">{fmtAt(m.at)}</div>
                        </div>
                    </div>
                    )
                ))}
                <div ref={bottom} />
            </div>

            <div className="p-4 border-t border-[#E8E6E1] space-y-2">
                <ErrorBox error={error} />
                {drafts.length > 0 && (
                    <div className="rounded-lg border border-[#E8E6E1] bg-[#F4F4F1]/60 p-2.5 space-y-1.5">
                        <div className="flex items-center gap-1 text-xs font-sans font-medium text-[#5D5963]"><FileText className="w-3.5 h-3.5 text-[#8299A8]" />草稿（{drafts.length}）</div>
                        {drafts.map(d => (
                            <div key={d.id} className={`flex items-start gap-2 rounded-md px-2 py-1.5 text-xs font-sans ${using?.id === d.id ? 'bg-[#8299A8]/15' : 'bg-white'}`}>
                                <span className="flex-shrink-0 font-medium text-[#8299A8] w-14">{draftDate(d.createdAt)}</span>
                                <span className="flex-1 min-w-0 text-[#5D5963] line-clamp-2 whitespace-pre-wrap">
                                    {d.kind === 'class_report' && <span className="mr-1 rounded bg-[#9CB39E]/20 px-1 text-[12.5px] text-[#5E7A61]">課堂回報</span>}
                                    {d.text}
                                </span>
                                {using?.id === d.id
                                    ? <span className="flex-shrink-0 text-[#8299A8]">使用中</span>
                                    : <button onClick={() => pickDraft(d)} disabled={drafting} className="flex-shrink-0 rounded border border-[#8299A8] px-2 py-0.5 text-[#8299A8] hover:bg-[#8299A8] hover:text-white">使用</button>}
                                <button onClick={() => { deleteParentDraft(d.id); if (using?.id === d.id) setUsing(null); }} aria-label={`刪除 ${draftDate(d.createdAt)} 的草稿`}
                                        className="flex-shrink-0 p-0.5 text-[#B3B0A6] hover:text-[#BA8781]"><Trash2 className="w-3.5 h-3.5" /></button>
                            </div>
                        ))}
                    </div>
                )}
                <div className="flex flex-wrap gap-2">
                    <Btn variant="ghost" className="!py-1.5 text-xs" disabled={drafting} onClick={() => draft('week')}><Sparkles className="w-3.5 h-3.5" />AI 草擬本週報告</Btn>
                    <Btn variant="ghost" className="!py-1.5 text-xs" disabled={drafting} onClick={() => draft('month')}><Sparkles className="w-3.5 h-3.5" />AI 草擬本月報告</Btn>
                    {p.unpaid && (
                        <Btn variant="ghost" className="!py-1.5 text-xs" disabled={!p.lineLinked} onClick={() => setApproval({
                            server: 'notify', tool: 'send_payment_reminder', args: { payment_id: p.unpaid.id },
                            summary: `用 LINE 提醒 ${p.parentName} 繳 ${p.studentName} 的學費（只提醒，不收款）。`,
                            preview: `${p.unpaid.amount.toLocaleString()} 元，期限 ${new Date(p.unpaid.due).toLocaleDateString('zh-TW')}`,
                        })}><Bell className="w-3.5 h-3.5" />傳繳費提醒</Btn>
                    )}
                </div>
                {using && (
                    <div className="flex items-center gap-1.5 text-xs font-sans text-[#8299A8]">
                        正在使用 {draftDate(using.createdAt)} 的草稿，可以直接修改，確認好再按送出。
                        <button onClick={() => { setUsing(null); setText(''); }} className="inline-flex items-center gap-0.5 hover:underline"><X className="w-3 h-3" />不用了</button>
                    </div>
                )}
                <textarea ref={box} value={text} onChange={e => setText(e.target.value)} rows={using || text.length > 120 ? 8 : 4} disabled={drafting}
                          placeholder={drafting ? 'AI 草擬中…' : `輸入要傳給${p.parentName}的訊息，或按上面的按鈕讓 AI 先草擬`}
                          className="w-full border border-[#B3B0A6] rounded-lg p-3 text-sm font-sans focus:outline-none focus:border-[#8299A8]" />
                <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-[12.5px] font-sans text-[#B3B0A6]">只包含這位學生自己的成績，不會出現其他學生或全班排名（資料最小化，第 9 週）。</span>
                    <div className="flex flex-wrap gap-2">
                        <Btn variant="ghost" disabled={!text.trim() || drafting} onClick={saveAsDraft}><Save className="w-4 h-4" />{using ? '存回草稿' : '存成草稿'}</Btn>
                        <Btn disabled={!p.lineLinked || !text.trim()} onClick={() => setApproval(using?.kind === 'class_report' && using.sessionId ? {
                            server: 'notify', tool: 'send_class_report', args: { student_id: studentId, text, session_id: using.sessionId }, draftId: using.id,
                            summary: `用 LINE 把 ${draftDate(using.createdAt)} 的課堂回報傳給 ${p.parentName}。送出後無法收回。`, preview: text,
                        } : {
                            server: 'notify', tool: 'send_line_message', args: { student_id: studentId, text }, draftId: using?.id,
                            summary: `用 LINE 把這則訊息傳給 ${p.parentName}。送出後無法收回。`, preview: text,
                        })}><Send className="w-4 h-4" />送出</Btn>
                    </div>
                </div>
                <div className="flex flex-wrap gap-1.5 pt-1">
                    <ToolBadge server="notify" tool="list_messages" />
                    <ToolBadge server="notify" tool="draft_parent_report" />
                    <ToolBadge server="notify" tool="send_line_message" />
                </div>
            </div>
            <ApprovalDialog request={approval} onApprove={run} onCancel={() => setApproval(null)} />
        </div>
    );
}
