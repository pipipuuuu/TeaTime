// ======================================================================
// 檔案：teatime-frontend/src/views/teacher/CalendarView.jsx
// 這是什麼：老師端「行事曆」頁。月曆上顯示所有課（線上藍、實體紅），點一天看那天的課，可以直接開始上課。
//          有連接 Google 日曆的話，也會顯示老師其他行程的「忙碌時段」（只有時間，看不到內容）。
// 用到的 MCP 工具：calendar/list_classes
// ======================================================================
import { useEffect, useMemo, useState } from 'react';
import { ChevronLeft, ChevronRight, Video, CalendarCheck, MapPin, X, Clock, BookOpen, Lock } from 'lucide-react';
import { connectFreeBusy, disconnectFreeBusy, fetchBusy, freeBusyConnected, loadCalendarStatus } from '../../auth/google.js';
import { useTool } from '../../mcp/useTool.js';
import { PageHeader, ToolBadge, Loading, ErrorBox, Btn, fmtTime, JoinButton, useNow } from './ui.jsx';

const WEEKDAYS = ['一', '二', '三', '四', '五', '六', '日'];
// 線上課是藍色、實體課是紅色
export const MODE_COLOR = { online: '#5B7FA6', offline: '#C0605A' };
const colorOf = (c) => MODE_COLOR[c.mode === 'offline' ? 'offline' : 'online'];

const firstOfMonth = (date) => new Date(date.getFullYear(), date.getMonth(), 1);
const dayKey = (d) => d.toDateString();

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
    const [notice, setNotice] = useState(null);

    const cells = useMemo(() => monthCells(month), [month]);
    const range = useMemo(() => {
        const end = new Date(cells[cells.length - 1]);
        end.setDate(end.getDate() + 1);
        return { date_from: cells[0].toISOString(), date_to: end.toISOString() };
    }, [cells]);

    const { data, error, loading } = useTool('calendar', 'list_classes', range);

    // Google 日曆只讀「忙碌時段」：看不到老師私人行程的內容，只知道那段時間有事
    const [connected, setConnected] = useState(freeBusyConnected);
    const [busy, setBusy] = useState([]);
    // 之前連接過就不用再連：後端保存了授權，打開行事曆時問一下
    useEffect(() => { loadCalendarStatus().then(setConnected); }, []);
    useEffect(() => {
        if (!connected) return;
        let alive = true;
        fetchBusy(range.date_from, range.date_to)
            .then(b => { if (alive) setBusy(b || []); })
            .catch(e => { if (alive) { setNotice({ type: 'error', error: e }); setConnected(freeBusyConnected()); } });
        return () => { alive = false; };
    }, [connected, range]);
    const busyByDay = useMemo(() => {
        const map = {};
        for (const b of busy) (map[dayKey(new Date(b.start))] ||= []).push(b);
        return map;
    }, [busy]);

    const byDay = useMemo(() => {
        const map = {};
        for (const c of data?.classes || []) (map[dayKey(new Date(c.start))] ||= []).push(c);
        return map;
    }, [data]);

    const todayKey = dayKey(new Date());
    const shiftMonth = (n) => setMonth(new Date(month.getFullYear(), month.getMonth() + n, 1));

    const disconnectGoogle = async () => {
        if (!window.confirm('取消連接 Google 日曆？TeaTime 會向 Google 撤銷授權，並刪除保存的授權。')) return;
        try {
            await disconnectFreeBusy();
            setConnected(false);
            setBusy([]);
            setNotice({ type: 'info', text: '已取消連接 Google 日曆，TeaTime 不再讀取你的忙碌時段。' });
        } catch (e) {
            setNotice({ type: 'error', error: e });
        }
    };

    const connectGoogle = async () => {
        try {
            await connectFreeBusy();
            setConnected(true);
            setNotice({ type: 'ok', text: '已連接 Google 日曆：灰色的「忙碌」是你 Google 日曆裡有事的時段，只看得到忙不忙，看不到行程內容。排課時撞到也會提醒你。下次登入不用再連接。' });
        } catch (e) {
            setNotice({ type: 'error', error: e });
        }
    };

    return (
        <div className="max-w-6xl mx-auto">
            {/* 排課在「管理學生」的學生資料裡做，這裡只看課表 */}
            <PageHeader title="行事曆" desc="所有學生的課表；要排課請到「管理學生」，點學生後按「新增課程」">
                {connected ? (
                    <span className="flex items-center gap-2">
                        <span className="flex items-center gap-1 text-sm font-sans text-[#5E8A62]"><CalendarCheck className="w-4 h-4" />已連接 Google 日曆</span>
                        <button onClick={disconnectGoogle} className="text-xs font-sans text-[#B3B0A6] hover:text-[#BA8781] underline">取消連接</button>
                    </span>
                ) : (
                    <Btn variant="ghost" onClick={connectGoogle} title="只讀取有空／忙碌，看不到行程內容">
                        <CalendarCheck className="w-4 h-4" />連接 Google 日曆（只看忙碌時段）
                    </Btn>
                )}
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
                    <div className="flex items-center gap-3">
                        <span className="flex items-center gap-1 text-xs font-sans text-[#5D5963]"><span className="w-2.5 h-2.5 rounded-sm" style={{ backgroundColor: MODE_COLOR.online }} />線上</span>
                        <span className="flex items-center gap-1 text-xs font-sans text-[#5D5963]"><span className="w-2.5 h-2.5 rounded-sm" style={{ backgroundColor: MODE_COLOR.offline }} />實體</span>
                        <ToolBadge server="calendar" tool="list_classes" />
                    </div>
                </div>

                <ErrorBox error={error} />
                {loading && !data ? <Loading /> : (
                    <div className="grid grid-cols-7 border-t border-l border-[#E8E6E1] rounded-lg overflow-hidden">
                        {WEEKDAYS.map(w => (
                            <div key={w} className="text-center text-xs font-sans text-[#8299A8] py-1.5 border-r border-b border-[#E8E6E1] bg-[#F4F4F1]">{w}</div>
                        ))}
                        {cells.map(d => {
                            const list = byDay[dayKey(d)] || [];
                            const busyList = busyByDay[dayKey(d)] || [];
                            const inMonth = d.getMonth() === month.getMonth();
                            const isToday = dayKey(d) === todayKey;
                            return (
                                <button key={d.toISOString()} type="button" onClick={() => setOpenDay(d)}
                                        className={`relative text-left min-h-20 sm:min-h-28 p-1 sm:p-1.5 border-r border-b border-[#E8E6E1] hover:bg-[#F4F4F1]/70 transition-colors ${inMonth ? 'bg-white' : 'bg-[#FAFAF8]'}`}>
                                    {isToday && <span className="absolute inset-0.5 rounded-md border-2 border-[#8299A8] pointer-events-none" />}
                                    <div className={`text-xs font-sans mb-1 ${inMonth ? 'text-[#5D5963]' : 'text-[#C9C6BE]'}`}>{d.getDate()}</div>
                                    {/* 手機只顯示色點，平板以上顯示時間和學生 */}
                                    <div className="flex flex-wrap gap-1 sm:hidden">
                                        {list.map(c => <span key={c.id} className="w-1.5 h-1.5 rounded-full" style={{ backgroundColor: colorOf(c) }} />)}
                                        {busyList.map((b, i) => <span key={'b' + i} className="w-1.5 h-1.5 rounded-full bg-[#C9C6BE]" />)}
                                    </div>
                                    <div className="hidden sm:block space-y-1">
                                        {list.slice(0, 3).map(c => (
                                            <div key={c.id} className="rounded px-1.5 py-0.5 text-[11px] font-sans text-white truncate" style={{ backgroundColor: colorOf(c) }}>
                                                {fmtTime(c.start)} {c.studentName}
                                            </div>
                                        ))}
                                        {list.length > 3 && <div className="text-[11px] font-sans text-[#8299A8]">還有 {list.length - 3} 堂</div>}
                                        {busyList.slice(0, 2).map((b, i) => (
                                            <div key={'b' + i} className="rounded px-1.5 py-0.5 text-[11px] font-sans text-[#8C897F] bg-[#ECEAE4] truncate">忙碌 {fmtTime(b.start)}</div>
                                        ))}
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
                    busy={busyByDay[dayKey(openDay)] || []}
                    onClose={() => setOpenDay(null)}
                    onStartClass={(c) => onStartClass({ studentId: c.studentId, classId: c.id, materialId: c.materialId })}
                />
            )}

        </div>
    );
}

// 點某一天：列出這天每堂課的詳細資料，按「上課」才進視訊頁面
// 點某一天跳出的視窗：那天的課＋忙碌時段
function DayDetail({ day, classes, busy, onClose, onStartClass }) {
    const now = useNow();
    return (
        <div className="fixed inset-0 z-40 bg-black/30 flex items-center justify-center p-4" onClick={onClose}>
            <div className="morandi-card w-full max-w-md p-5 max-h-[85vh] overflow-auto" onClick={e => e.stopPropagation()}>
                <div className="flex items-start justify-between mb-4">
                    <div className="font-bold text-[#5D5963]">
                        {day.toLocaleDateString('zh-TW', { month: 'long', day: 'numeric', weekday: 'long' })}
                    </div>
                    <button onClick={onClose} aria-label="關閉" className="text-[#B3B0A6] hover:text-[#5D5963]"><X className="w-4 h-4" /></button>
                </div>

                {busy.length > 0 && (
                    <div className="mb-3 space-y-1.5">
                        {busy.map((b, i) => (
                            <div key={i} className="flex items-center gap-2 rounded-lg bg-[#ECEAE4] px-3 py-2 text-xs font-sans text-[#8C897F]">
                                <Lock className="w-3.5 h-3.5" />Google 日曆：忙碌 {fmtTime(b.start)} – {fmtTime(b.end)}（看不到行程內容）
                            </div>
                        ))}
                    </div>
                )}
                {classes.length === 0 ? (
                    <div className="text-sm font-sans text-[#B3B0A6] py-4 text-center">這天沒有排課</div>
                ) : (
                    <div className="space-y-3">
                        {classes.map(c => (
                            <div key={c.id} className="rounded-lg border border-[#E8E6E1] overflow-hidden">
                                <div className="h-1.5" style={{ backgroundColor: colorOf(c) }} />
                                <div className="p-3 space-y-1.5">
                                    <div className="flex items-center justify-between gap-2">
                                        <div className="font-bold text-[#5D5963]">{c.studentName}</div>
                                        <span className="text-xs font-sans rounded-full px-2 py-0.5 text-white" style={{ backgroundColor: colorOf(c) }}>{c.subject}</span>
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
                                            <JoinButton cls={c} now={now} onJoin={() => onStartClass(c)} />
                                        </div>
                                    )}
                                </div>
                            </div>
                        ))}
                    </div>
                )}

            </div>
        </div>
    );
}
