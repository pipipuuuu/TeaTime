// ======================================================================
// 檔案：teatime-frontend/src/views/teacher/ClassReport.jsx
// 這是什麼：視訊課「下課了」畫面＋課堂回報。老師點幾個選項（專心程度、理解程度、上次作業），
//          預定／實際進度從備課的教學重點和上課打勾自動帶入，就產生一則格式固定的家長訊息，老師可以再改。
//          「傳給家長」用 LINE 直接傳（要核准，也會存到學習紀錄），不用等星星助教或 AI 草擬。
//          還不想傳：「存成家長報告草稿」存到學習紀錄，也存一份草稿（標日期），之後在家長通知按「使用」再改、再傳。
//          「上次作業」依這位學生最近一份已開放的課後作業自動帶入（有沒有交卷、有沒有複習完），老師可以再點別的。
// 用到的 MCP 工具：records/save_class_report、notify/list_parents、notify/send_class_report（要核准）
// 家長那邊這種訊息標「課堂回報」，和一般訊息、繳費提醒分開。
// ======================================================================
import { useEffect, useMemo, useState } from 'react';
import { CheckCircle2, ClipboardList, Link2Off, RotateCcw, Send } from 'lucide-react';
import { callTool } from '../../mcp/client.js';
import { useTool } from '../../mcp/useTool.js';
import { ApprovalDialog, Btn, ErrorBox, ToolBadge } from './ui.jsx';
import { saveParentDraft, draftDate } from '../../notify/parentDrafts.js';
import { useAssignments, submissionOf } from '../../homework/store.js';

/** 最近一份已開放的課後作業（同一科優先）寫了沒：回傳 { value（LEVELS 的選項）, title } */
function lastHomework(list, subject) {
    const open = list.filter(a => a.start <= Date.now());
    const a = open.find(x => !subject || x.subject === subject) || open[0];
    if (!a) return { value: '這次沒有作業', title: '' };
    const sub = submissionOf(a.id);
    return { value: sub?.done ? '有完成' : sub ? '部分完成' : '沒有寫', title: a.title };
}

// 給老師點的選項（格式統一，家長每次看到的都一樣）
const LEVELS = [
    ['focus', '專心程度', ['很專心', '大致專心', '容易分心']],
    ['understanding', '理解程度', ['都聽懂了', '大致理解', '還需要加強']],
    ['homework', '上次作業', ['有完成', '部分完成', '沒有寫', '這次沒有作業']],
];
const input = 'w-full border border-[#E8E6E1] rounded-lg px-2.5 py-1.5 text-sm font-sans text-[#5D5963] bg-white focus:outline-none focus:border-[#8299A8]';

/** 依表格產生給家長的訊息（只有填了的項目才出現） */
function reportMessage(r, { parentName, studentName, subject, minutes, left }) {
    const lines = [`${parentName || '家長'}您好，今天和${studentName}上了 ${minutes} 分鐘的${subject || ''}課：`];
    const state = [r.focus, r.understanding].filter(Boolean).join('、');
    if (state) lines.push(`・上課狀況：${state}`);
    if (r.actual) lines.push(`・今天教了：${r.actual}`);
    // 預定和實際不一樣：沒改過進度就列出還沒教到的重點，改過就照老師寫的預定進度
    if (left) { if (left.length) lines.push(`・還沒教到：${left.join('；')}（下次繼續）`); }
    else if (r.planned && r.planned !== r.actual) lines.push(`・原本預定：${r.planned}`);
    if (r.homework && r.homework !== '這次沒有作業') lines.push(`・上次作業：${r.homework}`);
    if (r.note) lines.push(`・老師的觀察：${r.note}`);
    if (r.next) lines.push(`・接下來：${r.next}`);
    lines.push('有任何問題歡迎回覆，謝謝！');
    return lines.join('\n');
}

export default function ClassReport({ summary, studentId, studentName, subject, onExit }) {
    const parents = useTool('notify', 'list_parents', {});
    const parent = parents.data?.parents?.find(p => p.studentId === studentId);
    // 上次作業：老師還沒點（null）就用作業紀錄自動帶入
    const hw = useAssignments(studentId);
    const autoHw = hw.loading ? { value: '', title: '' } : lastHomework(hw.list, subject);
    const [r0, setR] = useState(() => ({
        focus: '', understanding: '', homework: null,
        planned: (summary.planned || []).join('；'), actual: (summary.done || []).join('；'),
        note: summary.note || '', next: '',
    }));
    const r = { ...r0, homework: r0.homework ?? autoHw.value };
    // 預定／實際進度老師都沒改過：用打勾的結果算出還沒教到的重點
    const untouched = r.planned === (summary.planned || []).join('；') && r.actual === (summary.done || []).join('；');
    const left = untouched && summary.planned?.length ? summary.planned.filter(p => !(summary.done || []).includes(p)) : null;
    const auto = useMemo(() => reportMessage(r, { parentName: parent?.parentName, studentName, subject, minutes: summary.minutes, left }),
        [r, parent?.parentName, studentName, subject, summary.minutes, left?.join('|')]); // eslint-disable-line react-hooks/exhaustive-deps
    // 老師自己改過訊息就不再自動覆蓋；按「依表格重新產生」才換回來
    const [msg, setMsg] = useState(null);
    const message = msg ?? auto;
    const [state, setState] = useState({ busy: false, saved: false, sent: false, drafted: null, error: null });
    const [approval, setApproval] = useState(null);
    const set = (k, v) => setR(x => ({ ...x, [k]: v }));

    const save = async () => {
        await callTool('records', 'save_class_report', { session_id: summary.session.id, report: { ...r, message } });
    };
    // 先不傳：存到學習紀錄，再把訊息存成家長報告草稿（同一堂課再存一次會覆蓋，不會多一份）
    const onDraft = async () => {
        setState(s => ({ ...s, busy: true, error: null }));
        try {
            await save();
            const d = saveParentDraft({ id: `pd-${summary.session.id}`, studentId, text: message, kind: 'class_report', sessionId: summary.session.id });
            setState(s => ({ ...s, busy: false, saved: true, drafted: d.createdAt }));
        } catch (e) { setState(s => ({ ...s, busy: false, error: e })); }
    };
    const onSend = async () => {
        setApproval(null);
        setState(s => ({ ...s, busy: true, error: null }));
        try {
            await save();
            await callTool('notify', 'send_class_report', { student_id: studentId, text: message, session_id: summary.session.id }, { approved: true });
            setState({ busy: false, saved: true, sent: true, error: null });
        } catch (e) { setState(s => ({ ...s, busy: false, error: e })); }
    };
    // 存過之後又改了表格：按鈕回到可以再存
    useEffect(() => { setState(s => (s.saved && !s.sent ? { ...s, saved: false, drafted: null } : s)); }, [r0, msg]);

    const draftOk = !!summary.draftFocus;
    return (
        <div className="h-full overflow-y-auto bg-[#F4F4F1] p-4 sm:p-6">
            <div className="morandi-card mx-auto max-w-2xl p-5 sm:p-6 space-y-4">
                <div className="text-center">
                    <div className="text-xl font-bold text-[#5D5963] mb-1">下課了</div>
                    <p className="text-sm font-sans text-[#8299A8]">和 {studentName} 上了 {summary.minutes} 分鐘，已記錄到學習紀錄。</p>
                </div>
                <p className={`text-xs font-sans rounded-lg px-3 py-2 ${draftOk ? 'bg-[#9CB39E]/15 text-[#5D5963]' : 'bg-[#BA8781]/10 text-[#BA8781]'}`}>
                    {draftOk
                        ? '系統正在依今天的教材和打勾的教學重點出課後複習，約 30 秒後會出現在「管理學生 → 課後作業」，請檢查後再發布。'
                        : '這堂課沒有勾選教學重點，所以沒有自動出課後複習。可以到「管理學生 → 課後作業」補寫重點再出題。'}
                </p>

                <div className="space-y-3">
                    <div className="flex items-center gap-1.5 font-medium text-[#5D5963]"><ClipboardList className="w-4 h-4 text-[#8299A8]" />課堂回報</div>
                    {LEVELS.map(([k, label, opts]) => (
                        <div key={k} className="flex flex-wrap items-center gap-1.5">
                            <span className="w-16 text-xs font-sans text-[#8299A8]">{label}</span>
                            {k === 'homework' && r0.homework === null && autoHw.title && (
                                <span className="text-[12.5px] font-sans text-[#B3B0A6] order-last">依作業紀錄「{autoHw.title}」自動帶入</span>
                            )}
                            {opts.map(o => (
                                <button key={o} type="button" onClick={() => set(k, r[k] === o ? '' : o)}
                                        className={`px-2.5 py-1 rounded-full text-xs font-sans border transition-colors ${r[k] === o ? 'bg-[#8299A8] border-[#8299A8] text-white' : 'border-[#D5D2CA] text-[#5D5963] bg-white hover:bg-[#F4F4F1]'}`}>{o}</button>
                            ))}
                        </div>
                    ))}
                    <div className="grid sm:grid-cols-2 gap-2">
                        <label className="text-xs font-sans text-[#8299A8] space-y-0.5">預定進度
                            <input className={input} value={r.planned} onChange={e => set('planned', e.target.value)} placeholder="備課寫的教學重點" />
                        </label>
                        <label className="text-xs font-sans text-[#8299A8] space-y-0.5">實際進度
                            <input className={input} value={r.actual} onChange={e => set('actual', e.target.value)} placeholder="上課打勾的重點" />
                        </label>
                    </div>
                    <label className="block text-xs font-sans text-[#8299A8] space-y-0.5">今天的狀況（可不填）
                        <input className={input} value={r.note} onChange={e => set('note', e.target.value)} placeholder="例如：計算比上次細心，應用題還需要多練" />
                    </label>
                    <label className="block text-xs font-sans text-[#8299A8] space-y-0.5">接下來／回家要做的（可不填）
                        <input className={input} value={r.next} onChange={e => set('next', e.target.value)} placeholder="例如：寫課後複習 5 題，下次上 2-3" />
                    </label>
                </div>

                <div className="space-y-1.5">
                    <div className="flex items-center justify-between gap-2">
                        <span className="text-sm font-medium text-[#5D5963]">給家長的訊息</span>
                        {msg !== null && (
                            <button type="button" onClick={() => setMsg(null)} className="inline-flex items-center gap-1 text-xs font-sans text-[#8299A8] hover:text-[#5D5963]">
                                <RotateCcw className="w-3.5 h-3.5" />依表格重新產生
                            </button>
                        )}
                    </div>
                    <textarea value={message} onChange={e => setMsg(e.target.value)} rows={7}
                              className="w-full border border-[#B3B0A6] rounded-lg p-3 text-sm font-sans text-[#5D5963] focus:outline-none focus:border-[#8299A8]" />
                    {parent && !parent.lineLinked && (
                        <div className="flex items-center gap-1 text-xs font-sans text-[#BA8781]"><Link2Off className="w-3.5 h-3.5" />{parent.parentName}還沒綁定 LINE，現在只能存到學習紀錄。</div>
                    )}
                </div>

                <ErrorBox error={state.error} />
                {state.sent ? (
                    <div className="flex items-center gap-1.5 text-sm font-sans text-[#6E8B71]"><CheckCircle2 className="w-4 h-4" />已存到學習紀錄，也傳給{parent?.parentName || '家長'}了。</div>
                ) : state.drafted ? (
                    <div className="flex items-center gap-1.5 text-sm font-sans text-[#6E8B71]"><CheckCircle2 className="w-4 h-4" />已存到學習紀錄，也存成 {draftDate(state.drafted)} 的家長報告草稿。要傳時到「家長通知 → {parent?.parentName || '家長'}」按「使用」。</div>
                ) : state.saved && (
                    <div className="flex items-center gap-1.5 text-sm font-sans text-[#6E8B71]"><CheckCircle2 className="w-4 h-4" />已存到學習紀錄。</div>
                )}
                <div className="flex flex-wrap items-center gap-2">
                    <ToolBadge server="notify" tool="send_class_report" />
                    <span className="flex-1" />
                    <Btn variant="ghost" onClick={onExit}>{state.saved ? '回到管理學生' : '先不填，回到管理學生'}</Btn>
                    {!state.sent && <Btn variant="ghost" onClick={onDraft} disabled={state.busy || !!state.drafted || !message.trim()}>先不傳，存成家長報告草稿</Btn>}
                    {!state.sent && (
                        <Btn disabled={state.busy || !parent?.lineLinked || !message.trim()} onClick={() => setApproval({
                            server: 'notify', tool: 'send_class_report', args: { student_id: studentId, text: message, session_id: summary.session.id },
                            summary: `用 LINE 把這堂課的課堂回報傳給${parent?.parentName || '家長'}（也會存到學習紀錄）。送出後無法收回。`, preview: message,
                        })}><Send className="w-4 h-4" />傳給家長</Btn>
                    )}
                </div>
            </div>
            <ApprovalDialog request={approval} onApprove={onSend} onCancel={() => setApproval(null)} />
        </div>
    );
}
