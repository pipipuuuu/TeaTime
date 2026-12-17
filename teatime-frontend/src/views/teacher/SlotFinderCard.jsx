// ======================================================================
// 檔案：teatime-frontend/src/views/teacher/SlotFinderCard.jsx
// 這是什麼：AI 助理的「接新學生」，分三步：
//   1. NewStudentCard：先問老師每堂上多久、想排在什麼時段、在哪裡上（老師話裡講了的先填好），
//      直接呼叫 MCP 工具 calendar/find_new_student_slots（不經過 AI：AI 額度用完也能排）。
//   2. SlotFinderCard：時段圖。每一天的 Google 日曆行程（灰）、TeaTime 的課（珊瑚色）、交通（奶油色）、
//      可以上課的時間（淡淡的灰藍）。點圖上淡藍的地方、或上面的建議，就選好時間（只能選整點、半點）。
//   3. AddClassForm：選好時間後填加課資料（學生、科目、主題、每週排幾週、地點），先用同樣的條件
//      再查一次要排的那幾週（含交通），老師核准後逐堂呼叫 calendar/create_class。
//   AI 自己呼叫 find_new_student_slots 時，回答下面也是畫這張圖（資料是後端程式算好的，AI 沒有改過）。
// 顏色：照老師 12/18 給的色票（灰藍 #7B94A5、霧藍 #CDD9DB、淺灰 #E0DEE1、珊瑚 #E58C84、奶油 #F6E9DF），
//   交通不要斜線條紋（老師：很醜）。這五個顏色明度很接近，dataviz 的 validate_palette 檢查「只看顏色」分不清楚
//   （霧藍和淺灰 ΔE 只有 3），所以每一種格子還要用「形狀」分：TeaTime 的課＝左邊珊瑚色實線、Google 行程＝左邊灰色實線、
//   交通＝奶油色沒有邊線、可以上課＝虛線框、選好的時段＝實心灰藍；每一格都有字和滑鼠說明，上面另外用文字列出讀到的行程。
// ======================================================================
import { Fragment, useMemo, useState } from 'react';
import { MapPin, ExternalLink, AlertTriangle, Check, Minus, X, Loader, Search, CalendarPlus, Pencil } from 'lucide-react';
import { callTool } from '../../mcp/client.js';
import { useTool } from '../../mcp/useTool.js';
import { ApprovalDialog, Btn } from './ui.jsx';
import { friendlyError } from '../../errors.js';
import { parseNewStudentText } from './newStudentText.js';

const SLATE = '#7B94A5';         // 灰藍：選好的時段（實心）、可以上課的虛線框
const SLATE_INK = '#4E6575';     // 霧藍底上的字（對比 4.7）
const MIST = '#CDD9DB';          // 霧藍：可以上課（淡）、推薦
const CORAL = '#E58C84';         // 珊瑚：TeaTime 已經排的課
const CORAL_INK = '#A9554C';     // 珊瑚色的字（白底對比 5.1）
const CREAM = '#F6E9DF';         // 奶油：交通、提醒框
const WARM_INK = '#80503D';      // 奶油底上的字、提醒的圖示（交通格對比 4.9）
const GRAY = '#E0DEE1';          // 淺灰：Google 日曆的行程
const GRAY_EDGE = '#A9A6AE';
const INK = '#5D5963';
const HOUR_PX = 36;
const WD = '一二三四五六日';       // 後端的星期：0＝週一 … 6＝週日
const hm = (m) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
const toMin = (t) => { const [h, m] = String(t || '0:0').split(':').map(Number); return h * 60 + (m || 0); };
const FREE = { backgroundColor: `${MIST}80`, border: `1px dashed ${SLATE}`, color: SLATE_INK };
const CLASS = { backgroundColor: `${CORAL}59`, borderLeft: `3px solid ${CORAL}`, color: INK };
const GOOGLE = { backgroundColor: GRAY, borderLeft: `3px solid ${GRAY_EDGE}`, color: INK };
const TRAVEL = { backgroundColor: '#F2DFD0', border: '1px solid #DDBBA2', color: WARM_INK };   // 奶油色深一點（原色在白底上看不到）；不要斜線條紋
const dur = (m) => (m % 60 ? (m > 60 ? `${Math.floor(m / 60)} 小時 ${m % 60} 分` : `${m} 分鐘`) : `${m / 60} 小時`);
const lessonText = (m) => (m === 90 ? '1.5 小時' : m === 150 ? '2.5 小時' : dur(m));

// 日期（YYYY-MM-DD）的加減、顯示：用 UTC 中午算，不受電腦時區影響
const dayObj = (s) => new Date(`${s}T12:00:00Z`);
const addDays = (s, n) => { const d = dayObj(s); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const mdOf = (s) => { const d = dayObj(s); return `${d.getUTCMonth() + 1}/${d.getUTCDate()}（${'日一二三四五六'[d.getUTCDay()]}）`; };
const pyWeekday = (s) => (dayObj(s).getUTCDay() + 6) % 7;
const tomorrow = () => { const d = new Date(Date.now() + 8 * 3600000); d.setUTCDate(d.getUTCDate() + 1); return d.toISOString().slice(0, 10); };

const STATUS = {
    all: { icon: Check, text: '每週都可以', color: SLATE_INK, bg: `${MIST}59` },
    some: { icon: Minus, text: '部分週可以', color: WARM_INK, bg: `${CREAM}B3` },
    none: { icon: X, text: '排不下', color: '#8C8892', bg: '#F4F4F1' },
};
const HALF_HOURS = Array.from({ length: 36 }, (_, i) => hm(6 * 60 + i * 30));   // 06:00 … 23:30
const LESSONS = [60, 90, 120, 150, 180];

// ---------------------------------------------------------------- 第 1 步：問老師
export function NewStudentCard({ question, onDone }) {
    const settingsRes = useTool('calendar', 'get_travel_settings', {});
    const s = settingsRes.data;
    const [f, setF] = useState(() => ({
        minutes: 90, mode: '', location: '', travel: '', weekdays: [], wdFrom: '17:00', weFrom: '09:00', latest: '22:00', weeks: 2, home: '',
        ...parseNewStudentText(question || ''),
    }));
    const set = (k, v) => setF(x => ({ ...x, [k]: v }));
    const [editHome, setEditHome] = useState(false);
    const [open, setOpen] = useState(true);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    const [result, setResult] = useState(null);
    const travel = f.travel || s?.travelMode || 'transit';
    const travelLabel = s?.modes?.find(x => x.id === travel)?.label || '';
    const missing = [!f.minutes && '每堂上多久', !f.mode && '在哪裡上', f.mode === 'offline' && !f.location.trim() && '上課地點',
        toMin(f.latest) - Math.min(toMin(f.wdFrom), toMin(f.weFrom)) < f.minutes && '時段（最早到最晚排不下一堂）'].filter(Boolean);

    const search = async () => {
        setBusy(true); setError('');
        try {
            if (f.home.trim()) {   // 老師填了住家地址：記在老師的帳號（只影響自己，不用核准）
                await callTool('calendar', 'save_travel_settings', { home_address: f.home.trim() });
                settingsRes.reload(); setEditHome(false); set('home', '');
            }
            const r = await callTool('calendar', 'find_new_student_slots', {
                location: f.mode === 'offline' ? f.location.trim() : '', mode: f.mode, minutes: f.minutes, weeks: f.weeks, travel_mode: travel,
                weekday_earliest: f.wdFrom, weekend_earliest: f.weFrom, latest: f.latest, ...(f.weekdays.length && { weekdays: f.weekdays }),
            }, { noCache: true });
            setResult({ ...r, key: Date.now() });
            setOpen(false);
        } catch (e) { setError(friendlyError(e)); }
        setBusy(false);
    };

    const input = 'border border-[#B3B0A6] rounded-lg px-2.5 py-1.5 text-sm font-sans focus:outline-none focus:border-[#8299A8] bg-white';
    const label = 'block text-xs font-sans text-[#8299A8] mb-1';
    const chip = (on) => `text-xs font-sans rounded-full px-3 py-1 border ${on ? 'bg-[#8299A8] border-[#8299A8] text-white' : 'border-[#B3B0A6] text-[#5D5963] hover:bg-[#F4F4F1] bg-white'}`;
    const toggleDay = (d) => set('weekdays', f.weekdays.includes(d) ? f.weekdays.filter(x => x !== d) : [...f.weekdays, d].sort());
    const timeSel = (k) => (
        <select className={input} value={f[k]} onChange={e => set(k, e.target.value)}>
            {HALF_HOURS.map(t => <option key={t}>{t}</option>)}
        </select>
    );
    const g = s?.googleCalendar;

    return (
        <div className="w-full max-w-3xl space-y-2">
            {open ? (
                <div className="bg-[#F4F4F1] rounded-2xl p-4 space-y-3 text-[#5D5963]">
                    <div className="flex items-center gap-2 font-bold text-sm"><MapPin className="w-4 h-4 text-[#8299A8]" />接新學生：先告訴我這幾件事</div>

                    <div>
                        <span className={label}>每堂上多久 *</span>
                        <div className="flex flex-wrap gap-1.5">
                            {LESSONS.map(n => <button key={n} type="button" className={chip(f.minutes === n)} onClick={() => set('minutes', n)}>{lessonText(n)}</button>)}
                        </div>
                    </div>

                    <div>
                        <span className={label}>想排在什麼時段（星期幾沒選＝每天都看）</span>
                        <div className="flex flex-wrap gap-1.5 mb-1.5">
                            {[1, 2, 3, 4, 5, 6, 7].map(d => <button key={d} type="button" className={chip(f.weekdays.includes(d))} onClick={() => toggleDay(d)}>週{WD[d - 1]}</button>)}
                        </div>
                        <div className="flex flex-wrap items-center gap-1.5 text-xs">
                            <span>平日</span>{timeSel('wdFrom')}<span>起，週末</span>{timeSel('weFrom')}<span>起，最晚</span>{timeSel('latest')}<span>要下課</span>
                        </div>
                    </div>

                    <div>
                        <span className={label}>在哪裡上 *</span>
                        <div className="flex flex-wrap gap-1.5">
                            <button type="button" className={chip(f.mode === 'offline')} onClick={() => set('mode', 'offline')}>實體（去學生家、咖啡廳…）</button>
                            <button type="button" className={chip(f.mode === 'online')} onClick={() => set('mode', 'online')}>線上（在家開電腦上）</button>
                        </div>
                        {f.mode === 'offline' && <input className={`${input} w-full mt-1.5`} value={f.location} maxLength={120} onChange={e => set('location', e.target.value)}
                                                        placeholder="地址或店名，例如：新莊 路易莎 中正門市、新北市新莊區中正路 510 號" />}
                    </div>

                    <div className="grid sm:grid-cols-2 gap-3">
                        <div>
                            <span className={label}>怎麼移動（算交通時間）</span>
                            <div className="flex flex-wrap gap-1.5">
                                {(s?.modes || []).map(x => <button key={x.id} type="button" className={chip(travel === x.id)} onClick={() => set('travel', x.id)}>{x.label}</button>)}
                            </div>
                        </div>
                        <div>
                            <span className={label}>看接下來幾週</span>
                            <div className="flex flex-wrap gap-1.5">
                                {[1, 2, 4].map(n => <button key={n} type="button" className={chip(f.weeks === n)} onClick={() => set('weeks', n)}>{n} 週</button>)}
                            </div>
                        </div>
                    </div>

                    <div className="text-xs">
                        {s && !s.homeAddress || editHome ? (
                            <input className={`${input} w-full`} value={f.home} maxLength={200} onChange={e => set('home', e.target.value)}
                                   placeholder="住家地址（選填，會記在您的帳號）：那天前面沒有行程時從家裡出發、線上課在家上" />
                        ) : s?.homeAddress ? (
                            <span className="text-[#8299A8]">住家：{s.homeAddress}<button type="button" className="ml-1.5 underline" onClick={() => setEditHome(true)}>改</button></span>
                        ) : null}
                    </div>

                    {s && (
                        <div className="text-xs text-[#8299A8] leading-relaxed">
                            {g?.connected
                                ? `會看 TeaTime 的課和 Google 日曆${g.events ? '的行程（含地點）' : '的忙碌時段'}。`
                                : <span className="text-[#80503D]">還沒連接 Google 日曆，只會看 TeaTime 的課（到「行事曆」按「連接 Google 日曆」，學校課表等行程才會算進來）。</span>}
                            {!s.mapsReady && <span className="text-[#80503D]"> Google 地圖還沒設定，交通時間會先抓 30 分鐘。</span>}
                        </div>
                    )}

                    {error && <div className="text-xs text-[#BA8781]">{error}</div>}
                    <div className="flex items-center justify-end gap-2">
                        {missing.length > 0 && <span className="text-xs text-[#BA8781] mr-auto">還要選：{missing.join('、')}</span>}
                        <Btn variant="ghost" className="!py-1.5 text-xs" disabled={busy} onClick={() => onDone(null)}>不排了</Btn>
                        <Btn className="!py-1.5 text-xs" disabled={busy || missing.length > 0} onClick={search}>
                            {busy ? <Loader className="w-3.5 h-3.5 animate-spin" /> : <Search className="w-3.5 h-3.5" />}{busy ? '查行程、算交通中…' : '查可以排的時段'}</Btn>
                    </div>
                </div>
            ) : (
                <div className="flex flex-wrap items-center gap-x-2 text-xs text-[#8299A8]">
                    <span>每堂 {lessonText(f.minutes)}・{f.mode === 'online' ? '線上（在家）' : f.location}・{travelLabel}
                        ・{f.weekdays.length ? f.weekdays.map(d => `週${WD[d - 1]}`).join('、') : '每天'}（平日 {f.wdFrom} 起、週末 {f.weFrom} 起、{f.latest} 前下課）</span>
                    <button type="button" className="inline-flex items-center gap-0.5 underline" onClick={() => setOpen(true)}><Pencil className="w-3 h-3" />改條件</button>
                </div>
            )}
            {result?.chart && <SlotFinderCard key={result.key} data={result.chart} summary={result.summary} onDone={onDone} />}
        </div>
    );
}

// 這一天 t 開始上課行不行（後端算好的可以上課區間，開始時間都是整點、半點）
const okAt = (d, t) => d.free.some(f => f.firstStart <= t && t <= f.lastStart);
const startsOf = (d) => d.free.flatMap(f => Array.from({ length: (f.lastStart - f.firstStart) / 30 + 1 }, (_, i) => f.firstStart + i * 30));
function whyNot(d, t, minutes) {
    const e = t + minutes;
    const hit = d.busy.filter(b => b.from < e && b.to > t);
    if (hit.length) return `撞到 ${hit.map(b => `${hm(b.from)}–${hm(b.to)} ${b.label}`).join('、')}`;
    if (t < d.window[0] || e > d.window[1]) return `超出想排的時段（${hm(d.window[0])}–${hm(d.window[1])}）`;
    return '加上交通時間，趕不上前後的行程';
}

// ---------------------------------------------------------------- 第 2 步：時段圖
export default function SlotFinderCard({ data, summary, onDone, done }) {
    const days = useMemo(() => data?.days || [], [data]);
    const suggestions = data?.suggestions || [];
    const minutes = data?.lessonMinutes || 90;
    const [week, setWeek] = useState(0);
    const [hover, setHover] = useState(null);
    const [sel, setSel] = useState(null);   // { date, weekday, start }
    const weeks = useMemo(() => {
        const out = [];
        for (let i = 0; i < days.length; i += 7) out.push(days.slice(i, i + 7));
        return out;
    }, [days]);
    if (!days.length) return null;
    const shown = weeks[Math.min(week, weeks.length - 1)] || [];
    // 圖的時間範圍：最早可以排的時間往前 1 小時，到最晚下課；當天的行程（學校課表等）一定都畫得到（整天的行程除外）
    // （12/17 線上：行程在排課時段外面，圖上看不到讀到了哪些行程）
    const spans = days.flatMap(d => d.busy.filter(b => b.to - b.from < 24 * 60));
    const viewStart = Math.max(0, Math.floor(Math.min(...days.map(d => d.window[0] - 60), ...spans.map(b => b.from)) / 60) * 60);
    const viewEnd = Math.min(24 * 60, Math.ceil(Math.max(...days.map(d => d.window[1]), ...spans.map(b => b.to)) / 60) * 60);
    const hp = viewEnd - viewStart > 14 * 60 ? 26 : HOUR_PX;   // 範圍很大時每小時畫矮一點
    const height = ((viewEnd - viewStart) / 60) * hp;
    const y = (m) => ((Math.max(viewStart, Math.min(viewEnd, m)) - viewStart) / 60) * hp;
    const byLabel = Object.fromEntries(days.map(d => [d.label, d]));
    const top = suggestions.find(s => s.rank === 1);
    const selDay = sel && days.find(d => d.date === sel.date);
    const canPick = !done && !!onDone;

    const pick = (d, t) => {
        if (!canPick) return;
        setSel({ date: d.date, weekday: d.weekday, start: t });
        setWeek(Math.floor(days.indexOf(d) / 7));
    };
    const pickSuggestion = (s) => { const d = byLabel[s.okDates?.[0]]; if (d && s.start) pick(d, toMin(s.start)); };
    // 點淡藍的地方：點到的位置（往前取整點、半點）當開始時間，超出可以開始的範圍就靠到最近的
    const clickFree = (d, f, e) => {
        const col = e.currentTarget.parentElement.getBoundingClientRect();
        const m = viewStart + ((e.clientY - col.top) / hp) * 60;
        pick(d, Math.max(f.firstStart, Math.min(f.lastStart, Math.floor(m / 30) * 30)));
    };

    // labelAt：字放在上面（top）、下面（bottom），或不寫字（none，被推薦、選好的時段蓋住時）；
    //   always：格子太矮放不下字時，字改成小標籤浮在格子中間（交通時間一定要看得到，老師 12/18）
    const block = (key, from, to, style, label, detail, extra = '', onClick, labelAt = 'top') => {
        if (to <= viewStart || from >= viewEnd) return null;
        const t = y(from) + 1, h = Math.max(2, y(to) - y(from) - 2);   // 上下各留 1px，前後的格子不會黏在一起
        const tag = labelAt === 'always' && h < 14;
        return (
            <div key={key} title={detail} onMouseEnter={() => setHover(detail)} onMouseLeave={() => setHover(null)} onClick={onClick}
                 className={`absolute left-1 right-1 rounded-[4px] ${tag ? 'overflow-visible z-[5]' : 'overflow-hidden'} px-1 text-[10.5px] leading-tight ${onClick ? 'cursor-pointer hover:brightness-95' : ''} ${extra}`}
                 style={{ top: t, height: h, ...style }}>
                {tag
                    ? <span className="absolute right-1 top-1/2 -translate-y-1/2 whitespace-nowrap rounded px-1 py-px text-[9.5px] leading-none"
                            style={{ backgroundColor: style.backgroundColor, border: style.border, color: style.color }}>{label}</span>
                    : h >= 14 && labelAt !== 'none' && <span className={`block truncate ${labelAt === 'bottom' ? 'absolute left-1 right-1 bottom-0.5' : ''}`}>{label}</span>}
            </div>
        );
    };
    // 淡藍「可以上課」的字放哪裡：上面被推薦／選好的時段蓋住就放下面，下面也不夠就不寫（推薦的框自己有字）
    const freeLabelAt = (f, over) => {
        if (!over || over[1] <= f.from || over[0] >= f.to || over[0] - f.from >= 30) return 'top';
        return f.to - over[1] >= 30 ? 'bottom' : 'none';
    };

    return (
        <div className="w-full bg-white border border-[#E8E6E1] rounded-2xl p-4 space-y-3 text-[#5D5963] font-sans">
            {/* 標題：在哪裡上、怎麼過去、看了哪些行程 */}
            <div>
                <div className="flex items-center gap-1.5 font-bold text-sm"><MapPin className="w-4 h-4 text-[#8299A8]" />新學生可以排的時段</div>
                <div className="text-xs text-[#8299A8] mt-1 leading-relaxed">
                    上課地點：{data.destination?.name || '—'}{data.destination?.address && data.destination.address !== data.destination.name ? `（${data.destination.address}）` : ''}
                    ・{data.travelMode}・每堂 {lessonText(minutes)}・看了{data.checked}
                    {data.mapsLink && <a href={data.mapsLink} target="_blank" rel="noreferrer" className="ml-1.5 inline-flex items-center gap-0.5 underline">在 Google 地圖看路線<ExternalLink className="w-3 h-3" /></a>}
                </div>
                {summary && <div className="text-sm mt-1.5">{summary}</div>}
            </div>

            {/* 每個星期幾的結論（也是這張圖的文字版）；有時間的可以直接選 */}
            <div className="space-y-1">
                {suggestions.map(s => {
                    const st = STATUS[s.status];
                    const Icon = st.icon;
                    const on = sel && `週${WD[sel.weekday]}` === s.weekday;
                    const can = canPick && s.start;
                    return (
                        <button key={s.weekday} type="button" disabled={!can} onClick={() => pickSuggestion(s)}
                                className={`w-full flex items-start gap-2 text-left rounded-lg px-2.5 py-1.5 text-[12.5px] border ${on ? 'border-[#8299A8]' : 'border-transparent'} ${can ? 'hover:border-[#8299A880]' : 'cursor-default'}`}
                                style={{ backgroundColor: st.bg }}>
                            <span className="flex items-center gap-1 flex-shrink-0 w-[92px] font-medium" style={{ color: st.color }}>
                                <Icon className="w-3.5 h-3.5" />{st.text}
                            </span>
                            <span className="flex-1 leading-relaxed">
                                {s.rank && <span className="mr-1 text-[11px] text-white rounded px-1 py-px" style={{ backgroundColor: SLATE_INK }}>推薦 {s.rank}</span>}
                                {s.text}
                            </span>
                            {can && <span className="flex-shrink-0 text-[11px] underline" style={{ color: SLATE_INK }}>選這個</span>}
                        </button>
                    );
                })}
            </div>

            {/* 週分頁 */}
            {weeks.length > 1 && (
                <div className="flex flex-wrap gap-1.5">
                    {weeks.map((w, i) => (
                        <button key={i} type="button" onClick={() => setWeek(i)}
                                className={`text-xs rounded-full px-2.5 py-0.5 border ${i === week ? 'bg-[#8299A8] border-[#8299A8] text-white' : 'border-[#B3B0A6] text-[#5D5963] hover:bg-[#F4F4F1]'}`}>
                            第 {i + 1} 週 {w[0].label.split('（')[0]}–{w.at(-1).label.split('（')[0]}
                        </button>
                    ))}
                </div>
            )}

            {/* 讀到的行程（Google 日曆＋TeaTime 的課）和前後的交通時間，這一頁的每一天都照時間列出來 */}
            <div className="rounded-lg border border-[#E8E6E1] px-3 py-2 text-xs space-y-0.5">
                <div className="text-[#8299A8] mb-0.5">讀到的行程（{data.checked}）：</div>
                {shown.map(d => (
                    <div key={d.date} className="flex gap-2 leading-relaxed">
                        <span className="flex-shrink-0 w-[76px] whitespace-nowrap font-medium">{d.label}</span>
                        {/* 一個行程一行（窄螢幕時字自己換行，不會擠成兩欄） */}
                        <div className="flex-1 min-w-0">
                            {d.busy.length ? [...d.busy.map(b => ({ ...b, kind: 'busy' })), ...d.travel.map(x => ({ ...x, kind: 'travel' }))]
                                .sort((a, b) => a.from - b.from || (a.kind === 'travel' ? -1 : 1)).map((b, i) => (
                                <div key={i} className="flex items-start gap-1.5" style={b.kind === 'travel' ? { color: WARM_INK } : undefined}>
                                    <span className="w-2 h-2 rounded-sm flex-shrink-0 mt-[5px]"
                                          style={{ backgroundColor: b.kind === 'travel' ? '#DDBBA2' : b.source === 'class' ? CORAL : GRAY_EDGE }} />
                                    {b.kind === 'travel'
                                        ? <span>{hm(b.from)}–{hm(b.to)} 交通 {b.minutes} 分<span className="opacity-80">（{b.text}）</span></span>
                                        : <span>{b.to - b.from >= 24 * 60 ? '整天' : `${hm(b.from)}–${hm(b.to)}`} {b.label}
                                            <span className="text-[#8C8892]">{b.source === 'class' ? '（TeaTime）' : '（Google）'}{b.place ? ` ${b.place.length > 18 ? `${b.place.slice(0, 18)}…` : b.place}` : ''}</span></span>}
                                </div>
                            )) : <span className="text-[#B3B0A6]">沒有行程</span>}
                        </div>
                    </div>
                ))}
            </div>

            {/* 時段圖：每一欄一天，上到下是時間 */}
            <div className="overflow-x-auto overflow-y-hidden">
                {/* 最小寬度照天數算（每天至少 80px）：只看兩天時窄螢幕也不用左右捲；一週七天才會捲 */}
                <div className="grid pt-1 pb-2" style={{ gridTemplateColumns: `40px repeat(${shown.length}, minmax(72px, 1fr))`, minWidth: 40 + shown.length * 80 }}>
                    <div />
                    {shown.map(d => (
                        <div key={d.date} className={`text-center text-[11.5px] pb-1 ${sel?.weekday === d.weekday ? 'font-bold' : ''}`} style={sel?.weekday === d.weekday ? { color: SLATE_INK } : undefined}>{d.label}</div>
                    ))}
                    {/* 時間軸 */}
                    <div className="relative" style={{ height }}>
                        {Array.from({ length: (viewEnd - viewStart) / 60 + 1 }, (_, i) => (
                            <div key={i} className="absolute right-1 text-[10px] text-[#B3B0A6] -translate-y-1/2" style={{ top: i * hp }}>{hm(viewStart + i * 60)}</div>
                        ))}
                    </div>
                    {shown.map(d => {
                        const mine = sel && sel.date === d.date;
                        const sameWd = sel && !mine && sel.weekday === d.weekday;   // 每週同一時間：其他週也標出來
                        const showTop = !sel && top?.start && (top.okDates || []).includes(d.label);
                        const over = showTop ? [toMin(top.start), toMin(top.end)] : (mine || sameWd) ? [sel.start, sel.start + minutes] : null;
                        return (
                            <div key={d.date} className="relative border-l border-[#E8E6E1]" style={{ height, ...(sel?.weekday === d.weekday && { backgroundColor: `${MIST}33` }) }}>
                                {/* 每小時、每半小時的格線 */}
                                {Array.from({ length: (viewEnd - viewStart) / 30 }, (_, i) => (
                                    <div key={i} className={`absolute left-0 right-0 border-t ${i % 2 ? 'border-dashed border-[#F4F2EE]' : 'border-[#ECEAE4]'}`} style={{ top: (i * hp) / 2 }} />
                                ))}
                                {/* 不排課的時間（平日太早、太晚） */}
                                {d.window[0] > viewStart && <div className="absolute left-0 right-0 bg-[#F7F6F3]" style={{ top: 0, height: y(d.window[0]) }} />}
                                {d.window[1] < viewEnd && <div className="absolute left-0 right-0 bg-[#F7F6F3]" style={{ top: y(d.window[1]), bottom: 0 }} />}
                                {d.free.map((f, i) => block(`f${i}`, f.from, f.to, FREE, canPick ? '可以上課（點一下選）' : '可以上課',
                                    `${d.label} ${hm(f.firstStart)}～${hm(f.lastStart)} 之間開始都可以（上到 ${hm(f.to)}）${canPick ? '，點一下選這個時間' : ''}`,
                                    '', canPick ? (e) => clickFree(d, f, e) : undefined, freeLabelAt(f, over)))}
                                {d.busy.map((b, i) => block(`b${i}`, b.from, b.to,
                                    b.source === 'class' ? CLASS : GOOGLE,
                                    b.label, `${d.label} ${hm(b.from)}–${hm(b.to)} ${b.label}${b.source === 'class' ? '（TeaTime 的課）' : '（Google 日曆）'}${b.place ? `・${b.place}` : '・沒有寫地點'}`))}
                                {d.travel.map((t, i) => block(`t${i}`, t.from, t.to,
                                    TRAVEL,
                                    `交通 ${t.minutes} 分`, `${d.label} ${hm(t.from)}–${hm(t.to)} 交通：${t.text}`, '', undefined, 'always'))}
                                {showTop && block('top', toMin(top.start), toMin(top.end), { backgroundColor: MIST, border: `2px solid ${SLATE}`, color: INK },
                                    `推薦 ${top.start}–${top.end}`, `推薦：${d.label} ${top.start}–${top.end}${canPick ? '，點一下選這個時間' : ''}`, 'font-medium z-10',
                                    canPick ? () => pick(d, toMin(top.start)) : undefined)}
                                {mine && block('sel', sel.start, sel.start + minutes, { backgroundColor: SLATE, color: 'white', boxShadow: '0 0 0 2px white' },
                                    `${hm(sel.start)}–${hm(sel.start + minutes)}`, `選好的時間：${d.label} ${hm(sel.start)}–${hm(sel.start + minutes)}`, 'font-medium z-10')}
                                {sameWd && (okAt(d, sel.start)
                                    ? block('same', sel.start, sel.start + minutes, { backgroundColor: `${SLATE}D9`, color: 'white' },
                                        '每週同時間', `${d.label} ${hm(sel.start)}–${hm(sel.start + minutes)} 也可以（每週同一時間）`, 'z-10')
                                    : block('same', sel.start, sel.start + minutes, { border: `2px dashed ${CORAL}`, color: CORAL_INK, backgroundColor: 'white' },
                                        '這天不行', `${d.label} ${hm(sel.start)}–${hm(sel.start + minutes)} 不行：${whyNot(d, sel.start, minutes)}`, 'font-medium z-10'))}
                                {!d.free.length && d.why && (
                                    <div className="absolute left-1 right-1 bottom-1 text-[10px] text-[#8C8892] leading-tight" title={d.why}>排不下</div>
                                )}
                            </div>
                        );
                    })}
                </div>
            </div>

            {/* 滑鼠移到格子上的說明 */}
            <div className="min-h-[18px] text-xs text-[#5D5963]">{hover || <span className="text-[#B3B0A6]">滑鼠移到格子上看細節{canPick ? '；點淡藍的地方或上面的「選這個」選時間（整點、半點）' : ''}。</span>}</div>

            {/* 圖例 */}
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px]">
                {[[GOOGLE, 'Google 日曆的行程'], [CLASS, 'TeaTime 的課'],
                    [TRAVEL, '交通時間'], [FREE, '可以上課'], [{ backgroundColor: SLATE }, '選好的時段'],
                    [{ backgroundColor: '#F7F6F3', border: '1px solid #D9D6CF' }, '不排課的時間']].map(([st, t]) => (
                    <span key={t} className="flex items-center gap-1"><span className="w-3 h-3 rounded-[3px]" style={st} />{t}</span>
                ))}
            </div>

            {data.notes?.length > 0 && (
                <div className="rounded-lg bg-[#F6E9DF99] border border-[#EBD6C6] px-3 py-2 space-y-1">
                    {data.notes.map((n, i) => (
                        <Fragment key={i}>
                            <div className="flex items-start gap-1.5 text-xs leading-relaxed"><AlertTriangle className="w-3.5 h-3.5 flex-shrink-0 mt-0.5 text-[#80503D]" />{n}</div>
                        </Fragment>
                    ))}
                </div>
            )}

            {sel && selDay && canPick && (
                <AddClassForm key={`${sel.weekday}`} data={data} days={days} sel={sel} selDay={selDay}
                              onChangeStart={(t) => setSel(x => ({ ...x, start: t }))} onCancel={() => setSel(null)} onDone={onDone} />
            )}
        </div>
    );
}

// ---------------------------------------------------------------- 第 3 步：填加課資料、檢查、排課
function AddClassForm({ data, days, sel, selDay, onChangeStart, onCancel, onDone }) {
    const studentsRes = useTool('records', 'list_students', {});
    const all = studentsRes.data?.students || [];
    const students = all.filter(s => s.link !== 'pending' && s.link !== 'declined');
    const waiting = all.filter(s => s.link === 'pending');
    const req = data.request || {};
    const minutes = data.lessonMinutes;
    const t = sel.start;
    // 每週固定：從看過的日子裡第一個同一天開始
    const firstSame = days.find(d => d.weekday === sel.weekday)?.date || sel.date;
    const [f, setF] = useState(() => ({
        studentId: '', subject: '', title: '', repeat: 'weekly', from: firstSame, weeks: 4, until: '',
        mode: req.mode === 'online' ? 'online' : 'offline', location: data.classLocation || req.location || '',
    }));
    const set = (k, v) => setF(x => ({ ...x, [k]: v }));
    const student = students.find(s => s.id === f.studentId);
    const subjects = student?.subjects || [];
    const subject = subjects.length === 1 ? subjects[0] : f.subject;   // 只上一科就直接用

    const dates = useMemo(() => {
        if (f.repeat === 'once') return [sel.date];
        if (!f.from || pyWeekday(f.from) !== sel.weekday) return [];
        const out = [];
        for (let d = f.from; out.length < 52; d = addDays(d, 7)) {
            if (f.until ? d > f.until : out.length >= f.weeks) break;
            out.push(d);
        }
        return out;
    }, [f.repeat, f.from, f.weeks, f.until, sel.date, sel.weekday]);

    const [checked, setChecked] = useState(null);   // { sig, rows }
    const [checking, setChecking] = useState(false);
    const [approval, setApproval] = useState(null);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    // 改了時間、日子：要重新檢查（檢查結果記著是哪個時間、哪幾天查的）
    const sig = `${t}|${dates.join()}`;
    const checks = checked?.sig === sig ? checked.rows : null;
    const setChecks = (fn) => setChecked(c => ({ sig, rows: typeof fn === 'function' ? fn(c?.rows) : fn }));

    const wdText = `週${WD[sel.weekday]}`;
    const when = `${f.repeat === 'weekly' ? `每${wdText}` : mdOf(sel.date)} ${hm(t)}–${hm(t + minutes)}`;
    const missing = [!f.studentId && '學生', !subject && '科目', f.mode === 'offline' && !f.location.trim() && '上課地點',
        !dates.length && (f.repeat === 'weekly' && f.from && pyWeekday(f.from) !== sel.weekday ? `開始日期要是${wdText}` : '日期')].filter(Boolean);

    // 檢查每一天：看過的日子直接用時段圖的結果；其他的用同樣的條件再查一次（含交通，最多 8 週）
    const check = async () => {
        setChecking(true); setError('');
        const known = Object.fromEntries(days.map(d => [d.date, d]));
        const more = {};
        const rest = dates.filter(d => !known[d]);
        let note = '';
        if (rest.length) {
            const span = Math.min(8, Math.ceil(((dayObj(rest.at(-1)) - dayObj(rest[0])) / 86400000 + 1) / 7));
            try {
                const r = await callTool('calendar', 'find_new_student_slots', { ...req, weeks: span, weekdays: [sel.weekday + 1], start_date: rest[0] });
                for (const d of r.chart?.days || []) more[d.date] = d;
            } catch (e) { note = `沒有查到後面幾週的行程（${friendlyError(e)}），排的時候還是會檢查撞課和 Google 日曆`; }
        }
        setChecks(dates.map(date => {
            const d = known[date] || more[date];
            if (!d) return { date, ok: true, pick: true, why: note || '超過 8 週，沒有先算交通（排的時候還是會檢查撞課和 Google 日曆）', soft: true };
            return okAt(d, t) ? { date, ok: true, pick: true } : { date, ok: false, pick: false, why: whyNot(d, t, minutes) };
        }));
        setChecking(false);
    };
    const picked = (checks || []).filter(r => r.pick);

    const create = async () => {
        setApproval(null); setBusy(true); setError('');
        const location = f.mode === 'offline' ? f.location.trim() : '';
        if (location) localStorage.setItem(`teatime_class_location_${f.studentId}`, location);
        const ok = [], failed = [];
        for (const r of picked) {
            const s = new Date(`${r.date}T${hm(t)}:00+08:00`), e = new Date(s.getTime() + minutes * 60000);
            try {
                await callTool('calendar', 'create_class', {
                    student_id: f.studentId, subject, start: s.toISOString(), end: e.toISOString(), mode: f.mode,
                    ...(f.title.trim() && { title: f.title.trim() }), ...(location && { location }),
                    ...(!r.ok && { allow_google_busy: true }),   // 老師看過「這天不行」還是勾了：Google 日曆有事也排
                }, { approved: true });
                ok.push(r.date);
            } catch (err) { failed.push(`${mdOf(r.date)}：${friendlyError(err)}`); }
        }
        setBusy(false);
        const skipped = (checks || []).filter(r => !r.pick);
        onDone([
            ok.length ? `已經幫您排好了！${student?.name}的${subject}課，${f.repeat === 'weekly' ? `每${wdText}` : ''} ${hm(t)}–${hm(t + minutes)}`
                + `（${f.mode === 'online' ? '線上' : `實體・${location}`}），共 ${ok.length} 堂：\n${ok.map(mdOf).join('、')}` : '',
            skipped.length ? `沒有排：${skipped.map(r => `${mdOf(r.date)}${r.why ? `（${r.why}）` : ''}`).join('、')}` : '',
            failed.length ? `沒有排成功：\n${failed.join('\n')}` : '',
            ok.length ? `${student?.name}的星星助教會收到新課程通知。主題、教材可以之後在「管理學生」→ ${student?.name} 的排課填，或直接跟我說。` : '',
        ].filter(Boolean).join('\n\n') || '這次沒有排任何一堂。');
    };

    const input = 'border border-[#B3B0A6] rounded-lg px-2.5 py-1.5 text-sm font-sans focus:outline-none focus:border-[#8299A8] bg-white';
    const label = 'block text-xs font-sans text-[#8299A8] mb-1';
    const chip = (on) => `text-xs font-sans rounded-full px-3 py-1 border ${on ? 'bg-[#8299A8] border-[#8299A8] text-white' : 'border-[#B3B0A6] text-[#5D5963] hover:bg-[#F4F4F1] bg-white'}`;
    const starts = startsOf(selDay);

    return (
        <div className="rounded-xl bg-[#F4F4F1] p-3.5 space-y-3">
            <div className="flex flex-wrap items-center gap-1.5 text-sm font-bold">
                <CalendarPlus className="w-4 h-4 text-[#8299A8]" />填寫加課資料：
                <span>{f.repeat === 'weekly' ? `每${wdText}` : mdOf(sel.date)}</span>
                <select className={`${input} !py-0.5 font-normal`} value={t} onChange={e => onChangeStart(+e.target.value)}>
                    {starts.map(x => <option key={x} value={x}>{hm(x)}</option>)}
                </select>
                <span className="font-normal">–{hm(t + minutes)}（{lessonText(minutes)}）</span>
                <button type="button" className="ml-auto text-xs font-normal text-[#B3B0A6] hover:text-[#5D5963]" onClick={onCancel}>重選時間</button>
            </div>

            <div className="grid grid-cols-2 gap-2">
                <label className="text-xs">
                    <span className={label}>學生 *</span>
                    <select className={`${input} w-full`} value={f.studentId} onChange={e => setF(x => ({ ...x, studentId: e.target.value, subject: '' }))}>
                        <option value="">{studentsRes.loading ? '讀取中…' : '— 選學生 —'}</option>
                        {students.map(s => <option key={s.id} value={s.id}>{s.name}{s.grade ? `（${s.grade}）` : ''}</option>)}
                        {waiting.map(s => <option key={s.id} value={s.id} disabled>{s.name || s.account}（還沒接受邀請）</option>)}
                    </select>
                </label>
                <label className="text-xs">
                    <span className={label}>科目 *</span>
                    {subjects.length > 1 ? (
                        <select className={`${input} w-full`} value={subject} onChange={e => set('subject', e.target.value)}>
                            <option value="">— 選一科 —</option>
                            {subjects.map(s => <option key={s}>{s}</option>)}
                        </select>
                    ) : <div className={`${input} w-full text-[#8299A8]`}>{subject || (f.studentId ? '這位學生沒有科目' : '先選學生')}</div>}
                </label>
            </div>
            {!studentsRes.loading && (
                <div className="text-xs text-[#8299A8] -mt-1">
                    新學生不在名單裡？到「管理學生」用學生的 Gmail 邀請，學生在星星助教按「接受」後就能排（這個時段先記下來：{when}）。
                </div>
            )}

            <label className="block text-xs">
                <span className={label}>主題（選填，沒填就用科目名稱）</span>
                <input className={`${input} w-full`} value={f.title} maxLength={60} onChange={e => set('title', e.target.value)} placeholder="例如：第一次上課・程度診斷" />
            </label>

            <div>
                <span className={label}>排幾堂</span>
                <div className="flex flex-wrap items-center gap-1.5 text-xs">
                    <button type="button" className={chip(f.repeat === 'weekly')} onClick={() => set('repeat', 'weekly')}>每{wdText}固定</button>
                    <button type="button" className={chip(f.repeat === 'once')} onClick={() => set('repeat', 'once')}>只排 {mdOf(sel.date)} 這一次</button>
                </div>
                {f.repeat === 'weekly' && (
                    <div className="flex flex-wrap items-center gap-1.5 text-xs mt-1.5">
                        <span>從</span>
                        <input type="date" className={`${input} !py-0.5`} value={f.from} min={tomorrow()} onChange={e => set('from', e.target.value)} />
                        <span>起，排</span>
                        {[4, 8, 12, 16].map(n => <button key={n} type="button" className={chip(!f.until && f.weeks === n)} onClick={() => setF(x => ({ ...x, weeks: n, until: '' }))}>{n} 週</button>)}
                        <span>或排到</span>
                        <input type="date" className={`${input} !py-0.5`} value={f.until} min={f.from} onChange={e => set('until', e.target.value)} />
                        {dates.length > 0 && <span className="text-[#8299A8]">共 {dates.length} 堂（{mdOf(dates[0])}–{mdOf(dates.at(-1))}）</span>}
                    </div>
                )}
            </div>

            <div>
                <span className={label}>上課方式 *</span>
                <div className="flex gap-1.5">
                    <button type="button" className={chip(f.mode === 'offline')} onClick={() => set('mode', 'offline')}>實體</button>
                    <button type="button" className={chip(f.mode === 'online')} onClick={() => set('mode', 'online')}>線上</button>
                </div>
                {f.mode === 'offline' && <input className={`${input} w-full mt-1.5`} value={f.location} maxLength={200} onChange={e => set('location', e.target.value)} placeholder="上課地點" />}
            </div>

            {/* 檢查結果：不行的那幾天預設不排（要排可以自己勾） */}
            {checks && (
                <div className="rounded-lg bg-white border border-[#E8E6E1] p-2.5 space-y-1 text-xs">
                    {checks.map(r => (
                        <label key={r.date} className="flex items-start gap-2">
                            <input type="checkbox" className="mt-0.5" checked={r.pick} onChange={e => setChecks(cs => cs.map(x => x.date === r.date ? { ...x, pick: e.target.checked } : x))} />
                            <span className={r.ok ? '' : 'text-[#BA8781]'}>
                                {mdOf(r.date)} {hm(t)}–{hm(t + minutes)} {r.ok ? (r.soft ? '' : '✓ 可以') : '✕ '}{r.why || ''}
                            </span>
                        </label>
                    ))}
                </div>
            )}

            {error && <div className="text-xs text-[#BA8781]">{error}</div>}
            <div className="flex items-center justify-end gap-2">
                {missing.length > 0 && <span className="text-xs text-[#BA8781] mr-auto">一定要填：{missing.join('、')}</span>}
                {!checks ? (
                    <Btn className="!py-1.5 text-xs" disabled={checking || missing.length > 0} onClick={check}>
                        {checking ? <Loader className="w-3.5 h-3.5 animate-spin" /> : <Search className="w-3.5 h-3.5" />}{checking ? '檢查中…' : `檢查這 ${dates.length} 天`}</Btn>
                ) : (
                    <Btn variant="green" className="!py-1.5 text-xs" disabled={busy || missing.length > 0 || !picked.length}
                         onClick={() => setApproval({ server: 'calendar', tool: 'create_class', args: { student_id: f.studentId, subject, count: picked.length },
                             summary: `幫${student?.name}排 ${picked.length} 堂${subject}（${when}），要排嗎？`,
                             preview: `${f.mode === 'online' ? '線上' : `實體（${f.location.trim()}）`}${f.title.trim() ? `・${f.title.trim()}` : ''}\n${picked.map(r => mdOf(r.date)).join('、')}` })}>
                        {busy ? <Loader className="w-3.5 h-3.5 animate-spin" /> : <CalendarPlus className="w-3.5 h-3.5" />}{busy ? '排課中…' : `排這 ${picked.length} 堂`}</Btn>
                )}
            </div>
            <ApprovalDialog request={approval} onApprove={create} onCancel={() => setApproval(null)} />
        </div>
    );
}
