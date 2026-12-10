// ======================================================================
// 檔案：teatime-frontend/src/views/teacher/TodayPanel.jsx
// 這是什麼：AI 助理（首頁）打開時，助理主動傳給老師的「今天」訊息：
//          今天的課（教材準備好了沒、可以直接上課或導航）、每位學生上課前要知道的事（課前問題、最近弱點）、
//          待辦（待審的課後複習、快到期的學費）。老師要更多，再在下面的對話框問 AI。
// 用到的 MCP 工具：
//   calendar/list_classes（今天的課）、calendar/set_class_material（補選教材／標成不用教材）
//   library/search_materials（可以選的教材）
//   records/list_student_questions、records/get_student_performance（每位學生要注意的事）
//   notify/list_payment_status（快到期的學費）
// 對應課程（PPT）：
//   這則訊息是「規則寫的 Host」：要查什麼是固定的，直接呼叫工具，不用 LLM（又快又不花 token、不會亂講）；
//   老師在對話框問的問題才交給 LLM（協調者分給排課／報告／出題 Agent，第 11 週 P41）。
//   【第 6 週 P17】漸進揭露：先給摘要（幾則問題、最常錯什麼），要看細節再點開
// ======================================================================
import { useEffect, useMemo, useState } from 'react';
import { BookOpen, Navigation, AlertTriangle, MessageCircle, TrendingDown, ChevronDown, ChevronUp, Wallet, ClipboardCheck, RefreshCw, MessageSquare } from 'lucide-react';
import { callTool } from '../../mcp/client.js';
import { useTool } from '../../mcp/useTool.js';
import { Loading, ErrorBox, Btn, fmtTime, fmtDate, JoinButton, useNow } from './ui.jsx';
import { MODE_COLOR, MaterialLine, PlaceLine } from './CalendarView.jsx';
import { allDrafts, DRAFTS_EVENT } from '../../homework/drafts.js';
import { classIsOver } from './cancelClass.js';

const colorOf = (c) => MODE_COLOR[c.mode === 'offline' ? 'offline' : 'online'];
// 用 Google 地圖導航到上課地點：手機會用目前位置當起點，也會算路況。TeaTime 不讀、不存老師的位置
const navUrl = (place) => `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(place)}`;
const DAY = 86400000;

// 今天從半夜 0 點到隔天 0 點（老師電腦的時區）
function todayRange() {
    const start = new Date(); start.setHours(0, 0, 0, 0);
    const end = new Date(start); end.setDate(end.getDate() + 1);
    return { date_from: start.toISOString(), date_to: end.toISOString() };
}

// 助理的一個對話框：不同的事各用一個，寬度大約對話區的 1/3（手機上滿版）
function Bubble({ children }) {
    return <div className="w-full sm:w-1/3 sm:min-w-[22rem] bg-[#F4F4F1] text-[#5D5963] rounded-2xl px-4 py-2.5 space-y-2.5">{children}</div>;
}

// 助理主動傳的「今天」訊息（放在對話的最前面）：開頭一則、每堂課一則、待辦各一則
export default function TodayBrief({ onStartClass, onNavigate }) {
    const range = useMemo(() => todayRange(), []);
    const today = useTool('calendar', 'list_classes', range);
    const now = useNow();
    const list = today.data?.classes || [];
    const left = list.filter(c => !classIsOver(c, now)); // 提早按「下課」的課也算上完了
    const noMat = left.filter(c => !c.materialId && !c.noMaterial).length;
    return (
        <div className="flex flex-col items-start gap-2">
            <Bubble>
            <div className="flex items-start justify-between gap-2">
                <div className="text-sm font-sans leading-relaxed">
                    今天是 {new Date().toLocaleDateString('zh-TW', { month: 'long', day: 'numeric', weekday: 'long' })}。
                    {today.loading && !today.data ? '我查一下今天的課…'
                        : !list.length ? '今天沒有課。'
                        : !left.length ? `今天的 ${list.length} 堂課都上完了，辛苦了！`
                        : `今天還有 ${left.length} 堂課${noMat ? `，其中 ${noMat} 堂還沒選教材` : ''}：`}
                </div>
                <button onClick={today.reload} title="重新整理" className="text-[#B3B0A6] hover:text-[#5D5963] flex-shrink-0"><RefreshCw className="w-3.5 h-3.5" /></button>
            </div>
            <ErrorBox error={today.error} />
            {today.loading && !today.data && <Loading />}
            </Bubble>
            {left.map(c => (
                <Bubble key={c.id}><TodayClass c={c} now={now} reload={today.reload} onStartClass={onStartClass} /></Bubble>
            ))}
            <Todos onNavigate={onNavigate} />
        </div>
    );
}

// 一堂課：時間、學生、地點、教材；下面是上課前要知道的事
function TodayClass({ c, now, reload, onStartClass }) {
    const ended = new Date(c.end) < now;
    const needMaterial = !ended && !c.materialId && !c.noMaterial;
    return (
        <div className={`flex rounded-lg border border-[#E8E6E1] bg-white overflow-hidden ${ended ? 'opacity-60' : ''}`}>
            <div className="w-1.5 flex-shrink-0" style={{ backgroundColor: colorOf(c) }} />
            <div className="flex-1 min-w-0 p-3 space-y-1.5">
                <div className="flex items-center gap-2">
                    <span className="font-bold text-[#5D5963] tabular-nums whitespace-nowrap">{fmtTime(c.start)}–{fmtTime(c.end)}</span>
                    <span className="text-xs font-sans rounded-full px-2 py-0.5 text-white flex-shrink-0" style={{ backgroundColor: colorOf(c) }}>{c.subject}</span>
                    {ended && <span className="text-xs font-sans text-[#B3B0A6] flex-shrink-0">已結束</span>}
                </div>
                <div className="text-sm font-sans text-[#5D5963] truncate"><b>{c.studentName}</b>・{c.title}</div>
                <div className="flex flex-wrap gap-x-3 gap-y-1 text-xs font-sans text-[#8299A8]">
                    <PlaceLine c={c} />
                    <MaterialLine c={c} />
                </div>
                {needMaterial && <MaterialFix c={c} onDone={reload} />}
                {!ended && <StudentNotes c={c} />}
                {!ended && (
                    <div className="flex justify-end gap-2 pt-1">
                        {c.mode === 'offline' && c.location && (
                            <a href={navUrl(c.location)} target="_blank" rel="noreferrer"
                               className="flex items-center gap-1 px-3 py-1.5 rounded-lg border border-[#B3B0A6] text-[#5D5963] text-xs font-sans hover:bg-[#F4F4F1]">
                                <Navigation className="w-3.5 h-3.5" />導航
                            </a>
                        )}
                        {c.mode === 'offline' && !c.location && <span className="text-xs font-sans text-[#B3B0A6] self-center">沒有填上課地點</span>}
                        {c.mode === 'online' && <JoinButton cls={c} now={now} onJoin={() => onStartClass({ studentId: c.studentId, classId: c.id, materialId: c.materialId, noMaterial: c.noMaterial, subject: c.subject })} />}
                    </div>
                )}
            </div>
        </div>
    );
}

// 還沒選教材：直接在這裡選一份，或標成「不用教材」（螢幕分享、口頭講解），之後就不再提醒
function MaterialFix({ c, onDone }) {
    const mats = useTool('library', 'search_materials', { query: '*' });
    const [pick, setPick] = useState('');
    const [busy, setBusy] = useState(false);
    const [err, setErr] = useState(null);
    const list = mats.data?.materials || [];
    const same = list.filter(m => (m.subject || '').includes(c.subject));
    const save = async (args) => {
        setBusy(true); setErr(null);
        try { await callTool('calendar', 'set_class_material', { class_id: c.id, ...args }); onDone?.(); }
        catch (e) { setErr(e); }
        finally { setBusy(false); }
    };
    return (
        <div className="rounded-lg bg-[#E5D298]/25 px-2.5 py-2 text-xs font-sans text-[#9A6B2F] space-y-1.5">
            <div className="flex items-center gap-1"><AlertTriangle className="w-3.5 h-3.5 flex-shrink-0" />這堂課還沒選教材</div>
            <div className="flex flex-wrap gap-1.5">
                <select value={pick} onChange={e => setPick(e.target.value)} disabled={busy}
                        className="flex-1 min-w-[8rem] border border-[#B3B0A6] rounded-lg px-2 py-1 bg-white text-[#5D5963]">
                    <option value="">{same.length ? `選一份${c.subject}教材…` : `教材庫還沒有${c.subject}的教材`}</option>
                    {same.map(m => <option key={m.id} value={m.id}>{m.kind === 'exam' ? '［考卷］' : ''}{m.title}</option>)}
                </select>
                <Btn className="!py-1 !px-2.5 text-xs" disabled={!pick || busy} onClick={() => save({ material_id: pick })}><BookOpen className="w-3.5 h-3.5" />用這份</Btn>
                <Btn variant="ghost" className="!py-1 !px-2.5 text-xs" disabled={busy} onClick={() => save({ no_material: true })}>不用教材</Btn>
            </div>
            <ErrorBox error={err} />
        </div>
    );
}

// 上課前要知道的事：學生課前留的問題、這科最近的分數趨勢和最常錯的觀念（先給摘要，點開看問題內容）
function StudentNotes({ c }) {
    const qs = useTool('records', 'list_student_questions', { student_id: c.studentId });
    const perf = useTool('records', 'get_student_performance', { student_id: c.studentId, subject: c.subject });
    const [open, setOpen] = useState(false);
    const questions = (qs.data?.batches || []).find(b => b.classId === c.id)?.questions || [];
    const p = perf.data;
    const weak = (p?.weakTopics || []).slice(0, 2).map(w => w.topic);
    if (!questions.length && !weak.length && p?.trend !== 'down') return null;
    return (
        <div className="rounded-lg bg-[#F4F4F1] px-2.5 py-2 text-xs font-sans text-[#5D5963] space-y-1">
            {p?.trend === 'down' && <div className="flex items-center gap-1 text-[#BA8781]"><TrendingDown className="w-3.5 h-3.5" />{c.subject}最近分數往下（平均 {p.average} 分）</div>}
            {weak.length > 0 && <div>最常錯：{weak.join('、')}</div>}
            {questions.length > 0 && (
                <>
                    <button onClick={() => setOpen(!open)} className="flex items-center gap-1 text-[#8299A8] hover:underline" aria-expanded={open}>
                        <MessageCircle className="w-3.5 h-3.5" />{c.studentName}課前留了 {questions.length} 個問題
                        {open ? <ChevronUp className="w-3 h-3" /> : <ChevronDown className="w-3 h-3" />}
                    </button>
                    {open && <ul className="list-disc pl-5 space-y-0.5">{questions.map(q => <li key={q.id}>{q.text}</li>)}</ul>}
                </>
            )}
        </div>
    );
}

// 待辦：下課後自動出好、等老師審的課後複習；7 天內到期或已經過期、還沒繳的學費
function Todos({ onNavigate }) {
    const pay = useTool('notify', 'list_payment_status', {});
    // 家長從 LINE 傳來、還沒看的訊息（在學生頁打開就算已讀）
    const inbox = useTool('notify', 'list_parent_inbox', {});
    const reloadInbox = inbox.reload;
    useEffect(() => {
        window.addEventListener('teatime:parent-read', reloadInbox);
        const t = setInterval(reloadInbox, 60e3);
        return () => { window.removeEventListener('teatime:parent-read', reloadInbox); clearInterval(t); };
    }, [reloadInbox]);
    const parentMsgs = inbox.data?.inbox || [];
    const [drafts, setDrafts] = useState(() => allDrafts());
    useEffect(() => {
        const on = () => setDrafts(allDrafts());
        window.addEventListener(DRAFTS_EVENT, on);
        window.addEventListener('storage', on);
        return () => { window.removeEventListener(DRAFTS_EVENT, on); window.removeEventListener('storage', on); };
    }, []);
    const now = useNow();
    const unpaid = useMemo(() => (pay.data?.payments || [])
        .filter(p => p.status !== 'paid' && new Date(p.due).getTime() - now < 7 * DAY), [pay.data, now]);
    // 草稿存在瀏覽器裡，同一台電腦換別的老師登入也讀得到：只列「這位老師的學生」的草稿
    const mine = useTool('records', 'list_students', {});
    const myIds = new Set((mine.data?.students || []).map(s => s.id));
    const toReview = drafts.filter(d => d.status !== 'generating' && myIds.has(d.studentId));
    // 課後複習、學費是不同的事，各用一個對話框
    return (
        <>
            {parentMsgs.length > 0 && (
                <Bubble>
                    <div className="text-sm font-sans">有 {parentMsgs.length} 位家長傳 LINE 給你：</div>
                    <ul className="space-y-1.5 text-xs font-sans">
                        {parentMsgs.map(p => (
                            <li key={p.studentId}>
                                <button onClick={() => onNavigate?.('students', p.studentId)}
                                        className="w-full flex items-start gap-1.5 rounded-lg bg-white px-2.5 py-1.5 text-left text-[#5D5963] hover:bg-[#F4F4F1]">
                                    <MessageSquare className="w-3.5 h-3.5 flex-shrink-0 mt-px text-[#8299A8]" />
                                    <span className="min-w-0"><b>{p.parentName}（{p.studentName}）</b>{p.unread > 1 ? ` ${p.unread} 則` : ''}：
                                        <span className="text-[#8299A8]">{p.messages.at(-1).text.slice(0, 40)}{p.messages.at(-1).text.length > 40 ? '…' : ''}</span></span>
                                </button>
                            </li>
                        ))}
                    </ul>
                </Bubble>
            )}
            {toReview.length > 0 && (
                <Bubble>
                    <div className="text-sm font-sans">有 {toReview.length} 份課後複習等你檢查：</div>
                    <button onClick={() => onNavigate?.('students')} className="flex items-center gap-1 rounded-lg bg-[#E5D298]/30 text-[#9A6B2F] px-2.5 py-1.5 text-xs font-sans hover:underline text-left">
                        <ClipboardCheck className="w-3.5 h-3.5 flex-shrink-0" />
                        {[...new Set(toReview.map(d => d.studentName))].join('、')} → 到管理學生檢查
                    </button>
                </Bubble>
            )}
            {unpaid.length > 0 && (
                <Bubble>
                    <div className="text-sm font-sans">這些學費快到期或已經過期：</div>
                    <ul className="space-y-1.5 text-xs font-sans">
                        {unpaid.map(p => {
                            const late = new Date(p.due).getTime() < now;
                            return (
                                <li key={p.id} className={`flex items-start gap-1.5 rounded-lg px-2.5 py-1.5 ${late ? 'bg-[#BA8781]/10 text-[#BA8781]' : 'bg-white text-[#5D5963]'}`}>
                                    <Wallet className="w-3.5 h-3.5 flex-shrink-0 mt-px" />
                                    <span>{p.studentName} {Number(p.month.slice(5))} 月學費 {p.amount.toLocaleString()} 元{late ? '，已過期' : `，${fmtDate(p.due)} 到期`}{p.remindedAt && '（已提醒過）'}</span>
                                </li>
                            );
                        })}
                    </ul>
                </Bubble>
            )}
        </>
    );
}
