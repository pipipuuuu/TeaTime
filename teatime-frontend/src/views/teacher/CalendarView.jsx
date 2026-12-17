// ======================================================================
// 檔案：teatime-frontend/src/views/teacher/CalendarView.jsx
// 這是什麼：老師端「行事曆」頁。月曆上顯示所有課（線上藍、實體紅），點一天看那天的課，可以直接開始上課。
//          有連接 Google 日曆的話，也會顯示老師其他行程的「忙碌時段」（只有時間，看不到內容）。
//          訪客示範老師沒辦法自己連接；資料庫裡有幫他接好的日曆時（demo 用）也會顯示，但沒有「取消連接」。
// 用到的 MCP 工具：calendar/list_classes（訪客的忙碌時段也從這裡拿）、calendar/get_travel_settings（訪客有沒有接日曆）
// ======================================================================
import { useEffect, useMemo, useState } from 'react';
import { ChevronLeft, ChevronRight, Video, CalendarCheck, MapPin, X, Clock, BookOpen, Lock, ExternalLink, Sun, CalendarX } from 'lucide-react';
import { cancelClass, canCancel } from './cancelClass.js';
import { calendarEventsAllowed, calendarIsDemo, connectFreeBusy, disconnectFreeBusy, fetchBusy, freeBusyConnected, loadCalendarStatus } from '../../auth/google.js';
import { useTool } from '../../mcp/useTool.js';
import { PageHeader, ToolBadge, Loading, ErrorBox, Btn, fmtTime, JoinButton, useNow } from './ui.jsx';
import { confirmDialog } from '../../../components/ConfirmDialog.jsx';

const WEEKDAYS = ['一', '二', '三', '四', '五', '六', '日'];
// 線上課是藍色、實體課是紅色
export const MODE_COLOR = { online: '#5B7FA6', offline: '#C0605A' };
const colorOf = (c) => MODE_COLOR[c.mode === 'offline' ? 'offline' : 'online'];

// 這堂課用的教材：雲端教材可以直接點開；沒有就寫「沒有」
export function MaterialLine({ c }) {
    const label = c.materialId ? (c.materialTitle || '教材已刪除') : c.noMaterial ? '不用（螢幕分享／口頭講解）' : '沒有';
    return (
        <span className="flex items-center gap-1 min-w-0">
            <BookOpen className="w-3.5 h-3.5 flex-shrink-0" /><span className="whitespace-nowrap flex-shrink-0">教材：</span>
            {c.materialLink ? (
                <a href={c.materialLink} target="_blank" rel="noreferrer" onClick={e => e.stopPropagation()}
                   className="underline hover:text-[#5D5963] truncate inline-flex items-center gap-0.5" title="在 Google 雲端開啟">
                    {label}<ExternalLink className="w-3 h-3 flex-shrink-0" />
                </a>
            ) : <span className={`truncate ${c.materialId ? '' : 'text-[#B3B0A6]'}`}>{label}</span>}
        </span>
    );
}

// 實體課的地點：點了用 Google 地圖打開
export function PlaceLine({ c }) {
    if (c.mode !== 'offline') return <span className="flex items-center gap-1"><Video className="w-3.5 h-3.5" />線上</span>;
    return (
        <span className="flex items-center gap-1 min-w-0">
            <MapPin className="w-3.5 h-3.5 flex-shrink-0" />實體{c.location ? '・' : ''}
            {c.location && (
                <a href={`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(c.location)}`} target="_blank" rel="noreferrer"
                   onClick={e => e.stopPropagation()} className="underline hover:text-[#5D5963] truncate" title="在 Google 地圖開啟">{c.location}</a>
            )}
        </span>
    );
}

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

    const { data, error, loading, reload } = useTool('calendar', 'list_classes', range);

    // Google 日曆只讀「忙碌時段」：看不到老師私人行程的內容，只知道那段時間有事
    const [connected, setConnected] = useState(freeBusyConnected);
    const [eventsOk, setEventsOk] = useState(calendarEventsAllowed);  // 有沒有讓 TeaTime 讀行程地點（排新學生算交通）
    const [demo, setDemo] = useState(calendarIsDemo);  // 訪客示範老師：日曆是事先接好的，不能取消連接
    const [busy, setBusy] = useState([]);
    // 之前連接過就不用再連：後端保存了授權，打開行事曆時問一下
    useEffect(() => { loadCalendarStatus().then(c => { setConnected(c); setEventsOk(calendarEventsAllowed()); setDemo(calendarIsDemo()); }); }, []);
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
    // 今日課程：不管月曆翻到哪個月，都看今天的課
    const todayRange = useMemo(() => {
        const d = new Date(); d.setHours(0, 0, 0, 0);
        const e = new Date(d); e.setDate(e.getDate() + 1);
        return { date_from: d.toISOString(), date_to: e.toISOString() };
    }, []);
    const today = useTool('calendar', 'list_classes', todayRange);
    // 取消一堂課：今日課程、月曆、點開的那天都重新整理
    const onCancel = async (c) => {
        try {
            if (await cancelClass(c)) {
                setNotice({ type: 'ok', text: `已取消 ${c.studentName} ${fmtTime(c.start)} 的${c.subject}課，學生的課表也會拿掉。` });
                reload(); today.reload();
            }
        } catch (e) { setNotice({ type: 'error', error: e }); }
    };
    const shiftMonth = (n) => setMonth(new Date(month.getFullYear(), month.getMonth() + n, 1));

    const disconnectGoogle = async () => {
        if (!(await confirmDialog('要取消連接 Google 日曆嗎？', { detail: 'TeaTime 會向 Google 撤銷授權，並刪除保存的授權。', okText: '取消連接', cancelText: '先不要' }))) return;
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
            const { events } = await connectFreeBusy();
            setConnected(true);
            setEventsOk(events);
            setNotice({ type: 'ok', text: '已連接 Google 日曆：灰色的「忙碌」是你 Google 日曆裡有事的時段，排課時撞到也會提醒你。下次登入不用再連接。' +
                (events ? '\n也可以讀行程的時間和地點了：在 AI 助理問「我要接新學生，在○○上課，哪幾天可以？」，會用 Google 地圖算你從前一個行程過去要多久（行程內容只在那次計算用，不會存起來）。'
                    : '\n你沒有勾「查看日曆中的活動」，所以只看得到忙不忙；AI 助理排新學生時，交通時間會先抓 30 分鐘。') });
        } catch (e) {
            setNotice({ type: 'error', error: e });
        }
    };

    return (
        <div className="max-w-6xl mx-auto">
            {/* 排課在「管理學生」的學生資料裡做，這裡只看課表 */}
            <PageHeader title="行事曆" desc="所有學生的課表；要排課請到「管理學生」，點學生後按「新增課程」">
                {connected ? (
                    <span className="flex flex-wrap items-center gap-2">
                        <span className="flex items-center gap-1 text-sm font-sans text-[#5E8A62]"><CalendarCheck className="w-4 h-4" />已連接 Google 日曆{eventsOk ? '（含行程地點）' : '（只看忙碌時段）'}</span>
                        {!eventsOk && !demo && <button onClick={connectGoogle} title="AI 助理排新學生時，才知道你前一個行程在哪、算得出交通時間"
                                                       className="text-xs font-sans text-[#8299A8] hover:underline">讓 TeaTime 讀行程地點</button>}
                        {!demo && <button onClick={disconnectGoogle} className="text-xs font-sans text-[#B3B0A6] hover:text-[#BA8781] underline">取消連接</button>}
                    </span>
                ) : (
                    <Btn variant="ghost" onClick={connectGoogle} title="一定要：有空／忙碌。可以不勾：行程的時間和地點（排新學生算交通時間用）">
                        <CalendarCheck className="w-4 h-4" />連接 Google 日曆
                    </Btn>
                )}
            </PageHeader>

            {notice && (
                <div className="mb-4 flex items-start justify-between gap-2">
                    {notice.type === 'error' ? <ErrorBox error={notice.error} /> : (
                        <div className={`text-sm font-sans whitespace-pre-line rounded-lg px-3 py-2 border ${notice.type === 'ok' ? 'bg-[#9CB39E]/10 border-[#9CB39E]/40 text-[#5D5963]' : 'bg-[#8299A8]/10 border-[#8299A8]/30 text-[#5D5963]'}`}>{notice.text}</div>
                    )}
                    <button onClick={() => setNotice(null)} className="text-[#B3B0A6]"><X className="w-4 h-4" /></button>
                </div>
            )}

            <TodayClasses data={today.data} loading={today.loading} error={today.error} onCancel={onCancel}
                          onStartClass={(c) => onStartClass({ studentId: c.studentId, classId: c.id, materialId: c.materialId, noMaterial: c.noMaterial, subject: c.subject })} />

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
                                            <div key={c.id} className="rounded px-1.5 py-0.5 text-[12.5px] font-sans text-white truncate" style={{ backgroundColor: colorOf(c) }}>
                                                {fmtTime(c.start)} {c.studentName}
                                            </div>
                                        ))}
                                        {list.length > 3 && <div className="text-[12.5px] font-sans text-[#8299A8]">還有 {list.length - 3} 堂</div>}
                                        {busyList.slice(0, 2).map((b, i) => (
                                            <div key={'b' + i} className="rounded px-1.5 py-0.5 text-[12.5px] font-sans text-[#8C897F] bg-[#ECEAE4] truncate">忙碌 {fmtTime(b.start)}</div>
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
                    onCancel={onCancel}
                    onStartClass={(c) => onStartClass({ studentId: c.studentId, classId: c.id, materialId: c.materialId, noMaterial: c.noMaterial, subject: c.subject })}
                />
            )}

        </div>
    );
}

// 行事曆最上面：今天的課，每堂寫出用的教材，線上課到時間可以直接上課
function TodayClasses({ data, loading, error, onStartClass, onCancel }) {
    const now = useNow();
    const list = data?.classes || [];
    return (
        <div className="morandi-card p-4 mb-4">
            <div className="flex items-center justify-between mb-3">
                <div className="font-bold text-[#5D5963] flex items-center gap-1.5">
                    <Sun className="w-4 h-4 text-[#C9A96E]" />今日課程
                    <span className="text-xs font-sans font-normal text-[#8299A8]">{new Date().toLocaleDateString('zh-TW', { month: 'long', day: 'numeric', weekday: 'short' })}</span>
                </div>
                {list.length > 0 && <span className="text-xs font-sans text-[#8299A8]">共 {list.length} 堂</span>}
            </div>
            <ErrorBox error={error} />
            {/* 框框固定高度：一次看得到兩堂（並排），更多的在框內捲動 */}
            <div className={`${TODAY_H} overflow-y-auto pr-1`}>
            {loading && !data ? <Loading /> : list.length === 0 ? (
                <div className="h-full flex items-center justify-center text-sm font-sans text-[#B3B0A6]">今天沒有課</div>
            ) : (
                <div className="grid gap-2 sm:grid-cols-2">
                    {list.map(c => {
                        const ended = new Date(c.end) < now;
                        return (
                            <div key={c.id} className={`flex rounded-lg border border-[#E8E6E1] overflow-hidden ${ended ? 'opacity-60' : ''}`}>
                                <div className="w-1.5 flex-shrink-0" style={{ backgroundColor: colorOf(c) }} />
                                <div className="flex-1 min-w-0 p-3 space-y-1">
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
                                    {(canCancel(c, now) || (c.mode === 'online' && !ended)) && (
                                        <div className="flex items-center justify-end gap-2 pt-1">
                                            {canCancel(c, now) && <CancelBtn onClick={() => onCancel(c)} />}
                                            {c.mode === 'online' && !ended && <JoinButton cls={c} now={now} onJoin={() => onStartClass(c)} />}
                                        </div>
                                    )}
                                </div>
                            </div>
                        );
                    })}
                </div>
            )}
            </div>
        </div>
    );
}

// 今日課程框框的高度：大約一排課程卡片（手機一次一張、電腦並排兩張）
const TODAY_H = 'h-[9.5rem]';

function CancelBtn({ onClick }) {
    return (
        <button type="button" onClick={onClick} title="取消這堂課"
                className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs font-sans text-[#B3B0A6] hover:text-[#BA8781] hover:bg-[#BA8781]/10">
            <CalendarX className="w-3.5 h-3.5" />取消課程
        </button>
    );
}

// 點某一天：列出這天每堂課的詳細資料，按「上課」才進視訊頁面
// 點某一天跳出的視窗：那天的課＋忙碌時段
function DayDetail({ day, classes, busy, onClose, onStartClass, onCancel }) {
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
                                        <PlaceLine c={c} />
                                        <MaterialLine c={c} />
                                    </div>
                                    {(canCancel(c, now) || c.mode === 'online') && (
                                        <div className="flex items-center justify-end gap-2 pt-1">
                                            {canCancel(c, now) && <CancelBtn onClick={() => onCancel(c)} />}
                                            {c.mode === 'online' && <JoinButton cls={c} now={now} onJoin={() => onStartClass(c)} />}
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
