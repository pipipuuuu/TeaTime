// ======================================================================
// 檔案：teatime-frontend/src/views/teacher/SlotFinderCard.jsx
// 這是什麼：AI 助理回答「接新學生，哪幾天哪些時段可以」時，畫在回答下面的時段圖。
//   資料是 MCP 工具 calendar/find_new_student_slots 回傳的 chart（後端程式算好的，AI 沒有改過）：
//   每一天的行程（灰）、交通（橘色斜線）、可以上課的時間（淡綠）、建議的時段（深綠），
//   上面先列每個星期幾的結論（✓ 每週都可以／△ 部分週可以／✕ 排不下），點一列會在圖上標出那幾天。
// 顏色：綠 #4F8F5A、橘 #D08A28 用 dataviz 的 validate_palette 檢查過（色盲分得出來的程度在邊緣，
//   所以交通另外加斜線、每一格都有字和滑鼠移上去的說明，不只靠顏色）。
// ======================================================================
import { Fragment, useMemo, useState } from 'react';
import { MapPin, ExternalLink, AlertTriangle, Check, Minus, X } from 'lucide-react';

const GREEN = '#4F8F5A';
const AMBER = '#D08A28';
const INK = '#5D5963';
const HOUR_PX = 34;
const hm = (m) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
const toMin = (t) => { const [h, m] = String(t || '0:0').split(':').map(Number); return h * 60 + (m || 0); };
const HATCH = `repeating-linear-gradient(45deg, ${AMBER}55 0 4px, ${AMBER}22 4px 8px)`;

const STATUS = {
    all: { icon: Check, text: '每週都可以', color: GREEN, bg: '#4F8F5A14' },
    some: { icon: Minus, text: '部分週可以', color: '#9A6A1E', bg: '#D08A2814' },
    none: { icon: X, text: '排不下', color: '#8C8892', bg: '#F4F4F1' },
};

export default function SlotFinderCard({ data }) {
    const days = useMemo(() => data?.days || [], [data]);
    const suggestions = data?.suggestions || [];
    const [pick, setPick] = useState(() => suggestions.find(s => s.rank === 1)?.weekday || null);
    const [week, setWeek] = useState(0);
    const [hover, setHover] = useState(null);

    // 一週一頁（看 2 週以上時用分頁切換）
    const weeks = useMemo(() => {
        const out = [];
        for (let i = 0; i < days.length; i += 7) out.push(days.slice(i, i + 7));
        return out;
    }, [days]);
    const shown = weeks[Math.min(week, weeks.length - 1)] || [];
    // 圖的時間範圍：最早可以排的時間往前 1 小時（看得到前一個行程），到最晚下課
    const viewStart = Math.max(0, Math.floor((Math.min(...days.map(d => d.window[0])) - 60) / 60) * 60);
    const viewEnd = Math.min(24 * 60, Math.ceil(Math.max(...days.map(d => d.window[1])) / 60) * 60);
    const height = ((viewEnd - viewStart) / 60) * HOUR_PX;
    const y = (m) => ((Math.max(viewStart, Math.min(viewEnd, m)) - viewStart) / 60) * HOUR_PX;
    const byWeekday = Object.fromEntries(suggestions.map(s => [s.weekday, s]));
    if (!days.length) return null;

    const block = (key, from, to, style, label, detail, extra = '') => {
        const top = y(from), h = Math.max(2, y(to) - top);
        if (to <= viewStart || from >= viewEnd) return null;
        return (
            <div key={key} title={detail} onMouseEnter={() => setHover(detail)} onMouseLeave={() => setHover(null)}
                 className={`absolute left-1 right-1 rounded-[4px] overflow-hidden px-1 text-[10.5px] leading-tight ${extra}`}
                 style={{ top, height: h, ...style }}>
                {h >= 14 && <span className="block truncate">{label}</span>}
            </div>
        );
    };

    return (
        <div className="w-full bg-white border border-[#E8E6E1] rounded-2xl p-4 space-y-3 text-[#5D5963] font-sans">
            {/* 標題：在哪裡上、怎麼過去、看了哪些行程 */}
            <div>
                <div className="flex items-center gap-1.5 font-bold text-sm"><MapPin className="w-4 h-4 text-[#8299A8]" />新學生的上課時段</div>
                <div className="text-xs text-[#8299A8] mt-1 leading-relaxed">
                    上課地點：{data.destination?.name || '—'}{data.destination?.address ? `（${data.destination.address}）` : ''}
                    ・{data.travelMode}・每堂 {data.lessonMinutes} 分鐘・看了{data.checked}
                    {data.mapsLink && <a href={data.mapsLink} target="_blank" rel="noreferrer" className="ml-1.5 inline-flex items-center gap-0.5 underline">在 Google 地圖看路線<ExternalLink className="w-3 h-3" /></a>}
                </div>
            </div>

            {/* 每個星期幾的結論（也是這張圖的文字版） */}
            <div className="space-y-1">
                {suggestions.map(s => {
                    const st = STATUS[s.status];
                    const Icon = st.icon;
                    const on = pick === s.weekday;
                    return (
                        <button key={s.weekday} type="button" onClick={() => setPick(on ? null : s.weekday)}
                                className={`w-full flex items-start gap-2 text-left rounded-lg px-2.5 py-1.5 text-[12.5px] border ${on ? 'border-[#4F8F5A]' : 'border-transparent'}`}
                                style={{ backgroundColor: st.bg }}>
                            <span className="flex items-center gap-1 flex-shrink-0 w-[92px] font-medium" style={{ color: st.color }}>
                                <Icon className="w-3.5 h-3.5" />{st.text}
                            </span>
                            <span className="flex-1 leading-relaxed">
                                {s.rank && <span className="mr-1 text-[11px] text-white rounded px-1 py-px" style={{ backgroundColor: GREEN }}>推薦 {s.rank}</span>}
                                {s.text}
                            </span>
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

            {/* 時段圖：每一欄一天，上到下是時間 */}
            <div className="overflow-x-auto overflow-y-hidden">
                <div className="grid min-w-[560px] pt-1 pb-2" style={{ gridTemplateColumns: `40px repeat(${shown.length}, minmax(64px, 1fr))` }}>
                    <div />
                    {shown.map(d => {
                        const wd = d.label.match(/（(.)）/)?.[1];
                        const on = pick && pick === `週${wd}`;
                        return <div key={d.date} className={`text-center text-[11.5px] pb-1 ${on ? 'font-bold text-[#4F8F5A]' : ''}`}>{d.label}</div>;
                    })}
                    {/* 時間軸 */}
                    <div className="relative" style={{ height }}>
                        {Array.from({ length: (viewEnd - viewStart) / 60 + 1 }, (_, i) => (
                            <div key={i} className="absolute right-1 text-[10px] text-[#B3B0A6] -translate-y-1/2" style={{ top: i * HOUR_PX }}>{hm(viewStart + i * 60)}</div>
                        ))}
                    </div>
                    {shown.map(d => {
                        const wd = d.label.match(/（(.)）/)?.[1];
                        const s = byWeekday[`週${wd}`];
                        const on = pick && pick === `週${wd}`;
                        const sugOk = s && s.start && (s.okDates || []).includes(d.label);
                        return (
                            <div key={d.date} className={`relative border-l border-[#E8E6E1] ${on ? 'bg-[#4F8F5A0A]' : ''}`} style={{ height }}>
                                {/* 每小時的格線 */}
                                {Array.from({ length: (viewEnd - viewStart) / 60 }, (_, i) => (
                                    <div key={i} className="absolute left-0 right-0 border-t border-[#F1EFEA]" style={{ top: i * HOUR_PX }} />
                                ))}
                                {/* 不排課的時間（平日太早、太晚） */}
                                {d.window[0] > viewStart && <div className="absolute left-0 right-0 bg-[#F7F6F3]" style={{ top: 0, height: y(d.window[0]) }} />}
                                {d.window[1] < viewEnd && <div className="absolute left-0 right-0 bg-[#F7F6F3]" style={{ top: y(d.window[1]), bottom: 0 }} />}
                                {d.free.map((f, i) => block(`f${i}`, f.from, f.to,
                                    { backgroundColor: '#4F8F5A1F', border: `1px dashed ${GREEN}99`, color: GREEN },
                                    '可以上課', `${d.label} ${hm(f.firstStart)}～${hm(f.lastStart)} 之間開始都可以（上到 ${hm(f.to)}）`))}
                                {d.busy.map((b, i) => block(`b${i}`, b.from, b.to,
                                    { backgroundColor: '#E6E3DC', borderLeft: '3px solid #B3B0A6', color: INK },
                                    b.label, `${d.label} ${hm(b.from)}–${hm(b.to)} ${b.label}${b.place ? `（${b.place}）` : '（沒有寫地點）'}`))}
                                {d.travel.map((t, i) => block(`t${i}`, t.from, t.to,
                                    { background: HATCH, borderLeft: `3px solid ${AMBER}`, color: INK },
                                    `交通 ${t.minutes} 分`, `${d.label} ${hm(t.from)}–${hm(t.to)} 交通：${t.text}`))}
                                {sugOk && block('s', toMin(s.start), toMin(s.end),
                                    { backgroundColor: GREEN, color: 'white', boxShadow: '0 0 0 2px white' },
                                    `${s.start}–${s.end}`, `建議：${d.label} ${s.start}–${s.end}`, 'font-medium')}
                                {!d.free.length && d.why && (
                                    <div className="absolute left-1 right-1 bottom-1 text-[10px] text-[#8C8892] leading-tight" title={d.why}>排不下</div>
                                )}
                            </div>
                        );
                    })}
                </div>
            </div>

            {/* 滑鼠移到格子上的說明 */}
            <div className="min-h-[18px] text-xs text-[#5D5963]">{hover || <span className="text-[#B3B0A6]">滑鼠移到格子上看細節；點上面的星期幾，圖上會標出那幾天。</span>}</div>

            {/* 圖例 */}
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px]">
                {[['#E6E3DC', null, '已經有事（TeaTime 的課、Google 日曆）'], [null, HATCH, '交通時間'], ['#4F8F5A1F', null, '可以上課'],
                    [GREEN, null, '建議的時段'], ['#F7F6F3', null, '不排課的時間']].map(([bg, img, t]) => (
                    <span key={t} className="flex items-center gap-1">
                        <span className="w-3 h-3 rounded-[3px] border border-[#D9D6CF]" style={img ? { background: img } : { backgroundColor: bg }} />{t}
                    </span>
                ))}
            </div>

            {data.notes?.length > 0 && (
                <div className="rounded-lg bg-[#D08A2812] border border-[#D08A2840] px-3 py-2 space-y-1">
                    {data.notes.map((n, i) => (
                        <Fragment key={i}>
                            <div className="flex items-start gap-1.5 text-xs leading-relaxed"><AlertTriangle className="w-3.5 h-3.5 flex-shrink-0 mt-0.5 text-[#9A6A1E]" />{n}</div>
                        </Fragment>
                    ))}
                </div>
            )}
        </div>
    );
}
