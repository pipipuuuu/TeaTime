import React, { useMemo, useState } from 'react';
import { ChevronLeft, ChevronRight, Plus, Video, CalendarCheck, MapPin, X, Clock, BookOpen } from 'lucide-react';
import { callTool } from '../../mcp/client.js';
import { useTool } from '../../mcp/useTool.js';
import { PageHeader, ToolBadge, Loading, ErrorBox, Btn, ApprovalDialog, fmtTime } from './ui.jsx';

const WEEKDAYS = ['一', '二', '三', '四', '五', '六', '日'];
const SUBJECT_COLOR = { 數學: '#8299A8', 國文: '#BA8781', 社會: '#9CB39E', 英文: '#E5D298' };
const colorOf = (subject) => SUBJECT_COLOR[subject] || '#A89BB0';

const firstOfMonth = (date) => new Date(date.getFullYear(), date.getMonth(), 1);
const dayKey = (d) => d.toDateString();
const toDateInput = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

// 月曆的格子：從當月 1 號那一週的週一開始，排滿 6 週
function monthCells(month) {
    const start = new Date(month);
    start.setDate(start.getDate() - ((start.getDay() + 6) % 7));
    return Array.from({ length: 42 }, (_, i) => {
        const d = new Date(start);
        d.setDate(d.getDate() + i);
        return d;
    });
}

export default function CalendarView({ onStartClass }) {
    const [month, setMonth] = useState(() => firstOfMonth(new Date()));
    const [openDay, setOpenDay] = useState(null);
    const [form, setForm] = useState(null);
    const [approval, setApproval] = useState(null);
    const [notice, setNotice] = useState(null);

    const cells = useMemo(() => monthCells(month), [month]);
    const range = useMemo(() => {
        const end = new Date(cells[cells.length - 1]);
        end.setDate(end.getDate() + 1);
        return { date_from: cells[0].toISOString(), date_to: end.toISOString() };
    }, [cells]);

    const { data, error, loading, reload } = useTool('calendar', 'list_classes', range);
    const students = useTool('records', 'list_students', {});

    const byDay = useMemo(() => {
        const map = {};
        for (const c of data?.classes || []) (map[dayKey(new Date(c.start))] ||= []).push(c);
        return map;
    }, [data]);

    const todayKey = dayKey(new Date());
    const shiftMonth = (n) => setMonth(new Date(month.getFullYear(), month.getMonth() + n, 1));

    const syncGoogle = async () => {
        try {
            await callTool('calendar', 'sync_google_calendar', { direction: 'both' }, { approved: true });
        } catch (e) {
            setNotice({ type: 'info', text: `Google 日曆同步還在規劃中：${e.message}。之後會用 OAuth 2.1 讓老師授權（第 9 週）。` });
        }
    };

    const submitApproved = async () => {
        const req = approval;
        setApproval(null);
        try {
            await callTool('calendar', 'create_class', req.args, { approved: true });
            setNotice({ type: 'ok', text: '已新增課程' });
            setForm(null);
            reload();
        } catch (e) {
            setNotice({ type: 'error', error: e });
        }
    };

    return (
        <div className="max-w-6xl mx-auto">
            <PageHeader title="行事曆" desc="排課與上課提醒，學生的星星助教 APP 會讀同一份課表">
                <Btn variant="ghost" onClick={syncGoogle}><CalendarCheck className="w-4 h-4" />連接 Google 日曆</Btn>
                <Btn onClick={() => setForm({ date: new Date() })}><Plus className="w-4 h-4" />新增課程</Btn>
            </PageHeader>

            {notice && (
                <div className="mb-4 flex items-start justify-between gap-2">
                    {notice.type === 'error' ? <ErrorBox error={notice.error} /> : (
                        <div className={`text-sm font-sans rounded-lg px-3 py-2 border ${notice.type === 'ok' ? 'bg-[#9CB39E]/10 border-[#9CB39E]/40 text-[#5D5963]' : 'bg-[#8299A8]/10 border-[#8299A8]/30 text-[#5D5963]'}`}>{notice.text}</div>
                    )}
                    <button onClick={() => setNotice(null)} className="text-[#B3B0A6]"><X className="w-4 h-4" /></button>
                </div>
            )}

            <div className="morandi-card p-3 sm:p-4">
                <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
                    <div className="flex items-center gap-2">
                        <button onClick={() => shiftMonth(-1)} aria-label="上個月" className="p-1.5 rounded hover:bg-[#F4F4F1]"><ChevronLeft className="w-4 h-4" /></button>
                        <span className="font-bold text-[#5D5963] min-w-[7.5rem] text-center">{month.getFullYear()} 年 {month.getMonth() + 1} 月</span>
                        <button onClick={() => shiftMonth(1)} aria-label="下個月" className="p-1.5 rounded hover:bg-[#F4F4F1]"><ChevronRight className="w-4 h-4" /></button>
                        <button onClick={() => setMonth(firstOfMonth(new Date()))} className="text-xs font-sans text-[#8299A8] ml-1 hover:underline">回到本月</button>
                    </div>
                    <ToolBadge server="calendar" tool="list_classes" />
                </div>

                <ErrorBox error={error} />
                {loading && !data ? <Loading /> : (
                    <div className="grid grid-cols-7 border-t border-l border-[#E8E6E1] rounded-lg overflow-hidden">
                        {WEEKDAYS.map(w => (
                            <div key={w} className="text-center text-xs font-sans text-[#8299A8] py-1.5 border-r border-b border-[#E8E6E1] bg-[#F4F4F1]">{w}</div>
                        ))}
                        {cells.map(d => {
                            const list = byDay[dayKey(d)] || [];
                            const inMonth = d.getMonth() === month.getMonth();
                            const isToday = dayKey(d) === todayKey;
                            return (
                                <button key={d.toISOString()} type="button" onClick={() => setOpenDay(d)}
                                        className={`relative text-left min-h-20 sm:min-h-28 p-1 sm:p-1.5 border-r border-b border-[#E8E6E1] hover:bg-[#F4F4F1]/70 transition-colors ${inMonth ? 'bg-white' : 'bg-[#FAFAF8]'}`}>
                                    {isToday && <span className="absolute inset-0.5 rounded-md border-2 border-[#8299A8] pointer-events-none" />}
                                    <div className={`text-xs font-sans mb-1 ${inMonth ? 'text-[#5D5963]' : 'text-[#C9C6BE]'}`}>{d.getDate()}</div>
                                    {/* 手機只顯示色點，平板以上顯示時間和學生 */}
                                    <div className="flex flex-wrap gap-1 sm:hidden">
                                        {list.map(c => <span key={c.id} className="w-1.5 h-1.5 rounded-full" style={{ backgroundColor: colorOf(c.subject) }} />)}
                                    </div>
                                    <div className="hidden sm:block space-y-1">
                                        {list.slice(0, 3).map(c => (
                                            <div key={c.id} className="rounded px-1.5 py-0.5 text-[11px] font-sans text-white truncate" style={{ backgroundColor: colorOf(c.subject) }}>
                                                {fmtTime(c.start)} {c.studentName}
                                            </div>
                                        ))}
                                        {list.length > 3 && <div className="text-[11px] font-sans text-[#8299A8]">還有 {list.length - 3} 堂</div>}
                                    </div>
                                </button>
                            );
                        })}
                    </div>
                )}
            </div>

            {openDay && (
                <DayDetail
                    day={openDay}
                    classes={byDay[dayKey(openDay)] || []}
                    onClose={() => setOpenDay(null)}
                    onAdd={() => { setForm({ date: openDay }); setOpenDay(null); }}
                    onStartClass={(c) => onStartClass({ studentId: c.studentId, classId: c.id, materialId: c.materialId })}
                />
            )}

            {form && (
                <NewClassForm
                    students={students.data?.students || []}
                    initialDate={form.date}
                    onCancel={() => setForm(null)}
                    onSubmit={(args) => {
                        const name = students.data?.students.find(s => s.id === args.student_id)?.name;
                        setApproval({
                            server: 'calendar', tool: 'create_class', args,
                            summary: `幫 ${name} 新增一堂課，學生的星星助教 APP 會收到上課提醒。`,
                            preview: `${args.subject}・${args.title}\n${new Date(args.start).toLocaleString('zh-TW')} – ${fmtTime(args.end)}`,
                        });
                    }}
                />
            )}
            <ApprovalDialog request={approval} onApprove={submitApproved} onCancel={() => setApproval(null)} />
        </div>
    );
}

// 點某一天：列出這天每堂課的詳細資料，按「上課」才進視訊頁面
function DayDetail({ day, classes, onClose, onAdd, onStartClass }) {
    return (
        <div className="fixed inset-0 z-40 bg-black/30 flex items-center justify-center p-4" onClick={onClose}>
            <div className="morandi-card w-full max-w-md p-5 max-h-[85vh] overflow-auto" onClick={e => e.stopPropagation()}>
                <div className="flex items-start justify-between mb-4">
                    <div className="font-bold text-[#5D5963]">
                        {day.toLocaleDateString('zh-TW', { month: 'long', day: 'numeric', weekday: 'long' })}
                    </div>
                    <button onClick={onClose} aria-label="關閉" className="text-[#B3B0A6] hover:text-[#5D5963]"><X className="w-4 h-4" /></button>
                </div>

                {classes.length === 0 ? (
                    <div className="text-sm font-sans text-[#B3B0A6] py-4 text-center">這天沒有排課</div>
                ) : (
                    <div className="space-y-3">
                        {classes.map(c => (
                            <div key={c.id} className="rounded-lg border border-[#E8E6E1] overflow-hidden">
                                <div className="h-1.5" style={{ backgroundColor: colorOf(c.subject) }} />
                                <div className="p-3 space-y-1.5">
                                    <div className="flex items-center justify-between gap-2">
                                        <div className="font-bold text-[#5D5963]">{c.studentName}</div>
                                        <span className="text-xs font-sans rounded-full px-2 py-0.5 text-white" style={{ backgroundColor: colorOf(c.subject) }}>{c.subject}</span>
                                    </div>
                                    <div className="text-sm font-sans text-[#5D5963]">{c.title}</div>
                                    <div className="flex flex-wrap gap-x-3 gap-y-1 text-xs font-sans text-[#8299A8]">
                                        <span className="flex items-center gap-1"><Clock className="w-3.5 h-3.5" />{fmtTime(c.start)} – {fmtTime(c.end)}</span>
                                        <span className="flex items-center gap-1">
                                            {c.mode === 'online' ? <Video className="w-3.5 h-3.5" /> : <MapPin className="w-3.5 h-3.5" />}
                                            {c.mode === 'online' ? '線上' : '實體'}
                                        </span>
                                        {c.materialId && <span className="flex items-center gap-1"><BookOpen className="w-3.5 h-3.5" />已連結教材</span>}
                                    </div>
                                    {c.mode === 'online' && (
                                        <div className="flex justify-end pt-1">
                                            <Btn variant="green" onClick={() => onStartClass(c)}><Video className="w-4 h-4" />上課</Btn>
                                        </div>
                                    )}
                                </div>
                            </div>
                        ))}
                    </div>
                )}

                <div className="flex justify-end mt-4">
                    <Btn variant="ghost" onClick={onAdd}><Plus className="w-4 h-4" />新增這天的課</Btn>
                </div>
            </div>
        </div>
    );
}

function NewClassForm({ students, initialDate, onCancel, onSubmit }) {
    const [f, setF] = useState({ student_id: students[0]?.id || '', subject: '數學', title: '', date: toDateInput(initialDate || new Date()), time: '19:00', minutes: 90, mode: 'online' });
    const set = (k) => (e) => setF({ ...f, [k]: e.target.value });
    const submit = (e) => {
        e.preventDefault();
        const start = new Date(`${f.date}T${f.time}`);
        const end = new Date(start.getTime() + Number(f.minutes) * 60000);
        onSubmit({ student_id: f.student_id, subject: f.subject, title: f.title || f.subject, start: start.toISOString(), end: end.toISOString(), mode: f.mode });
    };
    const input = 'w-full border border-[#B3B0A6] rounded-lg px-3 py-2 font-sans text-sm focus:outline-none focus:border-[#8299A8]';
    return (
        <div className="fixed inset-0 z-40 bg-black/30 flex items-center justify-center p-4" onClick={onCancel}>
            <form className="morandi-card w-full max-w-md p-5 space-y-3" onClick={e => e.stopPropagation()} onSubmit={submit}>
                <div className="font-bold text-[#5D5963]">新增課程</div>
                <label className="block text-xs font-sans text-[#8299A8]">學生
                    <select className={input} value={f.student_id} onChange={set('student_id')}>
                        {students.map(s => <option key={s.id} value={s.id}>{s.name}（{s.grade}）</option>)}
                    </select>
                </label>
                <div className="grid grid-cols-2 gap-2">
                    <label className="block text-xs font-sans text-[#8299A8]">科目
                        <select className={input} value={f.subject} onChange={set('subject')}>
                            {['數學', '國文', '社會', '英文'].map(s => <option key={s}>{s}</option>)}
                        </select>
                    </label>
                    <label className="block text-xs font-sans text-[#8299A8]">方式
                        <select className={input} value={f.mode} onChange={set('mode')}>
                            <option value="online">線上</option><option value="offline">實體</option>
                        </select>
                    </label>
                </div>
                <label className="block text-xs font-sans text-[#8299A8]">主題
                    <input className={input} value={f.title} onChange={set('title')} placeholder="例如：一元一次方程式" />
                </label>
                <div className="grid grid-cols-3 gap-2">
                    <label className="block text-xs font-sans text-[#8299A8]">日期<input type="date" className={input} value={f.date} onChange={set('date')} /></label>
                    <label className="block text-xs font-sans text-[#8299A8]">時間<input type="time" className={input} value={f.time} onChange={set('time')} /></label>
                    <label className="block text-xs font-sans text-[#8299A8]">分鐘<input type="number" min="30" step="15" className={input} value={f.minutes} onChange={set('minutes')} /></label>
                </div>
                <div className="flex justify-end gap-2 pt-1">
                    <Btn type="button" variant="ghost" onClick={onCancel}>取消</Btn>
                    <Btn type="submit">下一步</Btn>
                </div>
            </form>
        </div>
    );
}
