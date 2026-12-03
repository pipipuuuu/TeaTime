import React, { useEffect, useMemo, useState } from 'react';
import { Video, TrendingUp, TrendingDown, Minus, MessageCircle, Search, Info, ArrowLeft, ChevronRight, UserPlus, X, Copy, Check, Mail } from 'lucide-react';
import { callTool, refreshServer } from '../../mcp/client.js';
import { useTool } from '../../mcp/useTool.js';
import { STAR_TUTOR_URL } from '../LoginView.jsx';
import { PageHeader, ToolBadge, Loading, ErrorBox, Btn, ScoreBar, fmtDate, fmtTime } from './ui.jsx';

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

// 給家長的說明：家教老師通常先和家長談上課，順便請家長幫孩子下載星星助教、接受邀請
function parentGuide(invite) {
    const url = new URL(STAR_TUTOR_URL, window.location.origin).href;
    return `${invite.parentName || '家長'}您好，我是${invite.teacherName}。${invite.studentName}之後的課後作業和上課都會用「星星助教」：\n` +
        `1. 用手機打開 ${url} ，選「加到主畫面」安裝\n` +
        `2. 用帳號「${invite.to}」註冊或登入（也可以用這個 Email 註冊）\n` +
        `3. 打開右上角的信箱，接受我的課程邀請\n` +
        `接受後就能看到上課時間、寫作業，上課時按「加入視訊」就可以了。謝謝！`;
}

// 上方搜尋，下方每位學生一張卡片；點卡片才進入學生資料
export default function StudentsView({ onStartClass, onDraftReport, teacherName = '老師' }) {
    const list = useTool('records', 'list_students', {});
    const [selected, setSelected] = useState(null);
    const [q, setQ] = useState('');
    const [adding, setAdding] = useState(false);

    // 學生可能剛在星星助教按了「接受」：切回這個視窗時重新讀一次名單（不用快取）
    const { reload } = list;
    useEffect(() => {
        const onFocus = () => { refreshServer('records'); reload(); };
        window.addEventListener('focus', onFocus);
        return () => window.removeEventListener('focus', onFocus);
    }, [reload]);

    const keyword = q.trim();
    const students = useMemo(() => (list.data?.students || []).filter(s =>
        !keyword || [s.name, s.grade, s.school, ...s.subjects].some(v => v?.includes(keyword))), [list.data, keyword]);

    if (selected) {
        return (
            <div className="max-w-6xl mx-auto">
                <button onClick={() => setSelected(null)} className="flex items-center gap-1 text-sm font-sans text-[#8299A8] hover:text-[#5D5963] mb-4">
                    <ArrowLeft className="w-4 h-4" />回到學生列表
                </button>
                <StudentDetail key={selected} studentId={selected} onStartClass={onStartClass} onDraftReport={onDraftReport} />
            </div>
        );
    }

    return (
        <div className="max-w-6xl mx-auto">
            <PageHeader title="管理學生" desc="學生資料、學習成效，從這裡直接開始上課">
                <Btn onClick={() => setAdding(true)}><UserPlus className="w-4 h-4" />新增學生</Btn>
            </PageHeader>
            <div className="relative mb-4">
                <Search className="w-4 h-4 absolute left-3 top-3 text-[#B3B0A6]" />
                <input value={q} onChange={e => setQ(e.target.value)} placeholder="搜尋姓名、年級、學校或科目"
                       className="w-full bg-white border border-[#E8E6E1] rounded-xl pl-9 pr-3 py-2.5 text-sm font-sans focus:outline-none focus:border-[#8299A8]" />
            </div>
            <ErrorBox error={list.error} />
            {list.loading && !list.data ? <Loading /> : (
                <>
                    {students.length === 0 && <div className="text-sm font-sans text-[#B3B0A6] py-8 text-center">找不到符合「{keyword}」的學生</div>}
                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                        {students.map((s, i) => (
                            <button key={s.id} onClick={() => setSelected(s.id)}
                                    className="morandi-card p-4 text-left flex items-center gap-3 hover:shadow-md hover:-translate-y-0.5 transition-all">
                                <span className="w-11 h-11 rounded-full flex items-center justify-center text-white font-bold flex-shrink-0"
                                      style={{ backgroundColor: AVATAR_COLORS[i % AVATAR_COLORS.length] }}>{s.name.slice(-1)}</span>
                                <span className="flex-1 min-w-0">
                                    <span className="flex items-center gap-1.5 flex-wrap">
                                        <span className="font-bold text-[#5D5963]">{s.name}</span>
                                        {LINK_BADGE[s.link] && <span className={`text-[11px] font-sans rounded-full px-2 py-0.5 ${LINK_BADGE[s.link].cls}`}>{LINK_BADGE[s.link].text}</span>}
                                    </span>
                                    <span className="block text-xs font-sans text-[#8299A8] truncate">{s.grade}{s.school ? `・${s.school}` : ''}</span>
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
function AddStudent({ teacherName, onClose, onInvited }) {
    const [f, setF] = useState({ name: '', grade: '國一', school: '', subjects: ['數學'], parent_name: '', student_account: '' });
    const [error, setError] = useState(null);
    const [sending, setSending] = useState(false);
    const [invite, setInvite] = useState(null);
    const set = (k) => (e) => setF({ ...f, [k]: e.target.value });
    const toggleSubject = (sub) => setF({ ...f, subjects: f.subjects.includes(sub) ? f.subjects.filter(x => x !== sub) : [...f.subjects, sub] });

    const submit = async (e) => {
        e.preventDefault();
        if (!f.name.trim() || !f.student_account.trim()) { setError({ message: '請填寫學生姓名和星星助教帳號（或 Email）' }); return; }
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
                        <div className="grid grid-cols-2 gap-2">
                            <label className="block text-xs font-sans text-[#8299A8]">學生姓名<input className={input} value={f.name} onChange={set('name')} placeholder="例如：吳小華" /></label>
                            <label className="block text-xs font-sans text-[#8299A8]">年級
                                <select className={input} value={f.grade} onChange={set('grade')}>{['國一', '國二', '國三'].map(g => <option key={g}>{g}</option>)}</select>
                            </label>
                        </div>
                        <div className="grid grid-cols-2 gap-2">
                            <label className="block text-xs font-sans text-[#8299A8]">學校（可不填）<input className={input} value={f.school} onChange={set('school')} /></label>
                            <label className="block text-xs font-sans text-[#8299A8]">家長稱呼（可不填）<input className={input} value={f.parent_name} onChange={set('parent_name')} placeholder="例如：吳媽媽" /></label>
                        </div>
                        <div className="text-xs font-sans text-[#8299A8]">上課科目
                            <div className="flex flex-wrap gap-1.5 mt-1">
                                {SUBJECTS.map(sub => (
                                    <button type="button" key={sub} onClick={() => toggleSubject(sub)}
                                            className={`px-3 py-1 rounded-full text-xs border ${f.subjects.includes(sub) ? 'bg-[#8299A8] border-[#8299A8] text-white' : 'border-[#B3B0A6] text-[#5D5963]'}`}>{sub}</button>
                                ))}
                            </div>
                        </div>
                        <label className="block text-xs font-sans text-[#8299A8]">學生的星星助教帳號或 Email
                            <input className={input} value={f.student_account} onChange={set('student_account')} placeholder="例如：xiaohua 或 xiaohua@gmail.com" />
                        </label>
                        <p className="text-[11px] font-sans text-[#B3B0A6] flex items-start gap-1">
                            <Mail className="w-3.5 h-3.5 flex-shrink-0 mt-px" />
                            邀請會寄到學生的星星助教信箱：「嗨～我是{teacherName}！請加入我的課程」。學生按「接受」後，兩邊才會連在一起。學生還沒有帳號也沒關係，用這個帳號或 Email 註冊後就收得到。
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

function StudentDetail({ studentId, onStartClass, onDraftReport }) {
    // 還沒接受邀請的學生只有邀請 ID（inv 開頭），還沒有成績和課表
    const linked = !studentId.startsWith('inv');
    const profile = useTool('records', 'get_student_profile', { student_id: studentId });
    const perf = useTool('records', 'get_student_performance', linked ? { student_id: studentId } : null);
    const practice = useTool('questions', 'recommend_practice', linked ? { student_id: studentId, count: 3 } : null);
    const range = useMemo(() => ({ date_from: new Date().toISOString(), date_to: new Date(Date.now() + 14 * 86400_000).toISOString(), student_id: studentId }), [studentId]);
    const upcoming = useTool('calendar', 'list_classes', linked ? range : null);

    const s = profile.data?.student;
    const p = perf.data;
    const trend = TREND[p?.trend || 'unknown'];
    const nextClass = upcoming.data?.classes?.[0];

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
                </div>
            )}
            <div className="morandi-card p-5">
                <div className="flex flex-wrap items-start justify-between gap-3">
                    <div>
                        <div className="text-xl font-bold text-[#5D5963]">{s.name}</div>
                        <div className="text-sm font-sans text-[#8299A8] mt-0.5">{[s.grade, s.school, s.subjects.join('、')].filter(Boolean).join('・')}</div>
                        <div className="text-xs font-sans text-[#B3B0A6] mt-1">
                            家長：{s.parent.name}（{s.parent.lineLinked ? '已綁定 LINE' : '尚未綁定 LINE'}）
                        </div>
                        {s.note && <div className="text-sm font-sans text-[#5D5963] mt-2 bg-[#F4F4F1] rounded px-2 py-1 inline-block">備註：{s.note}</div>}
                    </div>
                    {linked && <div className="flex flex-wrap gap-2">
                        <Btn variant="ghost" onClick={() => onDraftReport(studentId)}><MessageCircle className="w-4 h-4" />家長報告</Btn>
                        <Btn variant="green" onClick={() => onStartClass({ studentId, classId: nextClass?.id, materialId: nextClass?.materialId })}>
                            <Video className="w-4 h-4" />開始上課
                        </Btn>
                    </div>}
                </div>
                <div className="mt-3 flex items-center gap-1 text-[11px] font-sans text-[#B3B0A6]">
                    <Info className="w-3 h-3" />這份資料標記為 {profile.data?._meta?.privacy_level}，只給老師看（第 6 週 _meta 範例 3）
                </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                <div className="morandi-card p-4">
                    <div className="text-xs font-sans text-[#8299A8] mb-1">平均分數</div>
                    <div className="text-3xl font-bold text-[#5D5963]">{p?.average ?? '—'}</div>
                    <div className="flex items-center gap-1 text-sm font-sans mt-1" style={{ color: trend.color }}>
                        <trend.icon className="w-4 h-4" />{trend.text}
                    </div>
                    {p?._meta && <div className="text-[11px] font-sans text-[#B3B0A6] mt-2">可信度 {Math.round(p._meta.confidence * 100)}%（{p._meta.sample_size ?? 0} 筆紀錄）</div>}
                </div>
                <div className="morandi-card p-4">
                    <div className="text-xs font-sans text-[#8299A8] mb-2">最常錯的觀念</div>
                    {(p?.weakTopics || []).length === 0 ? <div className="text-sm text-[#B3B0A6] font-sans">沒有錯題紀錄</div> : (
                        <div className="flex flex-wrap gap-1.5">
                            {p.weakTopics.slice(0, 5).map(w => (
                                <span key={w.topic} className="text-xs font-sans bg-[#BA8781]/10 text-[#BA8781] border border-[#BA8781]/30 rounded-full px-2 py-0.5">{w.topic} ×{w.count}</span>
                            ))}
                        </div>
                    )}
                </div>
                <div className="morandi-card p-4">
                    <div className="text-xs font-sans text-[#8299A8] mb-2">下一堂課</div>
                    {nextClass ? (
                        <div className="text-sm font-sans text-[#5D5963]">
                            <div className="font-medium">{fmtDate(nextClass.start)} {fmtTime(nextClass.start)}</div>
                            <div className="text-[#8299A8]">{nextClass.subject}・{nextClass.title}</div>
                        </div>
                    ) : <div className="text-sm text-[#B3B0A6] font-sans">兩週內沒有排課</div>}
                </div>
            </div>

            <div className="morandi-card p-5">
                <div className="flex items-center justify-between mb-3">
                    <div className="font-bold text-[#5D5963]">作業成績紀錄</div>
                    <ToolBadge server="records" tool="get_student_performance" />
                </div>
                <ErrorBox error={perf.error} />
                {perf.loading && !p ? <Loading /> : (
                    <div className="space-y-2.5">
                        {(p?.history || []).slice().reverse().map((h, i) => (
                            <div key={i} className="grid grid-cols-[90px_1fr_40px] sm:grid-cols-[100px_160px_1fr_40px] items-center gap-3 text-sm font-sans">
                                <span className="text-[#B3B0A6]">{fmtDate(h.date)}</span>
                                <span className="text-[#5D5963] hidden sm:block truncate">{h.subject}・{h.unit}</span>
                                <ScoreBar score={h.score} />
                                <span className="text-right font-medium text-[#5D5963]">{h.score}</span>
                            </div>
                        ))}
                    </div>
                )}
                <p className="text-xs font-sans text-[#B3B0A6] mt-3">分數由星星助教 APP 用程式對答案算出，再透過 records/record_attempt 寫回（程式負責算，AI 負責說明）。</p>
            </div>

            <div className="morandi-card p-5">
                <div className="flex items-center justify-between mb-3">
                    <div className="font-bold text-[#5D5963]">建議下次練習</div>
                    <ToolBadge server="questions" tool="recommend_practice" />
                </div>
                <ErrorBox error={practice.error} />
                {practice.loading && !practice.data ? <Loading /> : practice.data && (
                    <ul className="space-y-1.5 text-sm font-sans text-[#5D5963]">
                        {practice.data.questions.map(q => (
                            <li key={q.id} className="bg-[#F4F4F1] rounded px-3 py-2"><span className="text-xs text-[#BA8781] mr-2">{q.topic}</span>{q.stem}</li>
                        ))}
                        {practice.data.missing_topics.length > 0 && (
                            <li className="text-[#8299A8] text-xs">題庫還沒有「{practice.data.missing_topics.join('」「')}」的題目，可以到「智能出題」產生。</li>
                        )}
                        {practice.data.topics.length === 0 && <li className="text-[#B3B0A6]">目前沒有需要加強的觀念</li>}
                    </ul>
                )}
            </div>
        </div>
    );
}
