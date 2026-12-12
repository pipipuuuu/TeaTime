// ======================================================================
// 檔案：teatime-frontend/src/views/teacher/StudentsView.jsx
// 這是什麼：「學生管理」頁。左邊學生名單（可以篩年級、科目），右邊一位學生的詳細資料卡片：
//   基本資料、課表（可新增課程、開始上課）、上課紀錄、課後作業、學生想問的問題、學習進度＋AI 成效分析
// 用到的 MCP 工具：
//   records/list_students、get_student_profile、get_student_performance、invite_student、list_class_history、list_student_questions
//   calendar/list_classes、create_class（要核准）；questions/recommend_practice
// 對應課程（PPT）：
//   【第 9 週 P20–P22】老師只看得到自己教的學生和科目
//   【第 6 週 P25】成效卡片會顯示 confidence（資料少時提醒）
//   【第 11 週 P41】AI 成效分析：交給後端 AI 助理（Orchestrator）用 MCP 工具讀資料再回答
// ======================================================================
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { TrendingUp, TrendingDown, Minus, MessageCircle, Search, Info, ArrowLeft, ChevronRight, UserPlus, X, Copy, Check, Mail, Plus, Sparkles, MapPin, CalendarDays, ClipboardList, History, Clock, NotebookPen, BookOpen, Send, CalendarX } from 'lucide-react';
import { cancelClass, canCancel, classIsOver } from './cancelClass.js';
import { callTool, refreshServer, getActor } from '../../mcp/client.js';
import { useTool } from '../../mcp/useTool.js';
import { STAR_TUTOR_URL } from '../LoginView.jsx';
import { PageHeader, ToolBadge, Loading, ErrorBox, Btn, ScoreBar, ApprovalDialog, fmtDate, fmtTime, JoinButton, useNow } from './ui.jsx';
import NewClassForm from './NewClassForm.jsx';
import ExamScoresCard from './ExamScoresCard.jsx';
import ClassPrepDialog from './ClassPrepDialog.jsx';
import { MaterialService } from '../../../services/api.js';
import { coreSubject } from '../../subjects.js';
import { HomeworkPublish, HomeworkHistory, HomeworkEdit } from './HomeworkPanel.jsx';
import HomeworkReport from './HomeworkReport.jsx';
import WeakPractice from './WeakPractice.jsx';
import { useAssignments, submissionOf, statusOf, STATUS } from '../../homework/store.js';
import { draftsOf, deleteDraft, DRAFT_STATUS, DRAFTS_EVENT } from '../../homework/drafts.js';
import { friendlyError } from '../../errors.js';
import { confirmDialog } from '../../../components/ConfirmDialog.jsx';

const TREND = {
    up: { icon: TrendingUp, text: '進步中', color: '#9CB39E' },
    down: { icon: TrendingDown, text: '退步', color: '#BA8781' },
    flat: { icon: Minus, text: '持平', color: '#8299A8' },
    unknown: { icon: Minus, text: '資料不足', color: '#B3B0A6' },
};

const AVATAR_COLORS = ['#8299A8', '#BA8781', '#9CB39E', '#A89BB0', '#C9A96E'];
const LINK_BADGE = {
    pending: { text: '等待學生接受', cls: 'bg-[#E5D298]/40 text-[#9A8540]' },
    declined: { text: '學生婉拒了', cls: 'bg-[#BA8781]/15 text-[#BA8781]' },
};
const SUBJECTS = ['數學', '國文', '英文', '社會', '自然'];
const FILTER_GRADES = ['國一', '國二', '國三'];
const FILTER_SUBJECTS = [['國', '國文'], ['英', '英文'], ['數', '數學'], ['社', '社會'], ['自', '自然']];

function FilterChip({ label, title, active, disabled, onClick }) {
    return (
        <button type="button" onClick={onClick} disabled={disabled} title={disabled ? `目前沒有${title || label}的學生` : title || label}
                aria-pressed={active}
                className={`min-w-[2.5rem] px-3 py-1.5 rounded-full text-sm font-sans border transition-colors ${
                    active ? 'bg-[#8299A8] border-[#8299A8] text-white'
                        : disabled ? 'border-[#E8E6E1] text-[#D5D2CA] bg-white cursor-not-allowed'
                        : 'border-[#B3B0A6] text-[#5D5963] bg-white hover:bg-[#F4F4F1]'}`}>
            {label}
        </button>
    );
}

// 給家長的說明：家教老師通常先和家長談上課，順便請家長幫孩子下載星星助教、接受邀請
function parentGuide(invite) {
    const url = new URL(STAR_TUTOR_URL, window.location.origin).href;
    return `${invite.parentName || '家長'}您好，我是${invite.teacherName}。${invite.studentName || '孩子'}之後的課後作業和上課都會用「星星助教」：\n` +
        `1. 用手機打開 ${url} ，選「加到主畫面」安裝\n` +
        `2. 用 Google 帳號「${invite.to}」登入，第一次登入時填寫姓名、年級和學校\n` +
        `3. 打開右上角的信箱，接受我的課程邀請\n` +
        `接受後就能看到上課時間、寫作業，上課時按「加入視訊」就可以了。謝謝！`;
}

// 上方搜尋，下方每位學生一張卡片；點卡片才進入學生資料
// ---- 主畫面：學生名單＋右邊詳細資料 ----
// 家長 LINE 綁定：產生 6 位數綁定碼，老師把說明文字傳給家長；家長加官方帳號、輸入綁定碼就綁好了（webhook 在後端 routers/line.py）
function LineBind({ s }) {
    const [res, setRes] = useState(null);
    const [state, setState] = useState({ busy: false, error: '', copied: false });
    const make = async () => {
        setState({ busy: true, error: '', copied: false });
        try {
            setRes(await callTool('notify', 'create_line_bind_code', { student_id: s.id }));
            setState({ busy: false, error: '', copied: false });
        } catch (e) {
            setState({ busy: false, error: friendlyError(e, '產生失敗，請再試一次'), copied: false });
        }
    };
    const copy = async () => {
        await navigator.clipboard.writeText(res.guide);
        setState(st => ({ ...st, copied: true }));
    };
    return (
        <div className="grid grid-cols-[4rem_1fr] gap-2 items-start text-sm font-sans">
            <span className="text-[#8299A8] pt-1.5">LINE</span>
            <div className="space-y-2">
                <Btn variant="ghost" className="!py-1 !px-2.5 text-xs" onClick={make} disabled={state.busy}>
                    <MessageCircle className="w-3.5 h-3.5" />{state.busy ? '產生中…' : res ? '重新產生綁定碼' : s.parent.lineReal ? '重新綁定家長 LINE' : '產生 LINE 綁定碼'}
                </Btn>
                {state.error && <div className="text-xs text-[#BA8781]">{state.error}</div>}
                {res && (
                    <div className="rounded-lg bg-[#F4F4F1] p-3 space-y-2">
                        <div className="text-xs text-[#8299A8]">綁定碼（7 天內有效）</div>
                        <div className="text-2xl font-bold tracking-[0.3em] text-[#5D5963]">{res.code}</div>
                        <pre className="whitespace-pre-wrap text-xs text-[#5D5963] font-sans">{res.guide}</pre>
                        <Btn variant="ghost" className="!py-1 !px-2.5 text-xs" onClick={copy}>
                            {state.copied ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}{state.copied ? '已複製' : '複製給家長'}
                        </Btn>
                        {!res.lineConfigured && <div className="text-[11px] text-[#9A6B2F]">LINE 通知還沒開放，家長綁好前訊息不會真的送出。</div>}
                    </div>
                )}
            </div>
        </div>
    );
}

const notYet = (s) => (s.link === 'pending' ? 2 : s.link === 'declined' ? 1 : 0);

export default function StudentsView({ initialSelected = null, onStartClass, onDraftReport, teacherName = '老師' }) {
    const list = useTool('records', 'list_students', {});
    const [selected, setSelected] = useState(initialSelected);
    const [q, setQ] = useState('');
    const [adding, setAdding] = useState(false);

    // 學生可能剛在星星助教按了「接受」：切回這個視窗時重新讀一次名單（不用快取）
    const { reload } = list;
    useEffect(() => {
        const onFocus = () => { refreshServer('records'); reload(); };
        window.addEventListener('focus', onFocus);
        return () => window.removeEventListener('focus', onFocus);
    }, [reload]);

    // 固定的篩選按鈕：年級、科目（沒有這個年級／科目的學生時按鈕變淡、不能按），再加上姓名／學校搜尋
    const [grade, setGrade] = useState(null);
    const [subject, setSubject] = useState(null);
    const all = list.data?.students || [];
    const keyword = q.trim();
    const students = useMemo(() => all.filter(s =>
        (!grade || s.grade === grade) &&
        (!subject || s.subjects.includes(subject)) &&
        (!keyword || [s.name, s.school].some(v => v?.includes(keyword))))
        // 還沒接受邀請的排最前面（等待中 → 婉拒）；接受後就回到原本的順序（sort 是穩定的，其他人順序不變）
        .sort((a, b) => notYet(b) - notYet(a)), [all, grade, subject, keyword]);
    const hasGrade = (g) => all.some(s => s.grade === g);
    const hasSubject = (sub) => all.some(s => s.subjects.includes(sub));

    if (selected) {
        return (
            <div className="max-w-6xl mx-auto">
                <button onClick={() => setSelected(null)} className="flex items-center gap-1 text-sm font-sans text-[#8299A8] hover:text-[#5D5963] mb-4">
                    <ArrowLeft className="w-4 h-4" />回到學生列表
                </button>
                <StudentDetail key={selected} studentId={selected} onStartClass={onStartClass} onDraftReport={onDraftReport}
                               onInviteCancelled={() => { setSelected(null); refreshServer('records'); reload(); }} />
            </div>
        );
    }

    return (
        <div className="max-w-6xl mx-auto">
            <PageHeader title="管理學生" desc="學生資料、學習成效，從這裡直接開始上課">
                <Btn onClick={() => setAdding(true)}><UserPlus className="w-4 h-4" />新增學生</Btn>
            </PageHeader>
            <div className="flex flex-wrap items-center gap-2 mb-3">
                {FILTER_GRADES.map(g => (
                    <FilterChip key={g} label={g} active={grade === g} disabled={!hasGrade(g)} onClick={() => setGrade(grade === g ? null : g)} />
                ))}
                <span className="w-px h-5 bg-[#E8E6E1] mx-1" />
                {FILTER_SUBJECTS.map(([short, full]) => (
                    <FilterChip key={full} label={short} title={full} active={subject === full} disabled={!hasSubject(full)} onClick={() => setSubject(subject === full ? null : full)} />
                ))}
                {(grade || subject) && (
                    <button onClick={() => { setGrade(null); setSubject(null); }} className="text-xs font-sans text-[#8299A8] hover:underline ml-1">清除篩選</button>
                )}
            </div>
            <div className="relative mb-4">
                <Search className="w-4 h-4 absolute left-3 top-3 text-[#B3B0A6]" />
                <input value={q} onChange={e => setQ(e.target.value)} placeholder="搜尋姓名或學校"
                       className="w-full bg-white border border-[#E8E6E1] rounded-xl pl-9 pr-3 py-2.5 text-sm font-sans focus:outline-none focus:border-[#8299A8]" />
            </div>
            <ErrorBox error={list.error} />
            {list.loading && !list.data ? <Loading /> : (
                <>
                    {students.length === 0 && <div className="text-sm font-sans text-[#B3B0A6] py-8 text-center">找不到符合條件的學生</div>}
                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                        {students.map((s, i) => (
                            <button key={s.id} onClick={() => setSelected(s.id)}
                                    className="morandi-card p-4 text-left flex items-center gap-3 hover:shadow-md hover:-translate-y-0.5 transition-all">
                                <span className="w-11 h-11 rounded-full flex items-center justify-center text-white font-bold flex-shrink-0"
                                      style={{ backgroundColor: AVATAR_COLORS[i % AVATAR_COLORS.length] }}>{s.name.includes('@') ? s.name[0].toUpperCase() : s.name.slice(-1)}</span>
                                <span className="flex-1 min-w-0">
                                    <span className="flex items-center gap-1.5 flex-wrap">
                                        <span className="font-bold text-[#5D5963]">{s.name}</span>
                                        {LINK_BADGE[s.link] && <span className={`text-[11px] font-sans rounded-full px-2 py-0.5 ${LINK_BADGE[s.link].cls}`}>{LINK_BADGE[s.link].text}</span>}
                                    </span>
                                    <span className="block text-xs font-sans text-[#8299A8] truncate">
                                        {s.link === 'accepted' ? `${s.grade || ''}${s.school ? `${s.grade ? '・' : ''}${s.school}` : ''}` : '學生接受邀請後，才會顯示姓名、年級、學校'}
                                    </span>
                                    <span className="flex flex-wrap gap-1 mt-1.5">
                                        {s.subjects.map(sub => <span key={sub} className="text-[11px] font-sans bg-[#F4F4F1] text-[#5D5963] rounded-full px-2 py-0.5">{sub}</span>)}
                                    </span>
                                </span>
                                <ChevronRight className="w-4 h-4 text-[#B3B0A6] flex-shrink-0" />
                            </button>
                        ))}
                    </div>
                </>
            )}
            <div className="mt-3"><ToolBadge server="records" tool="list_students" /></div>
            {adding && <AddStudent teacherName={teacherName} onClose={() => setAdding(false)} onInvited={reload} />}
        </div>
    );
}

// 新增學生：填資料後寄邀請到學生的星星助教信箱；送出後給一段可以直接傳給家長的說明
// 新增學生：輸入學生的 Gmail 寄邀請（records/invite_student）
function AddStudent({ teacherName, onClose, onInvited }) {
    // 姓名、年級、學校不用填：用學生自己在星星助教填的資料
    // 科目不預設：老師自己選這位學生上哪幾科（沒選會提醒）
    const [f, setF] = useState({ student_account: '', subjects: [], parent_name: '' });
    const [error, setError] = useState(null);
    const [sending, setSending] = useState(false);
    const [invite, setInvite] = useState(null);
    const set = (k) => (e) => setF({ ...f, [k]: e.target.value });
    const toggleSubject = (sub) => setF({ ...f, subjects: f.subjects.includes(sub) ? f.subjects.filter(x => x !== sub) : [...f.subjects, sub] });

    const submit = async (e) => {
        e.preventDefault();
        if (!f.student_account.trim()) { setError({ message: '請填寫學生的 Gmail' }); return; }
        if (!f.subjects.length) { setError({ message: '請至少選一個上課科目' }); return; }
        setSending(true); setError(null);
        try {
            const r = await callTool('records', 'invite_student', f);
            setInvite(r.invite);
            onInvited();
        } catch (err) { setError(err); }
        finally { setSending(false); }
    };

    const input = 'w-full border border-[#B3B0A6] rounded-lg px-3 py-2 font-sans text-sm focus:outline-none focus:border-[#8299A8]';
    return (
        <div className="fixed inset-0 z-40 bg-black/30 flex items-center justify-center p-4" onClick={onClose}>
            <div className="morandi-card w-full max-w-md p-5 max-h-[90vh] overflow-auto" onClick={e => e.stopPropagation()}>
                <div className="flex items-start justify-between mb-4">
                    <div className="font-bold text-[#5D5963]">{invite ? '邀請已送出' : '新增學生'}</div>
                    <button onClick={onClose} aria-label="關閉" className="text-[#B3B0A6] hover:text-[#5D5963]"><X className="w-4 h-4" /></button>
                </div>
                {invite ? <InviteSent invite={invite} onClose={onClose} /> : (
                    <form className="space-y-3" onSubmit={submit}>
                        <label className="block text-xs font-sans text-[#8299A8]">學生的 Gmail（學生用這個 Google 帳號登入星星助教）
                            <input className={input} type="email" autoFocus value={f.student_account} onChange={set('student_account')} placeholder="例如：xiaohua@gmail.com" />
                        </label>
                        <div className="text-xs font-sans text-[#8299A8]">上課科目（可以選好幾科）
                            <div className="flex flex-wrap gap-1.5 mt-1">
                                {SUBJECTS.map(sub => (
                                    <button type="button" key={sub} onClick={() => toggleSubject(sub)}
                                            className={`px-3 py-1 rounded-full text-xs border ${f.subjects.includes(sub) ? 'bg-[#8299A8] border-[#8299A8] text-white' : 'border-[#B3B0A6] text-[#5D5963]'}`}>{sub}</button>
                                ))}
                            </div>
                        </div>
                        <label className="block text-xs font-sans text-[#8299A8]">家長稱呼（可不填）<input className={input} value={f.parent_name} onChange={set('parent_name')} placeholder="例如：吳媽媽" /></label>
                        <p className="text-[11px] font-sans text-[#B3B0A6] flex items-start gap-1">
                            <Mail className="w-3.5 h-3.5 flex-shrink-0 mt-px" />
                            邀請會寄到學生的星星助教信箱：「嗨～我是{teacherName}！請加入我的課程」。學生按「接受」後，兩邊才會連在一起。
                            姓名、年級、學校不用填，會用學生第一次登入星星助教時自己填的資料；學生還沒登入過的話，名單上會先顯示 Gmail。
                        </p>
                        <ErrorBox error={error} />
                        <div className="flex justify-end gap-2 pt-1">
                            <Btn type="button" variant="ghost" onClick={onClose}>取消</Btn>
                            <Btn type="submit" disabled={sending}><Mail className="w-4 h-4" />{sending ? '送出中…' : '寄出邀請'}</Btn>
                        </div>
                        <ToolBadge server="records" tool="invite_student" />
                    </form>
                )}
            </div>
        </div>
    );
}

function InviteSent({ invite, onClose }) {
    return (
        <div className="space-y-3">
            <p className="text-sm font-sans text-[#5D5963]">
                已寄到「{invite.to}」的星星助教信箱。和家長談上課時，可以把下面這段傳給家長，請他們幫孩子下載星星助教並接受邀請：
            </p>
            <GuideBox invite={invite} />
            <div className="flex justify-end"><Btn onClick={onClose}>完成</Btn></div>
        </div>
    );
}

function GuideBox({ invite }) {
    const [copied, setCopied] = useState(false);
    const text = parentGuide(invite);
    const copy = async () => {
        try { await navigator.clipboard.writeText(text); setCopied(true); setTimeout(() => setCopied(false), 2000); }
        catch { /* 瀏覽器不允許複製時，老師可以自己選取文字 */ }
    };
    return (
        <div>
            <pre className="whitespace-pre-wrap text-xs font-sans bg-[#F4F4F1] rounded-lg p-3 text-[#5D5963]">{text}</pre>
            <div className="flex justify-end mt-2">
                <Btn variant="ghost" className="!py-1.5 text-xs" onClick={copy}>{copied ? <><Check className="w-3.5 h-3.5" />已複製</> : <><Copy className="w-3.5 h-3.5" />複製給家長</>}</Btn>
            </div>
        </div>
    );
}

// 學生資料：第一排個人資料、排課；第二排 AI 分析、課後作業；最下面學習進度
// 一位學生的所有卡片
function StudentDetail({ studentId, onStartClass, onDraftReport, onInviteCancelled }) {
    // 還沒接受邀請的學生只有邀請 ID（inv 開頭），還沒有成績和課表
    const linked = !studentId.startsWith('inv');
    const profile = useTool('records', 'get_student_profile', { student_id: studentId });
    const s = profile.data?.student;
    const [cancel, setCancel] = useState({ busy: false, error: null });

    // 寄錯了：收回邀請（records/cancel_invite），學生的信箱也會看不到
    const cancelInvite = async () => {
        const what = s.link === 'declined' ? '把這筆婉拒的邀請從名單移除' : `收回寄給「${s.invite.to}」的邀請`;
        if (!(await confirmDialog(`確定要${what}嗎？`, { detail: '之後想再邀請，重新按「新增學生」就可以。', okText: '確定' }))) return;
        setCancel({ busy: true, error: null });
        try {
            await callTool('records', 'cancel_invite', { invite_id: s.invite.id });
            onInviteCancelled?.();
        } catch (e) {
            setCancel({ busy: false, error: e });
        }
    };

    if (profile.loading && !s) return <div className="morandi-card p-6"><Loading /></div>;
    if (profile.error) return <div className="morandi-card p-6"><ErrorBox error={profile.error} /></div>;

    return (
        <div className="space-y-4">
            {s.invite && s.link !== 'accepted' && (
                <div className="morandi-card p-5 border-l-4 border-[#E5D298]">
                    <div className="font-bold text-[#5D5963] mb-1">
                        {s.link === 'declined' ? `${s.name} 婉拒了邀請` : `邀請已寄到「${s.invite.to}」，等 ${s.name} 在星星助教接受`}
                    </div>
                    <p className="text-sm font-sans text-[#8299A8] mb-3">
                        {s.link === 'declined' ? '可以先和家長確認，再重新新增一次。' : '還沒收到的話，把這段傳給家長，請他們幫孩子下載星星助教並接受邀請：'}
                    </p>
                    {s.link !== 'declined' && <GuideBox invite={s.invite} />}
                    <ErrorBox error={cancel.error} />
                    <div className="flex items-center justify-between mt-3">
                        <ToolBadge server="records" tool="cancel_invite" />
                        <Btn variant="ghost" className="!py-1.5 text-xs" disabled={cancel.busy} onClick={cancelInvite}>
                            <X className="w-3.5 h-3.5" />{s.link === 'declined' ? '從名單移除' : '寄錯了，收回邀請'}
                        </Btn>
                    </div>
                </div>
            )}
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                <ProfileCard s={s} linked={linked} privacy={profile.data?._meta?.privacy_level} onDraftReport={() => onDraftReport(studentId)}
                             onSaved={() => { refreshServer('records'); profile.reload(); }} />
                <ScheduleCard s={s} linked={linked} onStartClass={onStartClass} />
            </div>
            {linked && <ParentChatCard s={s} />}
            {linked ? (
                <>
                    <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                        <HomeworkCard s={s} />
                        <StudentMessagesCard s={s} />
                    </div>
                    <ProgressCard s={s} studentId={studentId} />
                    <ExamScoresCard s={s} />
                </>
            ) : (
                <div className="morandi-card p-5 text-sm font-sans text-[#B3B0A6] text-center">學生接受邀請後，這裡會出現 AI 分析和學習進度。</div>
            )}
        </div>
    );
}

// 卡片：和家長的 LINE 訊息（家長傳來的＋老師傳的）。打開就標成已讀；回覆要核准，真的綁 LINE 的家長每則用掉 1 則推播
function ParentChatCard({ s }) {
    const msgs = useTool('notify', 'list_messages', { student_id: s.id });
    const [text, setText] = useState('');
    const [approval, setApproval] = useState(null);
    const [state, setState] = useState({ busy: false, error: null });
    const list = (msgs.data?.messages || []).slice(-30);
    const unread = list.filter(m => m.fromParent && !m.read).length;
    const reload = msgs.reload;
    // 家長的新訊息：每分鐘看一次
    useEffect(() => { const t = setInterval(reload, 60e3); return () => clearInterval(t); }, [reload]);
    useEffect(() => {
        if (!unread) return;
        callTool('notify', 'mark_parent_messages_read', { student_id: s.id })
            .then(() => window.dispatchEvent(new Event('teatime:parent-read'))).catch(() => {});
    }, [unread, s.id]);
    const send = async () => {
        const t = approval.args.text;
        setApproval(null); setState({ busy: true, error: null });
        try {
            await callTool('notify', 'send_line_message', { student_id: s.id, text: t }, { approved: true });
            setText(''); reload(); setState({ busy: false, error: null });
        } catch (e) { setState({ busy: false, error: e }); }
    };
    const canSend = s.parent.lineLinked;
    return (
        <div className="morandi-card p-5">
            <CardTitle right={unread > 0 && <span className="text-xs font-sans rounded-full bg-[#BA8781] text-white px-2 py-0.5">{unread} 則新訊息</span>}>
                {s.parent.name}的 LINE 訊息
            </CardTitle>
            {msgs.loading && !msgs.data ? <Loading /> : (
                <div className="space-y-2 max-h-80 overflow-auto pr-1">
                    {list.length === 0 && <div className="text-sm font-sans text-[#B3B0A6] text-center py-3">還沒有訊息。家長綁定 LINE 後傳給官方帳號的訊息會出現在這裡。</div>}
                    {list.map(m => (
                        <div key={m.id} className={`flex ${m.fromParent ? 'justify-start' : 'justify-end'}`}>
                            <div className={`max-w-[80%] rounded-2xl px-3 py-2 text-sm font-sans ${m.fromParent ? 'bg-[#F4F4F1] text-[#5D5963]' : 'bg-[#8299A8] text-white'}`}>
                                <div className="whitespace-pre-wrap">{m.text}</div>
                                <div className={`text-[10px] mt-1 ${m.fromParent ? 'text-[#B3B0A6]' : 'text-white/70'}`}>
                                    {fmtDate(m.at)} {fmtTime(m.at)}{m.kind === 'payment' ? '・繳費提醒' : m.kind === 'class_report' ? '・課堂回報' : ''}{m.channel === 'LINE(mock)' ? '・示範（沒有真的傳）' : ''}
                                </div>
                            </div>
                        </div>
                    ))}
                </div>
            )}
            <ErrorBox error={msgs.error || state.error} />
            {canSend ? (
                <form className="mt-3 space-y-1.5" onSubmit={e => { e.preventDefault(); if (text.trim()) setApproval({
                    server: 'notify', tool: 'send_line_message', args: { student_id: s.id, text: text.trim() },
                    summary: `用 LINE 回覆${s.parent.name}，要送出嗎？` + (s.parent.lineReal ? '（會用掉 1 則推播，每月免費 200 則）' : ''), preview: text.trim() }); }}>
                    <div className="flex gap-2">
                        <textarea value={text} onChange={e => setText(e.target.value)} rows={2} maxLength={2000} placeholder={`回覆${s.parent.name}…`}
                                  className="flex-1 border border-[#B3B0A6] rounded-lg px-3 py-2 text-sm font-sans resize-none focus:outline-none focus:border-[#8299A8]" />
                        <Btn type="submit" disabled={state.busy || !text.trim()}><Send className="w-4 h-4" /></Btn>
                    </div>
                    <div className="text-[11px] font-sans text-[#B3B0A6]">
                        {s.parent.lineReal ? '從這裡回覆會用 LINE 推播傳出，每則算 1 則（每月免費 200 則）；到 LINE 官方帳號的聊天室回覆不算則數。' : '這位家長是示範資料，訊息只存在 TeaTime，不會真的傳出。'}
                    </div>
                </form>
            ) : <div className="mt-3 text-xs font-sans text-[#B3B0A6]">家長還沒綁定 LINE：在上面的學生資料按「產生 LINE 綁定碼」。</div>}
            <div className="mt-2"><ToolBadge server="notify" tool="list_messages" /></div>
            <ApprovalDialog request={approval} onApprove={send} onCancel={() => setApproval(null)} />
        </div>
    );
}

function CardTitle({ children, right }) {
    return (
        <div className="flex items-center justify-between gap-2 mb-3">
            <div className="font-bold text-[#5D5963]">{children}</div>
            {right}
        </div>
    );
}

// 卡片：基本資料、家長
function ProfileCard({ s, linked, privacy, onDraftReport, onSaved }) {
    const row = 'grid grid-cols-[4rem_1fr] gap-2 items-start text-sm font-sans';
    const [edit, setEdit] = useState(false);
    return (
        <div className="morandi-card p-5">
            <CardTitle right={!edit && <Btn variant="ghost" className="!py-1 !px-2.5 text-xs" onClick={() => setEdit(true)}><NotebookPen className="w-3.5 h-3.5" />編輯</Btn>}>學生資料</CardTitle>
            {edit && <EditStudent s={s} onCancel={() => setEdit(false)} onSaved={() => { setEdit(false); onSaved(); }} />}
            <div className="text-2xl font-bold text-[#5D5963] mb-3">{s.name}</div>
            <div className="space-y-2.5">
                <div className={row}><span className="text-[#8299A8]">年級</span><span className="text-[#5D5963]">{s.grade || '—'}</span></div>
                <div className={row}><span className="text-[#8299A8]">學校</span><span className="text-[#5D5963]">{s.school || '—'}</span></div>
                <div className={row}><span className="text-[#8299A8]">科目</span>
                    <span className="flex flex-wrap gap-1">{s.subjects.map(sub => <span key={sub} className="text-xs bg-[#F4F4F1] text-[#5D5963] rounded-full px-2 py-0.5">{sub}</span>)}</span>
                </div>
                <div className={row}><span className="text-[#8299A8] pt-1.5">家長</span>
                    <span className="flex flex-wrap items-center gap-2">
                        <span className="text-[#5D5963]">{s.parent.name}<span className="text-xs text-[#B3B0A6] ml-1">（{s.parent.lineReal ? '已綁定 LINE' : s.parent.lineLinked ? '已綁定 LINE（示範）' : '尚未綁定 LINE'}）</span></span>
                        {linked && <Btn variant="ghost" className="!py-1 !px-2.5 text-xs" onClick={onDraftReport}><MessageCircle className="w-3.5 h-3.5" />家長報告</Btn>}
                    </span>
                </div>
                {linked && <LineBind s={s} />}
            </div>
            {privacy && (
                <div className="mt-4 flex items-center gap-1 text-[11px] font-sans text-[#B3B0A6]">
                    <Info className="w-3 h-3" />這份資料標記為 {privacy}，只給老師看（第 6 週 _meta 範例 3）
                </div>
            )}
        </div>
    );
}

// 編輯：你教這位學生的科目、家長稱呼（records/update_student）。姓名、年級、學校是學生自己在星星助教填的，老師不能改
function EditStudent({ s, onCancel, onSaved }) {
    const [subjects, setSubjects] = useState(s.subjects);
    const [parent, setParent] = useState(s.parent?.name === '家長' ? '' : s.parent?.name || '');
    const [state, setState] = useState({ busy: false, error: null });
    const toggle = (sub) => setSubjects(list => (list.includes(sub) ? list.filter(x => x !== sub) : [...list, sub]));
    const removed = s.subjects.filter(x => !subjects.includes(x));
    const save = async () => {
        if (!subjects.length) return setState({ busy: false, error: { message: '至少要留一個科目' } });
        if (removed.length && !(await confirmDialog(`拿掉「${removed.join('、')}」後，你就看不到這${removed.length > 1 ? '些' : ''}科以前的成績。`, { detail: '資料不會刪，加回來就看得到。', okText: '確定拿掉' }))) return;
        setState({ busy: true, error: null });
        try {
            await callTool('records', 'update_student', { student_id: s.id, subjects, parent_name: parent });
            onSaved();
        } catch (error) { setState({ busy: false, error }); }
    };
    return (
        <div className="rounded-xl border border-[#E8E6E1] bg-[#F4F4F1]/50 p-3 mb-3 space-y-3 text-sm font-sans">
            <div className="text-xs text-[#8299A8]">你教的科目
                <div className="flex flex-wrap gap-1.5 mt-1">
                    {SUBJECTS.map(sub => (
                        <button type="button" key={sub} onClick={() => toggle(sub)}
                                className={`px-3 py-1 rounded-full text-xs border ${subjects.includes(sub) ? 'bg-[#8299A8] border-[#8299A8] text-white' : 'border-[#B3B0A6] text-[#5D5963] bg-white'}`}>{sub}</button>
                    ))}
                </div>
            </div>
            <label className="block text-xs text-[#8299A8]">家長稱呼
                <input value={parent} onChange={e => setParent(e.target.value)} placeholder="例如：吳媽媽"
                       className="w-full border border-[#B3B0A6] rounded-lg px-3 py-1.5 text-sm bg-white focus:outline-none focus:border-[#8299A8]" />
            </label>
            <p className="text-[11px] text-[#B3B0A6]">姓名、年級、學校是學生在星星助教自己填的，要改請學生到星星助教的個人檔案修改。</p>
            <ErrorBox error={state.error} />
            <div className="flex items-center justify-between">
                <ToolBadge server="records" tool="update_student" />
                <span className="flex gap-2">
                    <Btn variant="ghost" className="!py-1.5 text-xs" onClick={onCancel}>取消</Btn>
                    <Btn className="!py-1.5 text-xs" disabled={state.busy} onClick={save}>{state.busy ? '儲存中…' : '儲存'}</Btn>
                </span>
            </div>
        </div>
    );
}

// 排課：列出接下來兩週的課，可以直接上課，也可以幫這位學生新增課程

// 一堂課補上／修改主題、教材、實體課地點（calendar/update_class_info，不改時間、不用核准）
function ClassInfoEditor({ c, noTitle, onCancel, onSaved }) {
    const [title, setTitle] = useState(noTitle ? '' : c.title);
    const [material, setMaterial] = useState(c.noMaterial ? '__none__' : c.materialId ? String(c.materialId) : '');
    const [location, setLocation] = useState(c.location || '');
    const [materials, setMaterials] = useState([]);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState(null);
    useEffect(() => { MaterialService.listMaterials().then(setMaterials).catch(() => setMaterials([])); }, []);
    const mats = materials.filter(m => coreSubject(m.subject) === coreSubject(c.subject));
    const save = async () => {
        setBusy(true); setError(null);
        try {
            await callTool('calendar', 'update_class_info', {
                class_ids: [c.id],
                ...(title.trim() && { title: title.trim() }),
                ...(c.mode === 'offline' && location.trim() && { location: location.trim() }),
                ...(material === '__none__' ? { no_material: true } : material && { material_id: material }),
            });
            onSaved();
        } catch (e) { setError(e); setBusy(false); }
    };
    const input = 'border border-[#B3B0A6] rounded-lg px-2.5 py-1.5 text-sm font-sans focus:outline-none focus:border-[#8299A8] bg-white w-full';
    return (
        <div className="mt-2 space-y-1.5 rounded-lg bg-[#F4F4F1] p-2.5">
            <input className={input} value={title} maxLength={100} placeholder={`主題，例如：一元一次方程式（沒填就顯示「${c.subject}」）`} onChange={e => setTitle(e.target.value)} />
            <select className={input} value={material} onChange={e => setMaterial(e.target.value)}>
                <option value="">教材：先不選（當天會提醒你）</option>
                <option value="__none__">不用教材（螢幕分享／口頭講解）</option>
                {mats.map(m => <option key={m.id} value={String(m.id)}>{m.filename}{m.grade ? `［${m.grade}］` : ''}</option>)}
            </select>
            {c.mode === 'offline' && <input className={input} value={location} maxLength={200} placeholder="上課地點" onChange={e => setLocation(e.target.value)} />}
            <ErrorBox error={error} />
            <div className="flex justify-end gap-2">
                <Btn variant="ghost" className="!py-1 text-xs" disabled={busy} onClick={onCancel}>取消</Btn>
                <Btn className="!py-1 text-xs" disabled={busy || (!title.trim() && !material && !(c.mode === 'offline' && location.trim()))} onClick={save}>
                    <Check className="w-3.5 h-3.5" />{busy ? '儲存中…' : '儲存'}</Btn>
            </div>
        </div>
    );
}

// 卡片：接下來的課、新增課程（calendar/create_class，要核准）
function ScheduleCard({ s, linked, onStartClass }) {
    // 從 4 小時前開始查，正在上的課也會列出來（已經結束的不列）
    // 預設列兩週；「之後全部」列一年內排好的課（一次排了好幾個月的，可以在這裡逐堂補主題、教材）
    const [all, setAll] = useState(false);
    const range = useMemo(() => ({ date_from: new Date(Date.now() - 4 * 3600_000).toISOString(), date_to: new Date(Date.now() + (all ? 366 : 14) * 86400_000).toISOString(), student_id: s.id }), [s.id, all]);
    const now = useNow();
    const upcoming = useTool('calendar', 'list_classes', linked ? range : null);
    const [editing, setEditing] = useState(null); // 正在補主題／教材的那堂課 id
    const [form, setForm] = useState(false);
    const [notice, setNotice] = useState(null);
    const [history, setHistory] = useState(false);
    const [formError, setFormError] = useState(null);
    const [prepFor, setPrepFor] = useState(null); // 正在備課的那堂課
    const [sameDay, setSameDay] = useState(null); // server 說那天已經有課（表單沒查到的，例如兩週後）：再問老師一次

    const create = async (args) => {
        setSameDay(null); setFormError(null);
        try {
            // 表單上已經提醒過 Google 日曆撞時間，老師還是按了送出，所以帶 allow_google_busy
            await callTool('calendar', 'create_class', { ...args, allow_google_busy: true }, { approved: true });
            setNotice({ ok: true, text: '已新增課程，學生的星星助教會收到新課程通知' });
            setForm(false);
            upcoming.reload();
        } catch (e) {
            if (e.code === -32011) setSameDay({ args, message: friendlyError(e) }); // 同一天已經有課 → 問要不要還是加
            else setFormError(e); // 其他錯誤顯示在表單裡，老師改完可以直接再送
        }
    };

    const classes = (upcoming.data?.classes || []).filter(c => !classIsOver(c, now)); // 按過「下課」的課也不列
    return (
        <div className="morandi-card p-5">
            <CardTitle right={linked && (
                <span className="flex gap-2">
                    <Btn variant="ghost" className="!py-1.5 text-xs" onClick={() => setHistory(true)}><History className="w-3.5 h-3.5" />上過的課</Btn>
                    <Btn className="!py-1.5 text-xs" onClick={() => { setNotice(null); setForm(true); }}><Plus className="w-3.5 h-3.5" />新增課程</Btn>
                </span>
            )}>
                排課
            </CardTitle>
            {!linked ? <div className="text-sm font-sans text-[#B3B0A6]">學生接受邀請後才能排課。</div> : (
                <>
                    {notice && (notice.error ? <ErrorBox error={notice.error} /> :
                        <div className="text-sm font-sans rounded-lg px-3 py-2 mb-3 bg-[#9CB39E]/10 border border-[#9CB39E]/40 text-[#5D5963]">{notice.text}</div>)}
                    <ErrorBox error={upcoming.error} />
                    <div className="flex gap-1.5 mb-2">
                        {[[false, '兩週內'], [true, '之後全部（一年內）']].map(([v, t]) => (
                            <button key={t} type="button" onClick={() => { setAll(v); setEditing(null); }}
                                    className={`text-xs font-sans rounded-full px-3 py-1 border ${all === v ? 'bg-[#8299A8] border-[#8299A8] text-white' : 'border-[#B3B0A6] text-[#5D5963] hover:bg-[#F4F4F1]'}`}>{t}</button>
                        ))}
                        {classes.length > 0 && <span className="text-xs font-sans text-[#8299A8] self-center">共 {classes.length} 堂</span>}
                    </div>
                    {upcoming.loading && !upcoming.data ? <Loading /> : classes.length === 0 ? (
                        <div className="text-sm font-sans text-[#B3B0A6] py-4 text-center">{all ? '一年內沒有排課' : '兩週內沒有排課'}</div>
                    ) : (
                        <ScrollTwo>
                            {classes.map(c => {
                                // 主題沒填時後端回傳的 title 就是科目名稱
                                const noTitle = !c.title || c.title === c.subject;
                                const noMat = !c.materialId && !c.noMaterial;
                                return (
                                <li key={c.id} className="rounded-lg border border-[#E8E6E1] px-3 py-2">
                                    <div className="flex items-center gap-3">
                                        <CalendarDays className="w-4 h-4 text-[#8299A8] flex-shrink-0" />
                                        <span className="flex-1 min-w-0 text-sm font-sans">
                                            <span className="block text-[#5D5963] font-medium">{fmtDate(c.start)} {fmtTime(c.start)}–{fmtTime(c.end)}</span>
                                            <span className="block text-xs text-[#8299A8] truncate">{[c.subject, !noTitle && c.title, c.mode === 'online' ? '線上' : `實體${c.location ? `（${c.location}）` : ''}`,
                                                c.materialTitle && `教材：${c.materialTitle}`, c.noMaterial && '不用教材'].filter(Boolean).join('・')}</span>
                                            {(noTitle || noMat) && (
                                                <span className="flex gap-1 mt-0.5">
                                                    {noTitle && <span className="text-[10px] rounded-full px-1.5 bg-[#BA8781]/10 text-[#BA8781]">主題未填</span>}
                                                    {noMat && <span className="text-[10px] rounded-full px-1.5 bg-[#F4F4F1] text-[#B3B0A6]">教材未選</span>}
                                                </span>
                                            )}
                                        </span>
                                        {c.mode === 'online' && (
                                            <button type="button" onClick={() => setPrepFor({ ...c, studentName: s.name })} title="上課前寫好教學重點、選這堂課的考卷"
                                                className={`flex-shrink-0 inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs font-sans border ${c.prepItems || c.prepPoints ? 'border-[#9CB39E] text-[#6E8B71] bg-[#9CB39E]/10' : 'border-[#B3B0A6] text-[#5D5963] hover:bg-[#F4F4F1]'}`}>
                                                <ClipboardList className="w-3.5 h-3.5" />{c.prepItems || c.prepPoints ? `已備課${c.prepPoints ? `・${c.prepPoints} 個重點` : ''}${c.prepItems ? `・${c.prepItems} 題` : ''}` : '備課'}
                                            </button>
                                        )}
                                        <button type="button" onClick={() => setEditing(editing === c.id ? null : c.id)} title="填主題、教材" aria-label="填主題、教材"
                                                className="text-[#8299A8] hover:text-[#5D5963] flex-shrink-0"><NotebookPen className="w-4 h-4" /></button>
                                        {canCancel(c, now) && (
                                            <button type="button" title="取消這堂課" aria-label="取消這堂課"
                                                    onClick={async () => {
                                                        try {
                                                            if (await cancelClass(c, s.name)) { setNotice({ ok: true, text: `已取消 ${fmtDate(c.start)} ${fmtTime(c.start)} 的課，學生的課表也會拿掉` }); upcoming.reload(); }
                                                        } catch (e) { setNotice({ error: e }); }
                                                    }}
                                                    className="text-[#B3B0A6] hover:text-[#BA8781] flex-shrink-0"><CalendarX className="w-4 h-4" /></button>
                                        )}
                                        {c.mode === 'online'
                                            ? <JoinButton cls={c} now={now} className="!py-1 !px-2.5 text-xs flex-shrink-0" onJoin={() => onStartClass({ studentId: s.id, classId: c.id, materialId: c.materialId, noMaterial: c.noMaterial, subject: c.subject })} />
                                            : <MapPin className="w-4 h-4 text-[#B3B0A6]" />}
                                    </div>
                                    {editing === c.id && <ClassInfoEditor c={c} noTitle={noTitle} onCancel={() => setEditing(null)}
                                                                          onSaved={() => { setEditing(null); upcoming.reload(); }} />}
                                </li>
                                );
                            })}
                        </ScrollTwo>
                    )}
                    <div className="mt-3"><ToolBadge server="calendar" tool="list_classes" /></div>
                </>
            )}
            {form && (
                // 老師自己填表按送出就是同意了，不用再跳核准（核准是給 AI 要動手時用的）
                <NewClassForm student={s} existing={classes} error={formError} onCancel={() => { setForm(false); setFormError(null); }} onSubmit={(args) => create(args)} />
            )}
            {sameDay && (
                <div className="fixed inset-0 z-50 bg-black/30 flex items-center justify-center p-4" onClick={() => setSameDay(null)}>
                    <div className="morandi-card w-full max-w-md p-5 shadow-xl space-y-3" onClick={e => e.stopPropagation()}>
                        <div className="font-bold text-[#5D5963]">這天已經有課了</div>
                        <p className="text-sm font-sans text-[#5D5963]">{sameDay.message}</p>
                        <p className="text-sm font-sans text-[#8299A8]">還是要同一天再加一堂嗎？</p>
                        <div className="flex justify-end gap-2">
                            <Btn variant="ghost" onClick={() => setSameDay(null)}>不要，回去改時間</Btn>
                            <Btn onClick={() => create({ ...sameDay.args, allow_same_day: true })}>確定，再加一堂</Btn>
                        </div>
                    </div>
                </div>
            )}
            {history && <ClassHistory s={s} onClose={() => setHistory(false)} />}
            {prepFor && <ClassPrepDialog cls={prepFor} onClose={() => setPrepFor(null)} onSaved={() => upcoming.reload()} />}
        </div>
    );
}

// 排課清單最多露出 2 堂，其他的捲動看（每堂的高度會隨寬度換行而不同，所以量前兩堂的實際高度）
function ScrollTwo({ children }) {
    const ref = useRef(null);
    const [h, setH] = useState(null);
    useLayoutEffect(() => {
        const ul = ref.current;
        if (!ul) return undefined;
        const measure = () => {
            const li = ul.children;
            setH(li.length > 2 ? li[1].offsetTop + li[1].offsetHeight - li[0].offsetTop + 2 : null);
        };
        measure();
        const ro = new ResizeObserver(measure);
        ro.observe(ul);
        return () => ro.disconnect();
    }, [children]);
    return <ul ref={ref} className="relative space-y-2 overflow-auto pr-1" style={h ? { maxHeight: h } : undefined}>{children}</ul>;
}

// 上過的課：每堂課的時間、實際上了多久，和老師下課時寫的備忘錄
// 上過的課＋老師的備忘錄（records/list_class_history）
function ClassHistory({ s, onClose }) {
    const { data, error, loading } = useTool('records', 'list_class_history', { student_id: s.id, limit: 50 });
    const list = data?.classes || [];
    return (
        <div className="fixed inset-0 z-40 bg-black/30 flex items-center justify-center p-4" onClick={onClose}>
            <div className="morandi-card w-full max-w-lg p-5 max-h-[85vh] flex flex-col" onClick={e => e.stopPropagation()}>
                <div className="flex items-start justify-between mb-4">
                    <div>
                        <div className="font-bold text-[#5D5963]">{s.name} 上過的課</div>
                        {data && <div className="text-xs font-sans text-[#8299A8]">共 {data.total} 堂</div>}
                    </div>
                    <button onClick={onClose} aria-label="關閉" className="text-[#B3B0A6] hover:text-[#5D5963]"><X className="w-4 h-4" /></button>
                </div>
                <div className="flex-1 min-h-0 overflow-auto space-y-2.5">
                    <ErrorBox error={error} />
                    {loading && !data ? <Loading /> : list.length === 0 ? (
                        <div className="text-sm font-sans text-[#B3B0A6] py-8 text-center">還沒有上過課</div>
                    ) : list.map((c, i) => (
                        <div key={(c.classId || '') + i} className="rounded-lg border border-[#E8E6E1] p-3">
                            <div className="flex items-start justify-between gap-2">
                                <div className="min-w-0">
                                    <div className="text-sm font-sans font-medium text-[#5D5963]">{fmtDate(c.start)} {fmtTime(c.start)}–{fmtTime(c.end)}</div>
                                    <div className="text-xs font-sans text-[#8299A8] truncate">{[c.subject, c.title, c.mode === 'offline' ? '實體' : '線上'].filter(Boolean).join('・')}</div>
                                </div>
                                {c.held
                                    ? <span className="flex items-center gap-1 text-[11px] font-sans bg-[#9CB39E]/20 text-[#5E8A62] rounded-full px-2 py-0.5 flex-shrink-0"><Clock className="w-3 h-3" />{c.minutes ? `上了 ${c.minutes} 分鐘` : '上課中'}</span>
                                    : <span className="text-[11px] font-sans bg-[#F4F4F1] text-[#B3B0A6] rounded-full px-2 py-0.5 flex-shrink-0">{c.mode === 'offline' ? '實體課' : '沒有上課紀錄'}</span>}
                            </div>
                            {c.material && (
                                <div className="mt-2 flex items-center gap-1.5 text-xs font-sans text-[#5D5963]">
                                    <BookOpen className="w-3.5 h-3.5 text-[#8299A8] flex-shrink-0" />
                                    <span className="truncate">教材：{c.material.name}</span>
                                    {c.material.source === 'drive' && <span className="text-[10px] rounded-full px-1.5 bg-[#5B7FA6]/10 text-[#5B7FA6] flex-shrink-0">Google 雲端</span>}
                                </div>
                            )}
                            {c.note ? (
                                <div className="mt-2 flex gap-1.5 rounded-lg bg-[#F4F4F1] px-3 py-2 text-sm font-sans text-[#5D5963] whitespace-pre-wrap">
                                    <NotebookPen className="w-3.5 h-3.5 text-[#8299A8] flex-shrink-0 mt-0.5" />{c.note}
                                </div>
                            ) : c.held && <div className="mt-2 text-xs font-sans text-[#B3B0A6]">這堂課沒有寫備忘錄</div>}
                            {c.report && (
                                <div className="mt-2 rounded-lg border border-[#E8E6E1] px-3 py-2 text-xs font-sans text-[#5D5963] space-y-0.5">
                                    <div className="flex flex-wrap gap-1.5">
                                        <span className="text-[#8299A8]">課堂回報</span>
                                        {[c.report.focus, c.report.understanding, c.report.homework && `作業：${c.report.homework}`].filter(Boolean).map(t => (
                                            <span key={t} className="rounded-full bg-[#8299A8]/10 text-[#8299A8] px-1.5">{t}</span>
                                        ))}
                                        {c.report.sentAt && <span className="rounded-full bg-[#06C755]/10 text-[#06A045] px-1.5">已傳給家長</span>}
                                    </div>
                                    {c.report.planned && c.report.planned !== c.report.actual && <div>預定：{c.report.planned}</div>}
                                    {c.report.actual && <div>實際：{c.report.actual}</div>}
                                    {c.report.next && <div>接下來：{c.report.next}</div>}
                                </div>
                            )}
                        </div>
                    ))}
                </div>
                <div className="mt-3"><ToolBadge server="records" tool="list_class_history" /></div>
            </div>
        </div>
    );
}

// AI 分析：交給後端的 AI 助理，它會用 MCP 工具讀這位學生的成績和錯題，再寫成給老師看的分析
async function postJson(url, body) {
    const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).catch(() => null);
    if (!res) throw new Error('連不到伺服器，請稍後再試。');
    const data = await res.json().catch(() => null);
    if (!res.ok) throw new Error(data?.detail || '系統發生問題，請稍後再試。');
    return data;
}

// AI 成效分析：放在「學習進度」卡片裡
// 【第 11 週 P41】AI 成效分析：問後端 AI 助理，它自己決定要呼叫哪些 MCP 工具
function AiAnalysisBlock({ s }) {
    const key = `teatime_ai_analysis_${s.id}`;
    const [result, setResult] = useState(() => { try { return JSON.parse(sessionStorage.getItem(key)); } catch { return null; } });
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState(null);

    const analyze = async () => {
        setBusy(true); setError(null);
        try {
            const r = await postJson('/api/agent/chat', {
                actor: getActor(),
                message: `請分析學生「${s.name}」（student_id：${s.id}）最近的學習成效：整體表現和趨勢、最常錯的觀念、下次上課建議加強什麼。` +
                    '只讀資料，不要傳訊息、不要新增或修改任何資料。用條列、簡短的繁體中文回答。',
            });
            if (r.status === 'error') throw new Error(r.error);
            const out = { text: r.answer || '（AI 沒有回覆內容）', at: new Date().toISOString() };
            setResult(out);
            try { sessionStorage.setItem(key, JSON.stringify(out)); } catch { /* 無痕模式 */ }
        } catch (e) { setError({ message: friendlyError(e) }); }
        finally { setBusy(false); }
    };

    return (
        <div className="rounded-xl bg-gradient-to-br from-[#FFFAF0] to-[#F3F6FF] border border-[#E8E6E1] p-4 mb-5">
            <div className="flex items-center justify-between gap-2 mb-2">
                <div className="flex items-center gap-1.5 text-sm font-bold text-[#5D5963]"><Sparkles className="w-4 h-4 text-[#C9A96E]" />AI 成效分析</div>
                <Btn variant="ghost" className="!py-1.5 text-xs" disabled={busy} onClick={analyze}><Sparkles className="w-3.5 h-3.5" />{busy ? '分析中…' : result ? '重新分析' : '產生分析'}</Btn>
            </div>
            <ErrorBox error={error} />
            {busy && !result ? <Loading text="AI 正在讀取成績和錯題…" /> : result ? (
                <>
                    <div className="text-sm font-sans text-[#5D5963] whitespace-pre-wrap leading-relaxed">{result.text}</div>
                    <div className="text-[11px] font-sans text-[#B3B0A6] mt-3">{new Date(result.at).toLocaleString('zh-TW')} 產生・AI 助理透過 MCP 讀取學習紀錄，僅供參考</div>
                </>
            ) : (
                <div className="text-sm font-sans text-[#B3B0A6] py-4 text-center">按「產生分析」，AI 會整理這位學生的表現和下次上課建議。</div>
            )}
        </div>
    );
}

// 課後作業、學生訊息兩張卡片一樣高（固定高度，內容多就捲動）
const CARD_H = 'h-[19rem]';

// 課後作業：這位學生的作業（存在後端，records/list_assignments；學生在星星助教交卷後，切回這個視窗就會更新）
// 卡片：課後作業
function HomeworkCard({ s }) {
    const [open, setOpen] = useState(null); // { type: 'new' | 'history', draft? }
    const [notice, setNotice] = useState('');
    const [viewing, setViewing] = useState(null); // 「查看成效」打開的那份作業
    const [, refresh] = useState(0);
    const close = () => setOpen(null); // 剛發布的作業：saveAssignment 會通知 useAssignments 重畫
    // 下課後在背景出題的草稿：出好、失敗時都會發 DRAFTS_EVENT，收到就重畫
    useEffect(() => {
        const on = () => refresh(n => n + 1);
        window.addEventListener(DRAFTS_EVENT, on);
        window.addEventListener('storage', on); // 另一個分頁（例如上課頁）改了草稿
        return () => { window.removeEventListener(DRAFTS_EVENT, on); window.removeEventListener('storage', on); };
    }, []);
    const now = Date.now();
    const hw = useAssignments(s.id);
    const list = hw.list.map(a => ({ a, sub: submissionOf(a.id), status: statusOf(a, now) }));
    const drafts = draftsOf(s.id);
    return (
        // 固定高度：大約放得下 3 筆，更多的捲動看（和右邊的學生訊息一樣高）
        <div className={`morandi-card p-5 flex flex-col ${CARD_H}`}>
            <CardTitle right={<Btn className="!py-1.5 text-xs" onClick={() => { setNotice(''); setOpen({ type: 'new' }); }}><Plus className="w-3.5 h-3.5" />發布新作業</Btn>}>課後作業</CardTitle>
            {notice && <div className="text-sm font-sans rounded-lg px-3 py-2 mb-3 bg-[#9CB39E]/10 border border-[#9CB39E]/40 text-[#5D5963] flex-shrink-0">{notice}</div>}
            <div className="flex-1 min-h-0 overflow-y-auto pr-1">
            {drafts.length > 0 && (
                <div className="mb-3 space-y-2">
                    <div className="text-xs font-sans text-[#8299A8]">待確認的課後複習（下課後系統自動出的，檢查過才會發給 {s.name}）</div>
                    {drafts.map(d => (
                        <div key={d.id} className="flex items-center gap-3 rounded-lg border border-dashed border-[#E5D298] bg-[#E5D298]/10 px-3 py-2">
                            <Sparkles className="w-4 h-4 text-[#9A6B2F] flex-shrink-0" />
                            <span className="flex-1 min-w-0 text-sm font-sans">
                                <span className="block text-[#5D5963] font-medium truncate">{d.subject}｜{d.title || d.fileName || '課後複習'}</span>
                                <span className="block text-xs text-[#8299A8] truncate">
                                    {fmtDate(new Date(d.createdAt).toISOString())} {fmtTime(new Date(d.createdAt).toISOString())} 下課
                                    {d.status === 'ready' && `・${d.questions.length} 題`}
                                    {d.status === 'needFocus' && '・這堂課沒寫教學重點，補寫後才能出題'}
                                </span>
                                {/* 出題失敗的原因整句顯示（不截斷），老師才知道要改什麼 */}
                                {d.status === 'error' && d.error && <span className="block text-xs text-[#BA8781] mt-0.5">{d.error}</span>}
                            </span>
                            <span className={`text-[11px] font-sans rounded-full px-2 py-0.5 flex-shrink-0 ${DRAFT_STATUS[d.status][1]}`}>{DRAFT_STATUS[d.status][0]}</span>
                            {d.status !== 'generating' && (
                                <Btn className="!py-1 text-xs flex-shrink-0" onClick={() => { setNotice(''); setOpen({ type: 'new', draft: d }); }}>
                                    {d.status === 'ready' ? '檢查並發布' : '補寫並出題'}
                                </Btn>
                            )}
                            <button onClick={async () => { if (await confirmDialog('刪除這份草稿？', { detail: '學生不會看到它。' })) deleteDraft(d.id); }}
                                    aria-label="刪除草稿" className="text-[#B3B0A6] hover:text-[#BA8781] flex-shrink-0"><X className="w-4 h-4" /></button>
                        </div>
                    ))}
                </div>
            )}
            <ErrorBox error={hw.error} />
            {list.length === 0 ? (
                <div className="text-sm font-sans text-[#B3B0A6] py-4 text-center">{hw.loading ? '讀取作業…' : `還沒有發布過作業給 ${s.name}`}</div>
            ) : (
                <ul className="space-y-2">
                    {list.map(({ a, sub, status }) => (
                        <li key={a.id} className="flex items-center gap-3 rounded-lg border border-[#E8E6E1] px-3 py-2">
                            <ClipboardList className="w-4 h-4 text-[#8299A8] flex-shrink-0" />
                            <span className="flex-1 min-w-0 text-sm font-sans">
                                <span className="block text-[#5D5963] font-medium truncate">{a.subject}｜{a.title}</span>
                                <span className="block text-xs text-[#8299A8]">
                                    {fmtDate(new Date(a.start).toISOString())} – {fmtDate(new Date(a.end).toISOString())}
                                    {sub ? `・答對 ${sub.score} / ${sub.results.length} 題${sub.done ? '・已完成' : '・複習中'}` : status !== 'upcoming' ? '・還沒寫' : ''}
                                </span>
                            </span>
                            <span className={`text-[11px] font-sans rounded-full px-2 py-0.5 flex-shrink-0 ${STATUS[status][1]}`}>{STATUS[status][0]}</span>
                            {status === 'upcoming' && (
                                <Btn variant="ghost" className="!py-1 text-xs flex-shrink-0" onClick={() => { setNotice(''); setOpen({ type: 'edit', assignment: a }); }}>編輯</Btn>
                            )}
                            {/* 學生寫完、和星星助教複習完（已完成）才看得到成效分析 */}
                            {sub?.done && (
                                <Btn variant="ghost" className="!py-1 text-xs flex-shrink-0" onClick={() => setViewing(a)}>查看</Btn>
                            )}
                        </li>
                    ))}
                </ul>
            )}
            </div>
            {viewing && submissionOf(viewing.id) && (
                <HomeworkReport assignment={viewing} submission={submissionOf(viewing.id)} studentName={s.name} onClose={() => setViewing(null)} />
            )}
            {list.length > 0 && (
                <div className="flex justify-end mt-3 flex-shrink-0">
                    <button onClick={() => setOpen({ type: 'history' })} className="text-xs font-sans text-[#8299A8] hover:underline">看全部發布紀錄</button>
                </div>
            )}
            {open && (
                <div className="fixed inset-0 z-40 bg-black/30 flex items-center justify-center p-2 sm:p-6" onClick={close}>
                    <div className="morandi-card w-full max-w-3xl max-h-[90vh] flex flex-col overflow-hidden" onClick={e => e.stopPropagation()}>
                        <div className="flex items-center justify-between px-4 py-3 border-b border-[#E8E6E1] flex-shrink-0">
                            <div className="font-bold text-[#5D5963]">{open.type === 'history' ? `${s.name} 的發布紀錄` : open.type === 'edit' ? `編輯作業「${open.assignment.title}」（給 ${s.name}）` : open.draft ? `檢查課後複習（給 ${s.name}）` : `發布作業給 ${s.name}`}</div>
                            <button onClick={close} aria-label="關閉" className="text-[#B3B0A6] hover:text-[#5D5963]"><X className="w-5 h-5" /></button>
                        </div>
                        <div className="flex-1 min-h-0 overflow-auto p-4 bg-[#F4F4F1]">
                            {open.type === 'history'
                                ? <HomeworkHistory student={s} onEdit={(a) => setOpen({ type: 'edit', assignment: a })} />
                                : open.type === 'edit'
                                ? <HomeworkEdit key={open.assignment.id} student={s} assignment={open.assignment} onCancel={close}
                                                onSaved={(a) => { close(); setNotice(`已更新「${a.title}」，${s.name} 在開放時間會看到修改後的版本。`); }} />
                                : <HomeworkPublish key={open.draft?.id || 'new'} student={s} draft={open.draft || null} onPublished={(a) => { close(); setNotice(`已發布「${a.title}」給 ${s.name}，會在開放時間出現在他的星星助教。`); }} />}
                        </div>
                    </div>
                </div>
            )}
        </div>
    );
}

// 學生訊息：學生在星星助教「記下堂課要問的」問題。上課前一天（開課前 24 小時）才會一起傳到這裡。
// 卡片：學生記下要問老師的問題（上課前一天才看得到）
function StudentMessagesCard({ s }) {
    const res = useTool('records', 'list_student_questions', { student_id: s.id });
    const batches = res.data?.batches || [];
    const when = (iso) => { const d = new Date(iso); return `${d.getMonth() + 1}/${d.getDate()}（${'日一二三四五六'[d.getDay()]}）${fmtTime(iso)}`; };
    return (
        <div className={`morandi-card p-5 flex flex-col ${CARD_H}`}>
            <CardTitle right={<ToolBadge server="records" tool="list_student_questions" />}>學生訊息</CardTitle>
            <ErrorBox error={res.error} />
            {res.loading && !res.data ? <Loading /> : batches.length === 0 ? (
                <div className="text-sm font-sans text-[#B3B0A6] py-4 text-center">
                    {s.name} 在星星助教記下「下堂課要問的」問題，會在上課前一天一起傳到這裡。
                </div>
            ) : (
                <div className="space-y-4 flex-1 min-h-0 overflow-y-auto pr-1">
                    {batches.map(b => (
                        <div key={b.classId}>
                            <div className="flex items-center gap-2 text-xs font-sans text-[#8299A8] mb-2">
                                <MessageCircle className="w-3.5 h-3.5" />
                                <span><b className="text-[#5D5963]">{when(b.start)}</b> {b.subject}{b.title ? `・${b.title}` : ''} 要問的（{b.questions.length} 則）</span>
                            </div>
                            <ul className="space-y-2">
                                {b.questions.map(q => (
                                    <li key={q.id} className="rounded-xl rounded-tl-sm bg-[#F4F4F1] px-3 py-2 text-sm font-sans text-[#5D5963]">
                                        <div className="whitespace-pre-wrap break-words">{q.text}</div>
                                        <div className="text-[11px] text-[#B3B0A6] mt-1">{when(q.askedAt)} 記下</div>
                                    </li>
                                ))}
                            </ul>
                        </div>
                    ))}
                </div>
            )}
        </div>
    );
}

// 卡片：學習進度（平均、趨勢、常錯觀念、推薦練習）
function ProgressCard({ s, studentId }) {
    const perf = useTool('records', 'get_student_performance', { student_id: studentId });
    // 最多 5 個觀念（和上面「最常錯的觀念」一樣多），底下「針對弱點出題」可以勾
    const practice = useTool('questions', 'recommend_practice', { student_id: studentId, count: 5 });
    const p = perf.data;

    return (
        <div className="morandi-card p-5">
            <CardTitle right={<ToolBadge server="records" tool="get_student_performance" />}>學習進度・AI 成效分析</CardTitle>
            <AiAnalysisBlock s={s} />
            <ErrorBox error={perf.error} />
            {perf.loading && !p ? <Loading /> : (
                <>
                <div className="flex flex-wrap items-center gap-1.5 mb-4">
                    <span className="text-xs font-sans text-[#8299A8] mr-1">最常錯的觀念</span>
                    {(p?.weakTopics || []).length === 0 ? <span className="text-sm text-[#B3B0A6] font-sans">沒有錯題紀錄</span> :
                        p.weakTopics.slice(0, 5).map(w => (
                            <span key={w.topic} className="text-xs font-sans bg-[#BA8781]/10 text-[#BA8781] border border-[#BA8781]/30 rounded-full px-2 py-0.5">{w.topic} ×{w.count}</span>
                        ))}
                    {p?._meta && <span className="text-[11px] font-sans text-[#B3B0A6] ml-auto">可信度 {Math.round(p._meta.confidence * 100)}%（共 {p._meta.sample_size ?? 0} 筆紀錄）</span>}
                </div>
                <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
                    {/* 成績分兩種分開算：上課的隨堂測驗、星星助教的課後作業 */}
                    <ScoreKind title="隨堂測驗" empty="還沒有隨堂測驗紀錄" sum={p?.byKind?.quiz}
                               rows={(p?.history || []).filter(h => h.kind === 'quiz')} />
                    <ScoreKind title="星星助教課後作業" empty="還沒有課後作業紀錄" sum={p?.byKind?.homework}
                               rows={(p?.history || []).filter(h => h.kind !== 'quiz')} />
                    <div>
                    <div className="text-xs font-sans text-[#8299A8] mb-1.5">建議下次練習</div>
                    <ErrorBox error={practice.error} />
                    {practice.loading && !practice.data ? <Loading /> : practice.data && (
                        <ul className="space-y-1.5 text-sm font-sans text-[#5D5963]">
                            {practice.data.questions.map(q => (
                                <li key={q.id} className="bg-[#F4F4F1] rounded px-3 py-2"><span className="text-xs text-[#BA8781] mr-2">{q.topic}</span>{q.stem}</li>
                            ))}
                            {practice.data.missing_topics.length > 0 && (
                                <li className="text-[#8299A8] text-xs">題庫還沒有「{practice.data.missing_topics.join('」「')}」的題目，可以在下面勾選直接出題。</li>
                            )}
                            {practice.data.topics.length === 0 && <li className="text-[#B3B0A6]">目前沒有需要加強的觀念</li>}
                        </ul>
                    )}
                    {practice.data && <WeakPractice key={studentId} practice={practice} />}
                    </div>
                </div>
                </>
            )}
        </div>
    );
}

const shortDate = (iso) => { const d = new Date(iso); return `${d.getMonth() + 1}/${d.getDate()}`; };   // 窄欄位用：12/6

// 一種成績（隨堂測驗或課後作業）：自己的平均、趨勢和最近幾次分數
function ScoreKind({ title, empty, sum, rows }) {
    const t = TREND[sum?.trend || 'unknown'];
    return (
        <div>
            <div className="text-xs font-sans text-[#8299A8] mb-1.5">{title}</div>
            <div className="flex items-end gap-3 mb-3">
                <div className="text-4xl font-bold text-[#5D5963]">{sum?.average ?? '—'}</div>
                <div className="pb-1">
                    <div className="flex items-center gap-1 text-sm font-sans" style={{ color: t.color }}><t.icon className="w-4 h-4" />{t.text}</div>
                    <div className="text-[11px] font-sans text-[#B3B0A6]">平均分數（{sum?.count ?? 0} 次）</div>
                </div>
            </div>
            <div className="space-y-2">
                {/* 單元名稱放第一行、最多兩行：同一科的單元常常開頭一樣（「臺灣的地形」「臺灣的氣候」），截成一小格會看不出是哪一次 */}
                {rows.slice(-5).reverse().map((h, i) => (
                    <div key={i} className="grid grid-cols-[minmax(0,1fr)_56px_28px] sm:grid-cols-[minmax(0,1fr)_64px_28px] items-center gap-2 text-xs font-sans">
                        <div className="min-w-0" title={`${h.subject}・${h.unit}`}>
                            <div className="text-[#5D5963] leading-snug line-clamp-2">{h.unit || h.subject}</div>
                            <div className="text-[11px] text-[#B3B0A6] whitespace-nowrap">{shortDate(h.date)}{h.subject ? `・${h.subject}` : ''}</div>
                        </div>
                        <ScoreBar score={h.score} />
                        <span className="text-right font-medium text-[#5D5963]">{h.score}</span>
                    </div>
                ))}
                {rows.length === 0 && <div className="text-sm text-[#B3B0A6] font-sans">{empty}</div>}
            </div>
        </div>
    );
}
