// ======================================================================
// 檔案：teatime-frontend/src/views/teacher/AssistantView.jsx
// 這是什麼：「AI 助理」頁。三個分頁：
//   1. 對話（Chat）：老師用中文問問題 → 後端 AI 助理用 MCP 工具查資料 → 回答。
//      回答下面一行「MCP 流程」（協調者 → Agent → 呼叫了哪些 MCP 工具 → System 2 驗證），點開才看每一步的簡短說明；
//      AI 想做寫入動作（傳訊息、排課）時會跳出核准對話框。
//      說「接新學生」時不經過 AI：開接新學生的表單（NewStudentCard，問每堂多久、時段、地點），畫時段圖讓老師選時間、填加課資料。
//      AI 自己呼叫 find_new_student_slots 時，回答下面也會畫同一張時段圖（SlotFinderCard，資料是 MCP 工具算好的）。
//   2. 工具清單（ToolCatalog）：即時用 tools/list、resources/list、prompts/list 問 5 個 server 有什麼能力
//   3. 稽核紀錄（AuditLog）：server 端每一次工具呼叫的紀錄
// 對應課程（PPT）：
//   【第 11 週 P41】Orchestrator：協調者把問題分給出題／報告／排課 Agent，執行過程會標出是哪個 Agent 在做；
//   【第 11 週 P52】每個 Agent 只拿得到自己的工具（tool scoping）；【第 9 週 P52】攔截器；【第 5 週 P22】Elicitation（核准）
//   【第 7 週 P7、第 12 週 P14】能力探索；【第 9 週 P36】稽核；【期末 System 2】驗證結果要讓使用者看得到
// ======================================================================
import { Fragment, useRef, useState, useEffect, useCallback } from 'react';
import { Send, Bot, ScrollText, ListTree, CheckCircle2, XCircle, Zap, ShieldCheck, ShieldAlert, RefreshCw, GitBranch, UserCog, Pencil, Plus, X, Trash2, ChevronDown, ChevronUp } from 'lucide-react';
import { getActor, listCapabilities } from '../../mcp/client.js';
import { MCP_SERVERS, PLANNED_TOOLS } from '../../mcp/catalog.js';
import { useAuditLog } from '../../mcp/useTool.js';
import { PageHeader, Btn, ApprovalDialog, ErrorBox } from './ui.jsx';
import TodayBrief from './TodayPanel.jsx';
import { friendlyError } from '../../errors.js';
import ScheduleCard, { isScheduleRequest, isWeeklyRequest, ScheduleFollowup } from './ScheduleCard.jsx';
import SlotFinderCard, { NewStudentCard } from './SlotFinderCard.jsx';
import { isNewStudentRequest } from './newStudentText.js';
import { confirmDialog } from '../../../components/ConfirmDialog.jsx';

// 老師的 AI 助理：MCP 整合的核心。真正的工作在後端（backend-py/agent/）：
//   tools/list 探索 → LLM 決定呼叫哪些工具 → 攔截檢查 → tools/call（同一步的工具一起跑）
//   → 會改資料或對外送出的工具停下來問老師（Elicitation）→ LLM 回答 → System 2 驗證數字和動作
// 這一頁負責顯示每一步、跳核准視窗。

// 對話框上方的常用問題：老師可以自己改（存在這台電腦的瀏覽器，每位老師各一份）
const DEFAULT_PROMPTS = [
    '今日上課的學生要注意的地方？',
    '誰的狀況最需要注意？',
    '尚未繳費的學生？',
    '這週有哪些課程？',
    '幫我排這週六的課',
    '我要接新學生，哪幾天哪些時段可以？',
];
const MAX_PROMPTS = 10;
const promptKey = () => `teatime_quick_prompts_${getActor()?.id || 'guest'}`;
function loadPrompts() {
    try {
        const list = JSON.parse(localStorage.getItem(promptKey()));
        if (Array.isArray(list)) return list.filter(x => typeof x === 'string' && x.trim());
    } catch { /* 沒存過或格式壞了就用預設 */ }
    return DEFAULT_PROMPTS;
}

// 常用問題：點了直接問；按「編輯」可以改字、刪掉、新增、恢復預設
function QuickPrompts({ disabled, onPick, onClear }) {
    const [prompts, setPrompts] = useState(loadPrompts);
    const [draft, setDraft] = useState(null); // 編輯中的清單；null = 沒在編輯
    const save = () => {
        const list = [...new Set(draft.map(x => x.trim()).filter(Boolean))].slice(0, MAX_PROMPTS);
        setPrompts(list);
        try { localStorage.setItem(promptKey(), JSON.stringify(list)); } catch { /* 無痕模式存不了，這次還是有效 */ }
        setDraft(null);
    };
    if (draft) {
        return (
            <div className="mb-2 rounded-lg border border-[#E8E6E1] bg-[#FAFAF8] p-2.5 space-y-1.5">
                <div className="text-xs font-sans text-[#8299A8]">編輯常用問題（最多 {MAX_PROMPTS} 個，點了會直接問 AI）</div>
                {draft.map((t, i) => (
                    <div key={i} className="flex gap-1.5">
                        <input value={t} maxLength={60} autoFocus={i === draft.length - 1 && !t}
                               onChange={e => setDraft(d => d.map((x, j) => (j === i ? e.target.value : x)))}
                               className="flex-1 border border-[#B3B0A6] rounded-lg px-2.5 py-1 text-xs font-sans focus:outline-none focus:border-[#8299A8]" />
                        <button onClick={() => setDraft(d => d.filter((_, j) => j !== i))} aria-label="刪掉這個問題"
                                className="px-1.5 text-[#B3B0A6] hover:text-[#BA8781]"><X className="w-3.5 h-3.5" /></button>
                    </div>
                ))}
                <div className="flex flex-wrap items-center gap-2 pt-1">
                    <button onClick={() => setDraft(d => [...d, ''])} disabled={draft.length >= MAX_PROMPTS}
                            className="flex items-center gap-1 text-xs font-sans text-[#8299A8] hover:underline disabled:opacity-40"><Plus className="w-3.5 h-3.5" />新增</button>
                    <button onClick={() => setDraft(DEFAULT_PROMPTS)} className="text-xs font-sans text-[#B3B0A6] hover:underline">恢復預設</button>
                    <span className="flex-1" />
                    <Btn variant="ghost" className="!py-1 !px-2.5 text-xs" onClick={() => setDraft(null)}>取消</Btn>
                    <Btn className="!py-1 !px-2.5 text-xs" onClick={save}>完成</Btn>
                </div>
            </div>
        );
    }
    return (
        <div className="flex flex-wrap items-center gap-1.5 mb-2">
            {prompts.map(e => (
                <button key={e} onClick={() => onPick(e)} disabled={disabled}
                        className="text-xs font-sans border border-[#B3B0A6] rounded-full px-2.5 py-1 text-[#5D5963] hover:bg-[#F4F4F1] disabled:opacity-50">{e}</button>
            ))}
            <button onClick={() => setDraft(prompts.length ? prompts : [''])} title="編輯常用問題"
                    className="flex items-center gap-1 text-xs font-sans text-[#B3B0A6] hover:text-[#5D5963] px-1.5 py-1"><Pencil className="w-3 h-3" />編輯</button>
            {onClear && <button onClick={onClear} disabled={disabled} title="清除這台電腦上的對話紀錄"
                                className="ml-auto flex items-center gap-1 text-xs font-sans text-[#B3B0A6] hover:text-[#BA8781] px-1.5 py-1 disabled:opacity-50"><Trash2 className="w-3 h-3" />清除對話</button>}
        </div>
    );
}

// retry：連線斷掉（多半是後端剛好在換新版本）就等 3 秒自動再送一次。只給「問問題」用：核准會真的執行寫入，不能重送
const ASK_TIMEOUT_MS = 180_000;
async function postJson(url, body, { retry = false } = {}) {
    let res;
    try {
        res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
                                 signal: AbortSignal.timeout(ASK_TIMEOUT_MS) });
    } catch (e) {
        if (e?.name === 'TimeoutError') throw new Error('AI 想了 3 分鐘還沒有答案，請再問一次，或把問題問得更具體（例如指定哪位學生）。', { cause: e });
        if (retry) {
            await new Promise(r => setTimeout(r, 3000));
            return postJson(url, body);
        }
        throw new Error('連不到伺服器（網路斷了，或後端正在更新版本），請過 30 秒再問一次。', { cause: e });
    }
    const data = await res.json().catch(() => null);
    if (!res.ok) throw new Error(data?.detail || '系統發生問題，請稍後再試。');
    return data;
}

export default function AssistantView({ onStartClass, onNavigate }) {
    const [tab, setTab] = useState('chat');
    return (
        <div className="max-w-5xl mx-auto h-full flex flex-col">
            <PageHeader title="AI 助理" desc="打開就告訴你今天要做什麼；也可以用說的請 AI 查學生、排課、通知家長，每一步都看得到">
                <div className="flex gap-1 bg-white border border-[#B3B0A6] rounded-full p-1">
                    {[['chat', Bot, '對話'], ['tools', ListTree, '工具清單'], ['audit', ScrollText, '稽核紀錄']].map(([id, Icon, label]) => (
                        <button key={id} onClick={() => setTab(id)}
                                className={`flex items-center gap-1 px-3 py-1.5 rounded-full text-xs font-sans ${tab === id ? 'bg-[#8299A8] text-white' : 'text-[#5D5963]'}`}>
                            <Icon className="w-3.5 h-3.5" />{label}
                        </button>
                    ))}
                </div>
            </PageHeader>
            {tab === 'chat' && <Chat onStartClass={onStartClass} onNavigate={onNavigate} />}
            {tab === 'tools' && <ToolCatalog />}
            {tab === 'audit' && <AuditLog />}
        </div>
    );
}

// ---------------- 對話 ----------------

// 核准視窗裡顯示的內容：讓老師看到 AI 到底要做什麼
function approvalRequest(p) {
    const previews = {
        send_line_message: () => p.args.text,
        create_class: () => `${p.args.subject}・${p.args.title || ''}\n${new Date(p.args.start).toLocaleString('zh-TW', { dateStyle: 'medium', timeStyle: 'short' })} ～ ${new Date(p.args.end).toLocaleTimeString('zh-TW', { timeStyle: 'short' })}`,
        send_payment_reminder: () => `繳費紀錄 ${p.args.payment_id}（只提醒，不收款）`,
    };
    return { server: p.server, tool: p.tool, args: p.args, summary: `AI 想執行 ${p.tool}（${p.reason}），要執行嗎？`, preview: previews[p.tool]?.() };
}

// ---- 1. 對話 ----
// 對話紀錄存在這台瀏覽器（每位老師分開），換頁、重新整理、明天再打開都還在；按「清除對話」才會刪掉
const chatKey = () => `teatime_assistant_chat_${getActor()?.id || 'guest'}`;
const MAX_SAVED = 60;
// 每天是新的一段對話：用「——— 12/08 (二) ———」隔開，今天那段最上面是助理主動整理的「今天要注意的事」
const dayOf = (ms) => { const d = new Date(ms); return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`; };
const dayLabel = (ms) => { const d = new Date(ms); return `${String(d.getMonth() + 1).padStart(2, '0')}/${String(d.getDate()).padStart(2, '0')} (${'日一二三四五六'[d.getDay()]})`; };
function DayDivider({ at }) {
    return (
        <div className="flex items-center gap-3 text-xs font-sans text-[#B3B0A6] py-1">
            <span className="flex-1 border-t border-[#D9D6CF]" />{dayLabel(at)}<span className="flex-1 border-t border-[#D9D6CF]" />
        </div>
    );
}
function loadChat() {
    try {
        const saved = JSON.parse(localStorage.getItem(chatKey()));
        if (Array.isArray(saved)) return saved.filter(m => m && (m.role === 'user' || m.role === 'assistant') && typeof m.text === 'string');
    } catch { /* 壞掉就當沒有 */ }
    return [];
}

function Chat({ onStartClass, onNavigate }) {
    // 以前的對話（每則有 at＝時間）；今天那段最上面固定放「今天」訊息（規則查的，不經過 LLM，每次打開都重新查）
    const [messages, setMessages] = useState(loadChat);
    const [input, setInput] = useState('');
    const [busy, setBusy] = useState(false);
    const [approval, setApproval] = useState(null);
    const endRef = useRef(null);

    useEffect(() => { endRef.current?.scrollIntoView({ behavior: 'smooth' }); }, [messages]);
    // 回答完成才存（還在思考中的不存），只留最近 MAX_SAVED 則
    useEffect(() => {
        const keep = messages.filter(m => !m.pending).slice(-MAX_SAVED);
        try { localStorage.setItem(chatKey(), JSON.stringify(keep)); } catch { /* 存不了（無痕模式、空間滿）就算了 */ }
    }, [messages]);
    const clearChat = async () => {
        if (busy || !(await confirmDialog('要清除和 AI 助理的對話紀錄嗎？', { okText: '清除' }))) return;
        localStorage.removeItem(chatKey());
        setMessages([]);
    };
    const hasHistory = messages.length > 0;
    // 每則訊息記下時間；舊紀錄沒有時間的，當成以前的
    const add = (...ms) => setMessages(m => [...m, ...ms.map(x => ({ at: Date.now(), ...x }))]);
    const today = dayOf(Date.now());
    const isToday = (m) => !!m.at && dayOf(m.at) === today;
    const past = messages.filter(m => !isToday(m));
    const todays = messages.filter(isToday);

    const askApproval = (req) => new Promise(resolve => setApproval({ ...req, resolve }));

    const send = async (text) => {
        const q = (text ?? input).trim();
        if (!q || busy) return;
        setInput('');
        // 「接新學生」：開表單問每堂多久、時段、地點，直接用 MCP 工具查行程和交通（不呼叫 LLM，AI 額度用完也能排）
        if (isNewStudentRequest(q)) {
            add({ role: 'user', text: q }, { role: 'assistant', id: Date.now(), newStudentQ: q, newStudentOpen: true,
                text: '好，先告訴我每堂上多久、想排在什麼時段、在哪裡上。我會查您的 Google 日曆和 TeaTime 的課，用 Google 地圖算好交通時間，畫出可以排的時段給您選：' });
            return;
        }
        // 「幫我排…課」：不讓 AI 猜，開排課單一次問清楚（不呼叫 LLM）
        if (isScheduleRequest(q)) {
            add({ role: 'user', text: q }, { role: 'assistant', id: Date.now(), scheduleQ: q, scheduleOpen: true,
                text: isWeeklyRequest(q)
                    ? '好，我先查您的行事曆，看這段期間哪些時段有事，再幫您挑固定的上課時間：'
                    : '好，我先查您的行事曆（TeaTime 的課和 Google 日曆），再請您填排課資料：' });
            return;
        }
        setBusy(true);
        // 每天是新的對話：只把今天的對話給 AI 當前後文
        const history = todays.filter(m => m.text && !m.error).map(m => ({ role: m.role, content: m.text }));
        const turnId = Date.now();
        add({ role: 'user', text: q }, { role: 'assistant', id: turnId, text: '', pending: true });
        const update = (patch) => setMessages(m => m.map(x => x.id === turnId ? { ...x, ...patch } : x));

        try {
            let r = await postJson('/api/agent/chat', { message: q, actor: getActor(), history }, { retry: true });
            while (r.status === 'needs_approval') {
                update({ steps: r.steps });
                const approved = [];
                for (const p of r.pending) if (await askApproval(approvalRequest(p))) approved.push(p.id);
                r = await postJson('/api/agent/approve', { conversation_id: r.conversation_id, approved });
            }
            if (r.status === 'error') update({ text: r.error, error: true, steps: r.steps, pending: false });
            else update({ text: r.answer, steps: r.steps, verification: r.verification, cards: r.cards, pending: false });
        } catch (e) {
            update({ text: `抱歉，執行時發生錯誤：${friendlyError(e)}`, error: true, pending: false });
        } finally {
            setBusy(false);
        }
    };

    return (
        <div className="flex-1 min-h-0 morandi-card flex flex-col">
            <div className="flex-1 overflow-auto p-4 space-y-4">
                {past.map((m, i) => (
                    <Fragment key={'p' + i}>
                        {m.at && (i === 0 || !past[i - 1].at || dayOf(past[i - 1].at) !== dayOf(m.at)) && <DayDivider at={m.at} />}
                        {renderMsg(m, 'p' + i)}
                    </Fragment>
                ))}
                <DayDivider at={Date.now()} />
                {/* 今天一打開最上面：上課提醒和其他要注意的事（自己分成好幾個對話框） */}
                <TodayBrief onStartClass={onStartClass} onNavigate={onNavigate} />
                {todays.map((m, i) => renderMsg(m, 't' + i))}
                <div ref={endRef} />
            </div>
            <div className="border-t border-[#E8E6E1] p-3">
                <QuickPrompts disabled={busy} onPick={send} onClear={hasHistory ? clearChat : null} />
                <form className="flex gap-2" onSubmit={e => { e.preventDefault(); send(); }}>
                    <input value={input} onChange={e => setInput(e.target.value)} placeholder="例如：陳怡君最近表現怎麼樣？"
                           className="flex-1 border border-[#B3B0A6] rounded-lg px-3 py-2 text-sm font-sans focus:outline-none focus:border-[#8299A8]" />
                    <Btn type="submit" disabled={busy}><Send className="w-4 h-4" /></Btn>
                </form>
            </div>
            <ApprovalDialog
                request={approval}
                onApprove={() => { approval.resolve(true); setApproval(null); }}
                onCancel={() => { approval.resolve(false); setApproval(null); }}
            />
        </div>
    );

    function renderMsg(m, key) {
        return (
                    <div key={key} className={`flex flex-col ${m.role === 'user' ? 'items-end' : 'items-start'}`}>
                        <div className={`max-w-[85%] ${m.role === 'user' ? 'bg-[#8299A8] text-white' : 'bg-[#F4F4F1] text-[#5D5963]'} rounded-2xl px-4 py-2.5`}>
                            {m.pending && !m.text ? <span className="text-sm font-sans text-[#B3B0A6]">思考中…</span> : (
                                <div className={`text-sm font-sans whitespace-pre-wrap leading-relaxed ${m.error ? 'text-[#BA8781]' : ''}`}>{m.text}</div>
                            )}
                            {m.steps?.length > 0 && <Trace steps={m.steps} checks={m.verification} />}
                        </div>
                        {m.cards?.filter(c => c.tool === 'find_new_student_slots').map((c, i) => (
                            <div key={i} className="w-full max-w-3xl mt-2">
                                <SlotFinderCard data={c.data} done={m.slotDone} onDone={(result) => result && setMessages(ms => [
                                    ...ms.map(x => (x.id === m.id ? { ...x, slotDone: true } : x)),
                                    { role: 'assistant', id: Date.now(), at: Date.now(), text: result },
                                ])} />
                            </div>
                        ))}
                        {m.newStudentOpen && (
                            <div className="w-full mt-2">
                                <NewStudentCard question={m.newStudentQ} onDone={(result) => setMessages(ms => [
                                    ...ms.map(x => (x.id === m.id ? { ...x, newStudentOpen: false } : x)),
                                    { role: 'assistant', id: Date.now(), at: Date.now(), text: result || '好，這次先不排。' },
                                ])} />
                            </div>
                        )}
                        {m.scheduleOpen && (
                            <div className="w-full mt-2">
                                <ScheduleCard question={m.scheduleQ} onDone={(result, followup) => setMessages(ms => [
                                    ...ms.map(x => (x.id === m.id ? { ...x, scheduleOpen: false } : x)),
                                    { role: 'assistant', id: Date.now(), at: Date.now(), text: result || '好，這次先不排。', ...(followup && { followup }) },
                                ])} />
                            </div>
                        )}
                        {m.followup && !m.followup.done && (
                            <div className="w-full mt-2">
                                <ScheduleFollowup followup={m.followup} onDone={(result) => setMessages(ms => [
                                    ...ms.map(x => (x.id === m.id ? { ...x, followup: { ...x.followup, done: true } } : x)),
                                    ...(result ? [{ role: 'assistant', at: Date.now(), text: result }] : []),
                                ])} />
                            </div>
                        )}
                    </div>
        );
    }
}

// 執行過程裡每個 MCP 工具的一句中文說明（沒列到的就只顯示工具名稱）
const TOOL_ZH = {
    list_students: '查學生名單', get_student_profile: '查學生資料', get_student_performance: '查成績和常錯觀念',
    get_students_attention: '一次查學生要注意的地方', list_attempts: '查每次作業', list_student_questions: '查學生的課前問題',
    list_class_history: '查上課紀錄', get_exam_progress: '查段考成績', invite_student: '邀請學生', update_student: '改學生資料',
    list_assignments: '查作業', record_exam_score: '記段考成績',
    list_classes: '查課表', create_class: '排課', cancel_class: '取消課程', update_class_info: '改課程主題、地點',
    get_upcoming_reminders: '查快到的課', set_class_material: '設定教材', get_class_prep: '查備課',
    find_new_student_slots: '算新學生的上課時段（含交通）', get_travel_settings: '查交通設定', save_travel_settings: '存交通設定',
    list_parents: '查家長', list_messages: '查傳過的訊息', draft_parent_report: '寫給家長的報告草稿',
    list_payment_status: '查繳費狀況', send_payment_reminder: '傳繳費提醒', send_line_message: '傳 LINE 給家長',
    send_class_report: '傳課堂回報',
    search_materials: '找教材', list_lessons: '查課次', get_material: '讀教材', list_curriculum: '查課綱', get_unit: '讀單元',
    get_exam_examples: '找考古題',
    validate_question: '檢查題目', generate_questions: '出題', generate_exam: '出考卷', recommend_practice: '推薦練習題',
    review_questions: '審查題目',
};
const toolZh = (t) => TOOL_ZH[t] || t;
const secs = (ms) => (ms >= 1000 ? `${(ms / 1000).toFixed(1)} 秒` : `${ms} ms`);

// 同一批（中間沒有別種步驟）呼叫好幾次的同一個工具（例如每位學生各查一次）併成一行「×5」
function groupTools(steps) {
    const out = [];
    let batch = new Map();
    for (const s of steps) {
        if (s.type !== 'tool') { out.push(s); batch = new Map(); continue; }
        const key = `${s.server}/${s.tool}/${s.ok}`;
        const g = batch.get(key);
        if (g) { g.n += 1; g.ms = Math.max(g.ms, s.ms || 0); }
        else { const ng = { ...s, n: 1, ms: s.ms || 0 }; batch.set(key, ng); out.push(ng); }
    }
    return out;
}

// 執行過程：平常只顯示一行 MCP 流程（協調者 → Agent → 呼叫了哪些 MCP 工具 → System 2 驗證），
// 想看再點「看過程」，展開每一步的簡短中文說明（不顯示 LLM 的中間思考和工具參數，太多看不懂）
function Trace({ steps, checks }) {
    const [open, setOpen] = useState(false);
    const route = steps.find(s => s.type === 'route');
    const tools = groupTools(steps.filter(s => s.type === 'tool'));
    const blocked = steps.filter(s => s.type === 'blocked').length;
    const verified = checks?.length ? checks.every(c => c.pass) : null;

    const chips = [{ text: '協調者' }, ...(route?.agents || []).map(a => ({ text: a }))];
    tools.slice(0, 4).forEach(t => chips.push({ text: `${t.server}・${toolZh(t.tool)}${t.n > 1 ? ` ×${t.n}` : ''}`, title: `${t.server}/${t.tool}`, bad: !t.ok }));
    if (tools.length > 4) chips.push({ text: `…還有 ${tools.length - 4} 個工具` });
    if (blocked) chips.push({ text: `攔截 ${blocked} 次`, bad: true });
    if (verified !== null) chips.push({ text: verified ? 'System 2 驗證 ✓' : 'System 2 ⚠ 請確認', bad: !verified, good: verified });

    const ic = 'w-3 h-3 mt-0.5 flex-shrink-0';
    const lines = [];
    groupTools(steps).forEach((s, i) => {
        if (s.type === 'route') lines.push([<GitBranch className={ic} />, s.agents.length
            ? `協調者看問題，交給${s.agents.join('、')}（${s.by === 'LLM' ? '請 AI 判斷' : `用${s.by}判斷，不花 AI`}）` : '協調者直接回答', i]);
        else if (s.type === 'agent') lines.push([<UserCog className={ic} />, `${s.agent}：只能用 ${s.servers.join('、')} 這幾個 MCP server 的工具`, i]);
        else if (s.type === 'tool') lines.push([s.ok ? <CheckCircle2 className={`${ic} text-[#9CB39E]`} /> : <XCircle className={`${ic} text-[#BA8781]`} />,
            `呼叫 MCP 工具 ${s.server}/${s.tool}${s.n > 1 ? ` ×${s.n}` : ''}：${toolZh(s.tool)}` +
            (s.ok ? `（${s.cacheHit ? '用快取' : secs(s.ms)}${s.approved ? '，老師核准' : ''}）` : ` → 失敗：${s.error?.message || ''}`), i]);
        else if (s.type === 'blocked') lines.push([<ShieldAlert className={`${ic} text-[#BA8781]`} />, `攔截器擋下 ${s.tool}：${s.reason}`, i]);
        else if (s.type === 'rejected') lines.push([<ShieldCheck className={ic} />, `老師沒有核准 ${s.tool}，不執行`, i]);
        else if (s.type === 'verify_retry') lines.push([<Zap className={`${ic} text-[#C9A96E]`} />, `System 2 檢查沒過，請 AI 重寫：${s.problems}`, i]);
    });
    if (verified !== null) lines.push([verified ? <ShieldCheck className={`${ic} text-[#9CB39E]`} /> : <ShieldAlert className={`${ic} text-[#BA8781]`} />,
        verified ? 'System 2 驗證：回答裡的數字、學生、動作都對得上工具結果'
            : 'System 2 驗證：' + checks.filter(c => !c.pass).map(c => `${c.rule}：${c.detail}`).join('；'), 'v']);

    return (
        <div className="mt-2 pt-2 border-t border-[#E8E6E1] text-[12px] font-sans">
            <button type="button" onClick={() => setOpen(o => !o)} className="w-full flex flex-wrap items-center gap-x-1 gap-y-0.5 text-left text-[#8299A8]">
                <span className="font-medium">MCP 流程：</span>
                {chips.map((c, i) => (
                    <Fragment key={i}>
                        {i > 0 && <span className="text-[#B3B0A6]">→</span>}
                        <span title={c.title} className={c.bad ? 'text-[#BA8781]' : c.good ? 'text-[#9CB39E]' : ''}>{c.text}</span>
                    </Fragment>
                ))}
                <span className="ml-auto flex items-center gap-0.5 text-[#B3B0A6]">{open ? '收起' : '看過程'}{open ? <ChevronUp className="w-3 h-3" /> : <ChevronDown className="w-3 h-3" />}</span>
            </button>
            {open && (
                <div className="mt-1.5 space-y-1 text-[#5D5963]/80">
                    {lines.map(([icon, text, k]) => <div key={k} className="flex items-start gap-1.5">{icon}<span className="break-all">{text}</span></div>)}
                </div>
            )}
        </div>
    );
}

// ---------------- 工具清單（tools/list、resources/list、prompts/list 即時查） ----------------
function ToolCatalog() {
    const [caps, setCaps] = useState({});
    const [error, setError] = useState(null);
    useEffect(() => {
        Promise.all(MCP_SERVERS.map(s => listCapabilities(s.id).then(c => [s.id, c])))
            .then(list => setCaps(Object.fromEntries(list)))
            .catch(setError);
    }, []);
    const roleName = { teacher: '老師', student: '學生', parent: '家長' };

    return (
        <div className="flex-1 min-h-0 overflow-auto space-y-4 pb-4">
            <div className="text-sm font-sans text-[#8299A8]">
                下面是 {MCP_SERVERS.length} 個 MCP Server 現在回報的能力（每次打開都即時用 <code className="font-mono">tools/list</code> 查，第 6 週可發現性）。
                誰能用、要不要核准寫在每個工具的 <code className="font-mono">_meta</code>。
            </div>
            <ErrorBox error={error} />
            {MCP_SERVERS.map(s => {
                const c = caps[s.id];
                const planned = PLANNED_TOOLS.filter(t => t.server === s.id);
                return (
                    <div key={s.id} className="morandi-card p-4">
                        <div className="flex flex-wrap items-center gap-2 mb-1">
                            <span className="w-2.5 h-2.5 rounded-full" style={{ backgroundColor: s.color }} />
                            <span className="font-bold text-[#5D5963]">{s.name}</span>
                            <span className="text-sm text-[#8299A8]">{s.zh}</span>
                            <code className="text-[12.5px] font-mono text-[#B3B0A6]">/api/mcp/{s.id}/mcp</code>
                        </div>
                        <div className="text-xs font-sans text-[#B3B0A6] mb-3">{s.purpose}｜給：{s.clients.join('、')}</div>
                        {!c ? <div className="text-xs text-[#B3B0A6] font-sans">讀取中…</div> : (
                            <div className="space-y-1.5">
                                {c.tools.map(t => (
                                    <div key={t.name} className="flex flex-wrap items-center gap-1.5 text-sm font-sans">
                                        <code className="font-mono text-[#5D5963] bg-[#F4F4F1] rounded px-1.5">{t.name}</code>
                                        <span className="text-[#5D5963]/80">{t.description.split('\n')[0]}</span>
                                        {t.annotations.readOnlyHint && <Tag color="#9CB39E">唯讀</Tag>}
                                        {t.requiresApproval && <Tag color="#BA8781">需核准</Tag>}
                                        <Tag color="#8299A8">{t.roles.map(r => roleName[r]).join('/')}</Tag>
                                    </div>
                                ))}
                                {planned.map(t => (
                                    <div key={t.name} className="flex flex-wrap items-center gap-1.5 text-sm font-sans opacity-60">
                                        <code className="font-mono text-[#5D5963] bg-[#F4F4F1] rounded px-1.5">{t.name}</code>
                                        <span className="text-[#5D5963]/80">{t.description}</span><Tag color="#B3B0A6">規劃中</Tag>
                                    </div>
                                ))}
                                {c.resources.map(uri => (
                                    <div key={uri} className="flex flex-wrap items-center gap-1.5 text-sm font-sans">
                                        <Tag color="#E5D298">resource</Tag><code className="font-mono text-xs text-[#5D5963]">{uri}</code>
                                    </div>
                                ))}
                                {c.prompts.map(p => (
                                    <div key={p.name} className="flex flex-wrap items-center gap-1.5 text-sm font-sans">
                                        <Tag color="#A89BB0">prompt</Tag><code className="font-mono text-xs text-[#5D5963]">{p.name}</code>
                                        <span className="text-[#5D5963]/80">{p.description}</span>
                                    </div>
                                ))}
                            </div>
                        )}
                    </div>
                );
            })}
        </div>
    );
}

function Tag({ color, children }) {
    return <span className="text-[12px] font-sans rounded-full px-1.5 py-0.5 border" style={{ color, borderColor: color + '66', backgroundColor: color + '14' }}>{children}</span>;
}

// ---------------- 稽核紀錄：server 端（資料庫）＋ 這個瀏覽器的快取命中 ----------------
function AuditLog() {
    const browserLog = useAuditLog();
    const [logs, setLogs] = useState(null);
    const [error, setError] = useState(null);
    const load = useCallback(() => {
        fetch('/api/agent/audit?limit=200').then(r => r.json()).then(d => { setLogs(d.logs); setError(null); })
            .catch(() => setError({ message: '讀不到稽核紀錄，確認後端有在執行' }));
    }, []);
    useEffect(load, [load]);
    const hits = browserLog.filter(l => l.cacheHit).length;
    const roleName = { teacher: '老師', student: '學生', parent: '家長' };

    return (
        <div className="flex-1 min-h-0 morandi-card p-4 overflow-auto">
            <div className="flex items-start justify-between gap-3 mb-3">
                <div className="text-sm font-sans text-[#8299A8]">
                    每一次 MCP 工具呼叫，server 都會記下：誰、什麼時候、呼叫什麼、有沒有核准、結果、花多久（第 9 週稽核日誌）。
                    老師端、星星助教、家長頁、AI 助理的呼叫都在這裡。
                    這個瀏覽器有 {hits} 次讀取用了快取，沒有送到 server（第 10 週快取）。
                </div>
                <Btn variant="ghost" className="!py-1.5 text-xs flex-shrink-0" onClick={load}><RefreshCw className="w-3.5 h-3.5" />重新整理</Btn>
            </div>
            <ErrorBox error={error} />
            {logs && logs.length === 0 && <div className="text-sm text-[#B3B0A6] font-sans">還沒有紀錄，到其他頁面操作看看。</div>}
            {logs?.length > 0 && (
                <table className="w-full text-xs font-mono">
                    <thead>
                        <tr className="text-left text-[#8299A8] border-b border-[#E8E6E1]">
                            <th className="py-1.5">時間</th><th>誰</th><th>工具</th><th>結果</th><th>ms</th>
                        </tr>
                    </thead>
                    <tbody>
                        {logs.map(l => (
                            <tr key={l.id} className="border-b border-[#F4F4F1] text-[#5D5963] align-top">
                                <td className="py-1.5 whitespace-nowrap">{new Date(l.at).toLocaleTimeString('zh-TW', { hour12: false })}</td>
                                <td className="whitespace-nowrap">{roleName[l.role] || '?'} {l.actor}</td>
                                <td className="break-all">{l.server}/{l.tool}</td>
                                <td>
                                    {l.ok ? <span className="text-[#9CB39E]">ok{l.approved ? ' ✔核准' : ''}</span>
                                        : <span className="text-[#BA8781]">{l.code} {l.detail}</span>}
                                    {l.ok && l.detail && <div className="text-[12px] text-[#B3B0A6] font-sans">意圖：{l.detail}</div>}
                                </td>
                                <td>{l.ms}</td>
                            </tr>
                        ))}
                    </tbody>
                </table>
            )}
        </div>
    );
}
