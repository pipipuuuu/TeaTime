// ======================================================================
// 檔案：teatime-frontend/src/views/teacher/ScheduleCard.jsx
// 這是什麼：AI 助理裡的「排課單」。老師說「幫我排…課」時不讓 AI 自己猜，而是把排課需要的資料一次問清楚：
//   學生（只有一位也要確認）、科目（學生上多科才問）、主題、日期（單次可以好幾天；或每週固定時段＋起訖日期）、
//   時間和長度（每一天可以不同）、線上／實體（實體要地點）、教材（可以之後再選或不用）。
//   老師話裡已經講的會先幫忙填好；按「檢查時間」會逐堂查 TeaTime 的課和 Google 日曆，撞到的預設不勾，
//   最後核准一次，逐堂呼叫 calendar/create_class。
//   一定要有：學生、科目、日期（和時間）、上課方式。只排一天就連主題、長度、地點都問清楚；
//   一次排很多天時，這四樣有了就先排，主題、教材、地點之後再補（排好會列出還缺什麼，老師可以馬上補或跟 AI 說）。
//   每週固定時段（家教通常一個月一個月排，最多半年到一年）走 WeeklyPlanner：先查行事曆列出有事的時段、建議一個固定時段，
//   老師說好（或換時間，撞到的天跳過）才出簡單的表單；主題、教材之後在「管理學生」逐堂填，或跟 AI 說。
// ======================================================================
import { useEffect, useMemo, useRef, useState } from 'react';
import { CalendarPlus, Check, Loader, Plus, X } from 'lucide-react';
import { callTool } from '../../mcp/client.js';
import { useTool } from '../../mcp/useTool.js';
import { MaterialService } from '../../../services/api.js';
import { coreSubject } from '../../subjects.js';
import { ApprovalDialog, Btn } from './ui.jsx';
import { friendlyError } from '../../errors.js';

const NO_MATERIAL = '__none__';
const WEEK = '日一二三四五六';
const pad = (n) => String(n).padStart(2, '0');
const ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const md = (d) => `${d.getMonth() + 1}/${d.getDate()}（${WEEK[d.getDay()]}）`;
const CN = { 一: 1, 二: 2, 兩: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9, 十: 10, 十一: 11, 十二: 12 };
const num = (s) => (/^\d+$/.test(s) ? Number(s) : CN[s] ?? NaN);

// 「幫我排…課」：要開排課單（只是問空檔、查課表的話照常交給 AI）
// 「課」常打成同音的「客」「刻」（幫我安排一月的客），一樣當成排課
// 「接新學生」（還不是 TeaTime 的學生，要先算哪幾天可以、交通多久）交給 AI 助理的 find_new_student_slots，不開排課單
export const isScheduleRequest = (q) => (/(排|安排|加|約).{0,20}[課客刻]/.test(q) || /(排|安排).{0,15}(每|週|周|星期|禮拜)/.test(q)) && !/(有哪些|課表|可以嗎|能不能|有空|空檔|查|主題|教材|地點|改|新學生|接.{0,4}學生|新的學生|交通|哪幾天|時段)/.test(q);

// 會走「每週固定排課」（先查行事曆）的說法：「12月的課」「每週二」「接下來半年」…
export const isWeeklyRequest = (q) => parseScheduleText(q, []).repeat === 'weekly';

// 從老師的話先抓出已經講的部分；抓不到的留空，讓老師在排課單裡補
export function parseScheduleText(q, students) {
    const out = {};
    const today = new Date(); today.setHours(0, 0, 0, 0);
    const st = students.find(s => q.includes(s.name));
    if (st) out.studentId = st.id;
    if (/實體|面授|到府|家裡/.test(q)) out.mode = 'offline'; else if (/線上|視訊/.test(q)) out.mode = 'online';
    const subs = st?.subjects || [];
    const sub = subs.find(s => q.includes(s) || q.includes(coreSubject(s)));
    if (sub) out.subject = sub;

    // 時間
    let m = q.match(/(\d{1,2})[:：](\d{2})/);
    let time = m ? `${pad(+m[1])}:${m[2]}` : '';
    if (!time && (m = q.match(/(上午|早上|中午|下午|晚上)?\s*(\d{1,2}|十一|十二|[一二兩三四五六七八九十])\s*點\s*(半|(\d{1,2})\s*分)?/))) {
        let h = num(m[2]);
        if (/下午|晚上/.test(m[1] || '') && h < 12) h += 12;
        if (h >= 0 && h < 24) time = `${pad(h)}:${m[3] === '半' ? '30' : pad(+(m[4] || 0))}`;
    } else if (time && /下午|晚上/.test(q) && +time.slice(0, 2) < 12) time = `${pad(+time.slice(0, 2) + 12)}${time.slice(2)}`;
    // 長度
    let minutes = '';
    if (/一個半小時|1\.5\s*小時/.test(q)) minutes = 90;
    else if ((m = q.match(/(\d+)\s*分鐘/))) minutes = +m[1];
    else if ((m = q.match(/(\d+|[一兩二三])\s*(個)?\s*小時/))) minutes = num(m[1]) * 60;
    else if (/半小時/.test(q)) minutes = 30;

    // 日期：明確的日期 > 今天/明天 > 週幾；「每週」或「某月的週幾」是每週重複
    const dates = [];
    for (const x of q.matchAll(/(\d{1,2})\s*[/月]\s*(\d{1,2})\s*[日號]?/g)) {
        const d = new Date(today.getFullYear(), +x[1] - 1, +x[2]);
        if (d < today) d.setFullYear(d.getFullYear() + 1);
        dates.push(ymd(d));
    }
    const rel = { 今天: 0, 明天: 1, 後天: 2 };
    for (const k of Object.keys(rel)) if (q.includes(k)) { const d = new Date(today); d.setDate(d.getDate() + rel[k]); dates.push(ymd(d)); }
    // 「週二」「週二、四」「每週二和週五」
    const wm = q.match(/(每)?\s*(這|本|下)?\s*(週|周|星期|禮拜)([一二三四五六日天](?:\s*[、,，和跟及與/]\s*(?:週|周|星期|禮拜)?\s*[一二三四五六日天])*)/);
    const days = wm ? [...new Set([...wm[4].matchAll(/[一二三四五六日天]/g)].map(x => WEEK.indexOf(x[0] === '天' ? '日' : x[0])))] : [];
    const weekday = days.length ? days[0] : -1;
    // 「12月」「一月」「十二月」都算（「一個月」「下個月」中間有「個」，不會被當成幾月）
    const month = !dates.length && (m = q.match(/(?<![週周期拜])(\d{1,2}|十一|十二|十|[一二三四五六七八九])\s*月(?![考\s\d])/)) ? num(m[1]) || 0 : 0;
    const row = { time, minutes };
    if (dates.length) {
        out.repeat = 'once'; out.onceRows = dates.map(date => ({ date, ...row }));
    } else if (weekday >= 0 && (wm[1] || month || /今年|每|個月|半年|一年|整年|全年/.test(q))) {
        // 每週固定時段（家教通常一個月一個月排，最多半年到一年）：先查行事曆、建議時段，再填表
        out.repeat = 'weekly';
        out.weekly = { weekdays: days, time, minutes, ...rangeOf(q, today, month) };
    } else if (weekday >= 0) {
        const d = new Date(today);
        const base = wm[2] === '下' ? 7 : 0;
        const monFirst = (x) => (x + 6) % 7; // 週一=0
        if (wm[2]) d.setDate(d.getDate() - monFirst(d.getDay()) + base + monFirst(weekday));
        else d.setDate(d.getDate() + ((weekday - d.getDay() + 7) % 7));
        out.repeat = 'once'; out.onceRows = [{ date: ymd(d), ...row }];
    } else if (month || /個月|半年|一年|整年|全年|今年|這個月|本月/.test(q)) {
        // 「幫我安排12月的課」：還沒講星期幾，也先查行事曆，再問要排每週幾
        out.repeat = 'weekly';
        out.weekly = { weekdays: [], time, minutes, ...rangeOf(q, today, month) };
    } else if (time || minutes) {
        out.onceRows = [{ date: '', ...row }];
    }
    return out;
}

// 每週排課的期間：「12月」「這個月」「下個月」「3個月」「半年」「一年」「今年」；沒講就排到這個月底（剩不到兩週就到下個月底）
const monthEnd = (y, m) => new Date(y, m + 1, 0); // m 從 0 算
const addMonths = (d, n) => { const x = new Date(d); x.setMonth(x.getMonth() + n); x.setDate(x.getDate() - 1); return x; };
const RANGES = [
    { key: 'month', label: '這個月', to: (t) => monthEnd(t.getFullYear(), t.getMonth()) },
    { key: 'next', label: '到下個月底', to: (t) => monthEnd(t.getFullYear(), t.getMonth() + 1) },
    { key: '3m', label: '3 個月', to: (t) => addMonths(t, 3) },
    { key: '6m', label: '半年', to: (t) => addMonths(t, 6) },
    { key: '12m', label: '一年', to: (t) => addMonths(t, 12) },
];
// named：老師的話裡有講期間（「一月」「3 個月」「半年」…）。有講就不再列「這個月／到下個月底…」讓老師選
function rangeOf(q, today, month) {
    let m;
    const r = (from, to) => ({ from: ymd(from < today ? today : from), to: ymd(to), named: true });
    if ((m = q.match(/(\d+|十一|十二|[一二兩三四五六七八九十])\s*個\s*月/)) && num(m[1]) > 0) return r(today, addMonths(today, Math.min(num(m[1]), 12)));
    if (/半年/.test(q)) return r(today, addMonths(today, 6));
    if (/一年|1\s*年|整年|全年/.test(q)) return r(today, addMonths(today, 12));
    if (/下個月/.test(q)) return r(new Date(today.getFullYear(), today.getMonth() + 1, 1), monthEnd(today.getFullYear(), today.getMonth() + 1));
    if (/這個月|本月/.test(q)) return r(today, monthEnd(today.getFullYear(), today.getMonth()));
    if (month) {
        const y = today.getFullYear() + (month - 1 < today.getMonth() ? 1 : 0);
        return r(new Date(y, month - 1, 1), monthEnd(y, month - 1));
    }
    if (/今年/.test(q)) return r(today, new Date(today.getFullYear(), 11, 31));
    const end = monthEnd(today.getFullYear(), today.getMonth());
    return { ...r(today, (end - today) / 86400000 < 14 ? monthEnd(today.getFullYear(), today.getMonth() + 1) : end), named: false };
}

// 排課單產生的每一堂課（指定日期；每週的在 WeeklyPlanner 算）
function occurrences(f) {
    const list = [];
    if (f.repeat === 'once') {
        for (const r of f.onceRows) if (r.date && r.time) list.push({ start: new Date(`${r.date}T${r.time}`), minutes: +r.minutes || 90 });
    }
    return list.sort((a, b) => a.start - b.start);
}

export default function ScheduleCard({ question, onDone }) {
    const studentsRes = useTool('records', 'list_students', {});
    const students = (studentsRes.data?.students || []).filter(s => s.link !== 'pending');
    const [f, setF] = useState(() => ({
        studentId: '', subject: '', title: '', repeat: '', mode: '', location: '', material: '',
        onceRows: [{ date: '', time: '', minutes: '' }],
    }));
    const set = (k, v) => setF(x => ({ ...x, [k]: v }));
    // 每週固定時段走另一條路：先查行事曆、建議時段，老師說好再填簡單的表（WeeklyPlanner）
    const [weekly, setWeekly] = useState(null);
    // 學生名單讀到後，把老師話裡已經講的先填進去（只做一次）
    const parsed = useRef(false);
    useEffect(() => {
        if (parsed.current || !studentsRes.data) return;
        parsed.current = true;
        const p = parseScheduleText(question || '', students);
        if (p.repeat === 'weekly') setWeekly({ ...p.weekly, studentId: p.studentId || '', subject: p.subject || '', mode: p.mode || '' });
        else setF(x => ({ ...x, ...p }));
    }, [studentsRes.data]); // eslint-disable-line react-hooks/exhaustive-deps
    const student = students.find(s => s.id === f.studentId);
    const subjects = student?.subjects || [];
    // 學生只上一科就直接帶入；上多科才要老師選
    useEffect(() => { if (subjects.length === 1 && f.subject !== subjects[0]) set('subject', subjects[0]); }, [f.studentId, subjects.length]); // eslint-disable-line react-hooks/exhaustive-deps
    // 實體課地點：帶上次幫這位學生填的
    useEffect(() => {
        if (f.mode === 'offline' && f.studentId && !f.location) set('location', localStorage.getItem(`teatime_class_location_${f.studentId}`) || '');
    }, [f.mode, f.studentId]); // eslint-disable-line react-hooks/exhaustive-deps

    const [materials, setMaterials] = useState([]);
    useEffect(() => { MaterialService.listMaterials().then(setMaterials).catch(() => setMaterials([])); }, []);
    const subjectMaterials = materials.filter(m => f.subject && coreSubject(m.subject) === coreSubject(f.subject));

    const occ = useMemo(() => occurrences(f), [f]);
    // 很多天：每週固定時段，或指定了好幾天
    const multi = f.repeat === 'once' && f.onceRows.length > 1;
    // 一定要有的四樣；只排一天時，主題、長度、地點也要問
    const missing = [
        !f.studentId && '學生', !f.subject && '科目', !f.repeat && '單次還是每週',
        f.repeat === 'once' && f.onceRows.some(r => !r.date || !r.time) && '每一天的日期和時間',
        !f.mode && '線上還是實體',
        !multi && !f.title.trim() && '主題', !multi && f.repeat === 'once' && !f.onceRows[0].minutes && '上多久',
        !multi && f.mode === 'offline' && !f.location.trim() && '上課地點',
    ].filter(Boolean);
    // 很多天時可以之後再補的
    const later = multi ? [
        !f.title.trim() && '主題', !f.material && '教材', f.mode === 'offline' && !f.location.trim() && '上課地點',
        f.onceRows.some(r => !r.minutes) && '長度（沒填的先排 90 分鐘）',
    ].filter(Boolean) : [];

    // 第 2 步：逐堂檢查（TeaTime 的課＋Google 日曆）
    const [checks, setChecks] = useState(null);
    const [busy, setBusy] = useState(false);
    const [approval, setApproval] = useState(null);
    const [error, setError] = useState('');
    const check = async () => {
        setBusy(true); setError('');
        const now = new Date();
        const rows = [];
        for (const o of occ) {
            const end = new Date(o.start.getTime() + o.minutes * 60000);
            if (o.start <= now) { rows.push({ ...o, end, problems: ['時間已經過了'], pick: false, past: true }); continue; }
            const day = ymd(o.start);
            try {
                const r = await callTool('calendar', 'list_classes', { date_from: `${day}T00:00:00+08:00`, date_to: `${day}T23:59:59+08:00`,
                    include_google_busy: true, ask_time: `${pad(o.start.getHours())}:${pad(o.start.getMinutes())}`, ask_minutes: o.minutes,
                    check_student_id: f.studentId });  // 學生在別位老師那邊的課也算撞課
                const problems = [...(r.askedTime?.conflicts || [])];
                const same = (r.classes || []).filter(c => c.studentId === f.studentId);
                if (same.length) problems.push(`${student?.name}這天已經有課（${same.map(c => c.timeTaipei).join('、')}）`);
                if (r.askedTime?.free === null) problems.push('讀不到 Google 日曆，請自己確認');
                rows.push({ ...o, end, problems, pick: problems.length === 0, sameDay: same.length > 0 });
            } catch (e) {
                rows.push({ ...o, end, problems: [`查不到：${friendlyError(e)}`], pick: false });
            }
        }
        setChecks(rows); setBusy(false);
    };
    // 很多天、四樣都有了（老師一句話就講完）：直接幫忙檢查時間，老師只要按「排」和核准
    const autoChecked = useRef(false);
    useEffect(() => {
        if (autoChecked.current || !studentsRes.data || !multi || missing.length || !occ.length || checks) return;
        autoChecked.current = true;
        check();
    }, [studentsRes.data, multi, missing.length, occ.length]); // eslint-disable-line react-hooks/exhaustive-deps

    const picked = (checks || []).filter(r => r.pick);
    const create = async () => {
        setApproval(null); setBusy(true); setError('');
        const location = f.mode === 'offline' ? f.location.trim() : '';
        if (location) localStorage.setItem(`teatime_class_location_${f.studentId}`, location);
        const done = [], failed = [], ids = [];
        for (const r of picked) {
            try {
                await callTool('calendar', 'create_class', {
                    student_id: f.studentId, subject: f.subject, title: f.title.trim(), start: r.start.toISOString(), end: r.end.toISOString(),
                    mode: f.mode, ...(location && { location }),
                    ...(f.material === NO_MATERIAL ? { no_material: true } : f.material && { material_id: f.material }),
                    // 撞到的時段老師在排課單上自己勾了，才會帶這兩個
                    allow_google_busy: true, allow_same_day: true,
                }, { approved: true }).then(res => ids.push(res.class.id));
                done.push(r);
            } catch (e) { failed.push(`${md(r.start)} ${pad(r.start.getHours())}:${pad(r.start.getMinutes())}：${friendlyError(e)}`); }
        }
        setBusy(false);
        const when = (r) => `${md(r.start)} ${pad(r.start.getHours())}:${pad(r.start.getMinutes())}–${pad(r.end.getHours())}:${pad(r.end.getMinutes())}`;
        const gaps = done.length ? later.filter(x => !x.startsWith('長度')) : [];
        onDone([
            done.length ? `排好了！幫${student?.name}排了 ${done.length} 堂${f.subject}${f.title.trim() ? `（${f.title.trim()}）` : ''}：\n${done.map(when).join('\n')}\n學生的星星助教會收到新課程通知。` : '',
            failed.length ? `沒有排成功：\n${failed.join('\n')}` : '',
            gaps.length ? `還沒有：${gaps.join('、')}。要補上嗎？可以在下面填，或直接跟我說（例如「剛剛那些課的主題是一元一次方程式」）。` : '',
        ].filter(Boolean).join('\n\n'), gaps.length && ids.length ? { ids, gaps, subject: f.subject, mode: f.mode } : null);
    };

    const input = 'border border-[#B3B0A6] rounded-lg px-2.5 py-1.5 text-sm font-sans focus:outline-none focus:border-[#8299A8] bg-white';
    const label = 'block text-xs font-sans text-[#8299A8] mb-1';
    const chip = (on) => `text-xs font-sans rounded-full px-3 py-1 border ${on ? 'bg-[#8299A8] border-[#8299A8] text-white' : 'border-[#B3B0A6] text-[#5D5963] hover:bg-[#F4F4F1]'}`;
    const rowsKey = 'onceRows';
    const setRow = (i, k, v) => { setChecks(null); set(rowsKey, f[rowsKey].map((r, j) => (j === i ? { ...r, [k]: v } : r))); };
    const edit = (k, v) => { setChecks(null); set(k, v); };

    // 排課第一件事：先查老師講的那幾天的行事曆（TeaTime 的課＋Google 日曆），先說哪些時段有事，再出表單
    const dayList = f.repeat === 'once' ? [...new Set(f.onceRows.map(r => r.date).filter(Boolean))].sort() : [];
    const [dayBusy, setDayBusy] = useState({}); // 日期 → 'loading' | { spans, google } | { error }
    useEffect(() => { setDayBusy({}); }, [f.studentId]); // 換學生：重查（要算進這位學生在別位老師那邊的課）
    useEffect(() => {
        for (const d of dayList) {
            if (dayBusy[d]) continue;
            setDayBusy(x => ({ ...x, [d]: 'loading' }));
            scanBusy(d, d, f.studentId)
                .then(r => setDayBusy(x => ({ ...x, [d]: { spans: busyByDate([d], r.list)[d] || [], google: r.google } })))
                .catch(e => setDayBusy(x => ({ ...x, [d]: { error: friendlyError(e) } })));
        }
    }, [dayList.join(), dayBusy]); // eslint-disable-line react-hooks/exhaustive-deps
    const dayChecking = dayList.some(d => !dayBusy[d] || dayBusy[d] === 'loading');
    // 老師一開始就講了日期：查完才出表單（之後改日期只是重查，不再收起表單）
    const formOpen = useRef(false);
    if (parsed.current && studentsRes.data && !dayChecking) formOpen.current = true;
    const dayGoogle = dayList.map(d => dayBusy[d]?.google).find(g => g && g !== 'ok');
    const dayNote = dayGoogle === 'none' ? '（還沒連接 Google 日曆，只查了 TeaTime 的課）' : dayGoogle === 'error' ? '（讀不到 Google 日曆，只查了 TeaTime 的課，請自己再確認）' : '';
    const rowHit = (r) => {
        const b = dayBusy[r.date];
        if (!r.date || !r.time || !b?.spans) return '';
        return conflictsFor([r.date], { [r.date]: b.spans }, r.time, +r.minutes || 90)[r.date] || '';
    };

    if ((!studentsRes.data && studentsRes.loading) || (studentsRes.data && !parsed.current)) return <div className="text-sm text-[#8299A8] flex items-center gap-2"><Loader className="w-4 h-4 animate-spin" />準備排課…</div>;
    if (weekly) return <WeeklyPlanner init={weekly} students={students} onDone={onDone}
                                      onPickDates={() => { setWeekly(null); setF(x => ({ ...x, studentId: weekly.studentId, subject: weekly.subject, mode: weekly.mode, repeat: 'once' })); }} />;

    const busyText = dayList.length > 0 && (
        <div className="rounded-lg bg-white border border-[#E8E6E1] p-3 text-sm leading-relaxed">
            {dayChecking ? <span className="text-[#8299A8] flex items-center gap-2"><Loader className="w-4 h-4 animate-spin" />查您的行事曆中…</span> : <>
                好的，已查詢行事曆{dayNote}：
                {dayList.map(d => {
                    const b = dayBusy[d];
                    const past = new Date(`${d}T23:59`) < new Date();
                    return <span key={d} className="block">{
                        b.error ? `${mdOf(d)} 查不到：${b.error}`
                            : past ? `${mdOf(d)} 已經過了，不能排`
                            : b.spans.length ? <>您 {mdOf(d)} 的 <b>{b.spans.map(x => `${hmOf(x.s)}~${x.e.getHours() === 0 && x.e.getMinutes() === 0 ? '24:00' : hmOf(x.e)}`).join('、')}</b> 已排事，請避開這段期間。</>
                            : `您 ${mdOf(d)} 整天都沒有事，什麼時間都可以排。`}</span>;
                })}
            </>}
        </div>
    );

    // 老師講了日期：先只給查詢結果，查完才出表單
    if (!formOpen.current && dayList.length) {
        return <div className="w-full sm:max-w-xl bg-[#F4F4F1] rounded-2xl p-4 space-y-3 text-[#5D5963]">{busyText}</div>;
    }

    return (
        <div className="w-full sm:max-w-xl bg-[#F4F4F1] rounded-2xl p-4 space-y-3 text-[#5D5963]">
            {busyText}
            <div className="flex items-center gap-2 font-bold text-sm"><CalendarPlus className="w-4 h-4 text-[#8299A8]" />排課單（填好再幫你檢查時間）</div>
            {!dayList.length && <div className="text-xs text-[#8299A8]">選好日期我會先查那天的行事曆，告訴你哪些時段有事。</div>}

            <div className="grid grid-cols-2 gap-2">
                <label className="text-xs">
                    <span className={label}>學生 *</span>
                    <select className={`${input} w-full`} value={f.studentId} onChange={e => { edit('studentId', e.target.value); set('subject', ''); set('location', ''); }}>
                        <option value="">— 選學生 —</option>
                        {students.map(s => <option key={s.id} value={s.id}>{s.name}{s.grade ? `（${s.grade}）` : ''}</option>)}
                    </select>
                </label>
                <label className="text-xs">
                    <span className={label}>科目 *</span>
                    {subjects.length > 1 ? (
                        <select className={`${input} w-full`} value={f.subject} onChange={e => { edit('subject', e.target.value); set('material', ''); }}>
                            <option value="">— {student.name}上 {subjects.length} 科，選一科 —</option>
                            {subjects.map(s => <option key={s}>{s}</option>)}
                        </select>
                    ) : <div className={`${input} w-full text-[#8299A8]`}>{f.subject || (f.studentId ? '這位學生沒有科目' : '先選學生')}</div>}
                </label>
            </div>

            <label className="block">
                <span className={label}>主題{multi ? '（很多天可以之後再補）' : ' *'}</span>
                <input className={`${input} w-full`} value={f.title} maxLength={100} onChange={e => edit('title', e.target.value)} placeholder="例如：一元一次方程式" />
            </label>

            <div>
                <span className={label}>日期 *</span>
                <div className="flex gap-1.5 mb-2">
                    <button type="button" className={chip(f.repeat === 'once')} onClick={() => edit('repeat', 'once')}>指定日期（可以好幾天）</button>
                    <button type="button" className={chip(false)} onClick={() => {
                        const today = new Date(); today.setHours(0, 0, 0, 0);
                        setWeekly({ weekdays: [], time: f.onceRows[0]?.time || '', minutes: f.onceRows[0]?.minutes || '', ...rangeOf('', today, 0), studentId: f.studentId, subject: f.subject, mode: f.mode });
                    }}>每週固定時段（一次排一個月到一年）</button>
                </div>
                {f.repeat && (
                    <div className="space-y-1.5">
                        {f[rowsKey].map((r, i) => (
                            <div key={i} className="flex flex-wrap items-center gap-1.5">
                                <input type="date" className={input} value={r.date} onChange={e => setRow(i, 'date', e.target.value)} />
                                <input type="time" className={input} value={r.time} onChange={e => setRow(i, 'time', e.target.value)} />
                                <select className={input} value={r.minutes} onChange={e => setRow(i, 'minutes', e.target.value)}>
                                    <option value="">上多久</option>
                                    {[30, 45, 60, 90, 120, 150, 180].map(n => <option key={n} value={n}>{n % 60 ? `${n} 分鐘` : `${n / 60} 小時`}</option>)}
                                </select>
                                {f[rowsKey].length > 1 && <button type="button" onClick={() => edit(rowsKey, f[rowsKey].filter((_, j) => j !== i))} className="text-[#B3B0A6] hover:text-[#BA8781]" aria-label="刪掉這一天"><X className="w-4 h-4" /></button>}
                                {rowHit(r) && <span className="basis-full text-xs text-[#BA8781]">這個時間撞到 {rowHit(r)}，換個時間比較好</span>}
                            </div>
                        ))}
                        <button type="button" onClick={() => edit(rowsKey, [...f[rowsKey], { ...f[rowsKey].at(-1), date: '' }])}
                                className="flex items-center gap-1 text-xs text-[#8299A8] hover:underline"><Plus className="w-3.5 h-3.5" />再加一天（時間可以不一樣）</button>
                    </div>
                )}
            </div>

            <div>
                <span className={label}>上課方式 *</span>
                <div className="flex gap-1.5">
                    <button type="button" className={chip(f.mode === 'online')} onClick={() => edit('mode', 'online')}>線上</button>
                    <button type="button" className={chip(f.mode === 'offline')} onClick={() => edit('mode', 'offline')}>實體</button>
                </div>
                {f.mode === 'offline' && <input className={`${input} w-full mt-1.5`} value={f.location} maxLength={200} onChange={e => edit('location', e.target.value)} placeholder="上課地點，例如：學生家（新北市新莊區中正路 510 號）" />}
            </div>

            <label className="block">
                <span className={label}>教材{f.subject ? `（你匯入的${f.subject}教材有 ${subjectMaterials.length} 份）` : ''}</span>
                <select className={`${input} w-full`} value={f.material} onChange={e => edit('material', e.target.value)}>
                    <option value="">之後再選（當天會提醒你）</option>
                    <option value={NO_MATERIAL}>不用教材（螢幕分享／口頭講解）</option>
                    {subjectMaterials.map(m => <option key={m.id} value={String(m.id)}>{m.filename}{m.grade ? `［${m.grade}］` : ''}</option>)}
                </select>
            </label>

            {checks && (
                <div className="rounded-lg bg-white border border-[#E8E6E1] p-2.5 space-y-1">
                    <div className="text-xs text-[#8299A8]">共 {checks.length} 堂，勾起來的才會排（撞到時間的預設不勾，要排就自己勾）</div>
                    {checks.map((r, i) => (
                        <label key={i} className={`flex items-start gap-2 text-sm ${r.past ? 'opacity-50' : ''}`}>
                            <input type="checkbox" className="mt-1" checked={r.pick} disabled={r.past}
                                   onChange={e => setChecks(cs => cs.map((x, j) => (j === i ? { ...x, pick: e.target.checked } : x)))} />
                            <span>{md(r.start)} {pad(r.start.getHours())}:{pad(r.start.getMinutes())}–{pad(r.end.getHours())}:{pad(r.end.getMinutes())}
                                {r.problems.length ? <span className="block text-xs text-[#BA8781]">{r.problems.join('；')}</span> : <span className="text-xs text-[#9CB39E] ml-1.5">✓ 有空</span>}</span>
                        </label>
                    ))}
                </div>
            )}
            {error && <div className="text-xs text-[#BA8781]">{error}</div>}

            <div className="flex items-center justify-end gap-2">
                {missing.length > 0 ? <span className="text-xs text-[#BA8781] mr-auto">一定要填：{missing.join('、')}</span>
                    : later.length > 0 && <span className="text-xs text-[#B3B0A6] mr-auto">可以之後再補：{later.join('、')}</span>}
                <Btn variant="ghost" className="!py-1.5 text-xs" onClick={() => onDone(null)} disabled={busy}>不排了</Btn>
                {!checks
                    ? <Btn className="!py-1.5 text-xs" disabled={busy || missing.length > 0 || !occ.length} onClick={check}>
                        {busy ? <Loader className="w-3.5 h-3.5 animate-spin" /> : <Check className="w-3.5 h-3.5" />}{busy ? '檢查中…' : `檢查時間（${occ.length} 堂）`}</Btn>
                    : <Btn variant="green" className="!py-1.5 text-xs" disabled={busy || !picked.length}
                           onClick={() => setApproval({ server: 'calendar', tool: 'create_class', args: { student_id: f.studentId, subject: f.subject, count: picked.length },
                               summary: `幫${student?.name}排 ${picked.length} 堂${f.subject}，要排嗎？`,
                               preview: `${f.title.trim()}・${f.mode === 'online' ? '線上' : `實體（${f.location.trim()}）`}\n` +
                                   picked.map(r => `${md(r.start)} ${pad(r.start.getHours())}:${pad(r.start.getMinutes())}–${pad(r.end.getHours())}:${pad(r.end.getMinutes())}`).join('\n') })}>
                        {busy ? <Loader className="w-3.5 h-3.5 animate-spin" /> : <CalendarPlus className="w-3.5 h-3.5" />}{busy ? '排課中…' : `排這 ${picked.length} 堂`}</Btn>}
            </div>
            <ApprovalDialog request={approval} onApprove={create} onCancel={() => setApproval(null)} />
        </div>
    );
}

// ---------------- 每週固定時段（一次排一個月到一年） ----------------
// 1. 先查老師的行事曆（TeaTime 的課＋Google 日曆），列出那幾個星期幾哪些時段有事
// 2. 算一個大部分日子都沒事的固定時段建議給老師；老師可以換時間，撞到的那幾天會跳過
// 3. 老師說好才出表單：學生、科目、線上／實體（實體要地點）、時間和長度都先帶好
// 4. 排好後說排了哪幾天、跳過哪幾天；主題、教材之後在「管理學生」逐堂填，或跟 AI 說
const PASSED = '時間已經過了';
const toMin = (t) => { const [h, m] = t.split(':').map(Number); return h * 60 + m; };
const hm = (n) => `${pad(Math.floor(n / 60))}:${pad(n % 60)}`;
const hmOf = (d) => `${pad(d.getHours())}:${pad(d.getMinutes())}`;
const span = (t, minutes) => `${t}~${hm(toMin(t) + minutes)}`;

// 期間內的那幾個星期幾（今天以後）
function weeklyDates(weekdays, from, to) {
    const out = [];
    const today = new Date(); today.setHours(0, 0, 0, 0);
    if (!from || !to) return out;
    const end = new Date(`${to}T00:00`);
    for (let d = new Date(`${from}T00:00`); d <= end && out.length < 160; d.setDate(d.getDate() + 1)) {
        if (d >= today && weekdays.includes(d.getDay())) out.push(ymd(d));
    }
    return out;
}

// 查一段期間的忙碌時段（Google 日曆一次最多查約兩個月，分段查）
async function scanBusy(from, to, studentId) {
    const list = [];
    let google = 'ok';
    const end = new Date(`${to}T23:59:59`);
    for (let s = new Date(`${from}T00:00:00`); s <= end;) {
        const e = new Date(Math.min(s.getTime() + 60 * 86400000, end.getTime()));
        const r = await callTool('calendar', 'list_classes', { date_from: s.toISOString(), date_to: e.toISOString(), include_google_busy: true,
            ...(studentId && { check_student_id: studentId }) });
        for (const c of r.classes || []) list.push({ s: new Date(c.start), e: new Date(c.endedAt || c.end), what: `${c.studentName}的${c.subject}課` }); // 提早下課的算到下課時間
        for (const b of r.studentBusy || []) list.push({ s: new Date(b.start), e: new Date(b.end), what: b.what });  // 學生在別位老師那邊的課
        if (Array.isArray(r.googleBusy)) for (const b of r.googleBusy) list.push({ s: new Date(b.start), e: new Date(b.end), what: '行事曆有事' });
        else google = r.googleBusy === null || r.googleBusy === undefined ? 'none' : 'error';
        s = new Date(e.getTime() + 1000);
    }
    return { list, google };
}

// 每一天有事的時段（切到那一天、重疊的合併）
function busyByDate(dates, list) {
    const out = {};
    for (const day of dates) {
        const d0 = new Date(`${day}T00:00`), d1 = new Date(d0); d1.setDate(d1.getDate() + 1);
        const spans = list.filter(x => x.s < d1 && x.e > d0).map(x => ({ s: Math.max(x.s, d0), e: Math.min(x.e, d1), what: [x.what] })).sort((a, b) => a.s - b.s);
        const merged = [];
        for (const x of spans) {
            const last = merged.at(-1);
            if (last && x.s <= last.e) { last.e = Math.max(last.e, x.e); last.what = [...new Set([...last.what, ...x.what])]; } else merged.push({ ...x });
        }
        if (merged.length) out[day] = merged.map(x => ({ s: new Date(x.s), e: new Date(x.e), what: x.what }));
    }
    return out;
}

// 某個時間會撞到哪幾天（或已經過了）
function conflictsFor(dates, busy, time, minutes) {
    const now = new Date();
    const hit = {};
    for (const day of dates) {
        const s = new Date(`${day}T${time}`), e = new Date(s.getTime() + minutes * 60000);
        if (s <= now) { hit[day] = PASSED; continue; }
        const b = (busy[day] || []).find(x => x.s < e && x.e > s);
        if (b) hit[day] = `${hmOf(b.s)}~${b.e.getHours() === 0 && b.e.getMinutes() === 0 ? '24:00' : hmOf(b.e)} ${b.what.join('、')}`;
    }
    return hit;
}

// 建議一個固定時段：撞到最少天的，同樣少就挑早上 9 點以後最早的
function suggestTime(dates, busy, minutes) {
    let best = null;
    const starts = [];
    for (let t = 9 * 60; t + minutes <= 22 * 60; t += 30) starts.push(t);
    for (let t = 8 * 60; t < 9 * 60; t += 30) starts.push(t);
    for (const t of starts) {
        // 今天已經過了的時段不算（只是今天那堂跳過），不然會一直建議今天還沒過的時間
        const n = Object.values(conflictsFor(dates, busy, hm(t), minutes)).filter(x => x !== PASSED).length;
        if (!best || n < best.n) best = { time: hm(t), n };
        if (n === 0) break;
    }
    return best;
}

const mdOf = (day) => { const d = new Date(`${day}T00:00`); return `${d.getMonth() + 1}/${d.getDate()}`; };

function WeeklyPlanner({ init, students, onDone, onPickDates }) {
    const [p, setP] = useState(() => ({ ...init, minutes: +init.minutes || 60, studentId: init.studentId || (students.length === 1 ? students[0].id : ''), location: '' }));
    const set = (k, v) => setP(x => ({ ...x, [k]: v }));
    // 老師已經講了期間（例如「一月的課」）：不列期間選項，只顯示是哪段日子；要改再按「改期間」
    const [pickRange, setPickRange] = useState(() => !init.named);
    const [scan, setScan] = useState(null);     // { list, google }
    const [scanning, setScanning] = useState(false);
    const [scanError, setScanError] = useState('');
    const [time, setTime] = useState(init.time || '');   // 老師要排的固定時間（沒講就用建議的）
    const [step, setStep] = useState('scan');   // scan → form
    const [approval, setApproval] = useState(null);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');

    const dates = useMemo(() => weeklyDates(p.weekdays, p.from, p.to), [p.weekdays, p.from, p.to]);
    // 還沒選星期幾：先查整段期間每一天，讓老師看哪幾天有事再決定
    const allDates = useMemo(() => weeklyDates([0, 1, 2, 3, 4, 5, 6], p.from, p.to), [p.from, p.to]);
    const shownDates = p.weekdays.length ? dates : allDates;
    const runScan = async () => {
        if (!allDates.length) return;
        setScanning(true); setScanError('');
        try { setScan(await scanBusy(p.from, p.to, p.studentId)); } catch (e) { setScanError(friendlyError(e)); setScan(null); }
        setScanning(false);
    };
    useEffect(() => { runScan(); }, [p.from, p.to, p.studentId]); // eslint-disable-line react-hooks/exhaustive-deps

    const busyMap = useMemo(() => (scan ? busyByDate(shownDates, scan.list) : {}), [scan, shownDates]);
    const suggestion = useMemo(() => (scan && dates.length ? suggestTime(dates, busyMap, p.minutes) : null), [scan, dates, busyMap, p.minutes]);
    const useTime = time || suggestion?.time || '';
    const hits = useMemo(() => (scan && useTime ? conflictsFor(dates, busyMap, useTime, p.minutes) : {}), [scan, dates, busyMap, useTime, p.minutes]);
    const okDates = dates.filter(d => !hits[d]);
    const skipped = dates.filter(d => hits[d]);

    const student = students.find(s => s.id === p.studentId);
    const subjects = student?.subjects || [];
    useEffect(() => { if (subjects.length === 1 && p.subject !== subjects[0]) set('subject', subjects[0]); }, [p.studentId, subjects.length]); // eslint-disable-line react-hooks/exhaustive-deps
    useEffect(() => {
        if (p.mode === 'offline' && p.studentId && !p.location) set('location', localStorage.getItem(`teatime_class_location_${p.studentId}`) || '');
    }, [p.mode, p.studentId]); // eslint-disable-line react-hooks/exhaustive-deps

    const wdText = p.weekdays.length ? p.weekdays.slice().sort((a, b) => ((a + 6) % 7) - ((b + 6) % 7)).map(d => `週${WEEK[d]}`).join('、') : '';
    const missing = [!p.studentId && '學生', !p.subject && '科目', !p.mode && '線上還是實體', p.mode === 'offline' && !p.location.trim() && '上課地點', !useTime && '時間'].filter(Boolean);

    const create = async () => {
        setApproval(null); setBusy(true); setError('');
        const location = p.mode === 'offline' ? p.location.trim() : '';
        if (location) localStorage.setItem(`teatime_class_location_${p.studentId}`, location);
        const done = [], failed = [];
        for (const day of okDates) {
            const s = new Date(`${day}T${useTime}`), e = new Date(s.getTime() + p.minutes * 60000);
            try {
                await callTool('calendar', 'create_class', {
                    student_id: p.studentId, subject: p.subject, start: s.toISOString(), end: e.toISOString(), mode: p.mode,
                    ...(location && { location }), allow_google_busy: true, allow_same_day: true,
                }, { approved: true });
                done.push(day);
            } catch (err) { failed.push(`${mdOf(day)}：${friendlyError(err)}`); }
        }
        setBusy(false);
        const t = span(useTime, p.minutes);
        onDone([
            done.length ? `已經幫您安排了！${student?.name}的${p.subject}課，${wdText} ${t}（${p.mode === 'online' ? '線上' : `實體・${location}`}），共 ${done.length} 堂：\n${done.map(mdOf).join('、')}` : '',
            skipped.length ? `跳過：${skipped.map(d => `${mdOf(d)}（${hits[d]}）`).join('、')}` : '',
            failed.length ? `沒有排成功：\n${failed.join('\n')}` : '',
            done.length ? `${student?.name}的星星助教會收到新課程通知。\n詳細的主題、教材尚未填寫，您可以去「管理學生」→ ${student?.name} 的排課一一填入，或是告訴我您想要填哪些天（例如「${mdOf(done[0])}${done[1] ? `、${mdOf(done[1])}` : ''} 的主題是一元一次方程式」）。` : '',
        ].filter(Boolean).join('\n\n'));
    };

    const input = 'border border-[#B3B0A6] rounded-lg px-2.5 py-1.5 text-sm font-sans focus:outline-none focus:border-[#8299A8] bg-white';
    const label = 'block text-xs font-sans text-[#8299A8] mb-1';
    const chip = (on) => `text-xs font-sans rounded-full px-3 py-1 border ${on ? 'bg-[#8299A8] border-[#8299A8] text-white' : 'border-[#B3B0A6] text-[#5D5963] hover:bg-[#F4F4F1]'}`;
    const today = new Date(); today.setHours(0, 0, 0, 0);
    const toggleDay = (d) => set('weekdays', p.weekdays.includes(d) ? p.weekdays.filter(x => x !== d) : [...p.weekdays, d]);
    const busyDays = Object.keys(busyMap);
    const googleNote = scan?.google === 'none' ? '（還沒連接 Google 日曆，只查了 TeaTime 的課）' : scan?.google === 'error' ? '（讀不到 Google 日曆，只查了 TeaTime 的課，請自己再確認）' : '';

    return (
        <div className="w-full sm:max-w-xl bg-[#F4F4F1] rounded-2xl p-4 space-y-3 text-[#5D5963]">
            <div className="flex items-center gap-2 font-bold text-sm"><CalendarPlus className="w-4 h-4 text-[#8299A8]" />每週固定排課</div>

            {/* 排哪幾個星期幾、排多久 */}
            <div className="space-y-1.5">
                <div className="flex flex-wrap gap-1.5">
                    {[1, 2, 3, 4, 5, 6, 0].map(d => <button key={d} type="button" className={chip(p.weekdays.includes(d))} onClick={() => toggleDay(d)} disabled={step === 'form'}>週{WEEK[d]}</button>)}
                </div>
                <div className="flex flex-wrap items-center gap-1.5 text-xs">
                    {pickRange && RANGES.map(r => { const to = ymd(r.to(today)); return <button key={r.key} type="button" className={chip(p.from === ymd(today) && p.to === to)} disabled={step === 'form'} onClick={() => setP(x => ({ ...x, from: ymd(today), to }))}>{r.label}</button>; })}
                    <span className="text-[#8299A8]">{p.from && p.to ? `${!pickRange && p.from.slice(0, 4) !== String(today.getFullYear()) ? `${p.from.slice(0, 4)} 年 ` : ''}${mdOf(p.from)}–${mdOf(p.to)}${wdText ? `的每${wdText}，共 ${dates.length} 天` : ''}` : ''}</span>
                    {!pickRange && step !== 'form' && <button type="button" className="text-[#8299A8] underline" onClick={() => setPickRange(true)}>改期間</button>}
                </div>
            </div>

            {!allDates.length ? <div className="text-sm text-[#BA8781]">這段期間都過了，換一個期間。</div>
                : p.weekdays.length > 0 && !dates.length ? <div className="text-sm text-[#BA8781]">這段期間沒有{wdText}（或都過了），換一個期間。</div>
                : scanning ? <div className="text-sm text-[#8299A8] flex items-center gap-2"><Loader className="w-4 h-4 animate-spin" />查您的行事曆中…</div>
                : scanError ? <div className="text-sm text-[#BA8781]">查不到行事曆：{scanError} <button className="underline" onClick={runScan}>再查一次</button></div>
                : scan && (
                    <div className="rounded-lg bg-white border border-[#E8E6E1] p-3 text-sm space-y-2 leading-relaxed">
                        <p>已查詢您的行事曆{googleNote}：
                            {busyDays.length
                                ? <>您 {busyDays.map(d => `${mdOf(d)} 的 ${busyMap[d].map(b => `${hmOf(b.s)}~${b.e.getHours() === 0 && b.e.getMinutes() === 0 ? '24:00' : hmOf(b.e)}`).join('、')}`).join('、')} 有事情，請避開這些時段。</>
                                : p.weekdays.length ? <>這 {dates.length} 天的{wdText}都沒有事情。</> : <>{mdOf(p.from)}–{mdOf(p.to)} 都沒有事情。</>}
                        </p>
                        {!p.weekdays.length && (
                            <p className="text-[#8299A8]">要排每週幾？點上面的星期（可以選好幾個），我再建議一個大部分日子都沒事的固定時段。
                                <button type="button" className="ml-1 text-xs underline" onClick={onPickDates}>不是每週固定？改成指定日期</button></p>
                        )}
                        {/* 老師沒講時間，或講的時間會跳過比較多天：建議一個時段 */}
                        {suggestion && step === 'scan' && (!init.time || suggestion.n < skipped.length) && (
                            <p>若您要安排固定時間，可以安排 <b>{span(suggestion.time, p.minutes)}</b>，{(() => {
                                const sc = Object.entries(conflictsFor(dates, busyMap, suggestion.time, p.minutes));
                                const passed = sc.filter(([, why]) => why === PASSED).map(([d]) => mdOf(d));
                                if (!sc.length) return `${dates.length} 天都沒事`;
                                if (suggestion.n === 0) return `其他 ${dates.length - sc.length} 天都沒事（${passed.join('、')} 今天這個時間已經過了，會跳過）`;
                                return `大部分時段都沒事（${sc.map(([d, why]) => `${mdOf(d)}${why === PASSED ? '（已經過了）' : ''}`).join('、')} 會跳過）`;
                            })()}，要幫您安排嗎？
                                {useTime !== suggestion.time && <button type="button" className="ml-1 text-xs text-[#8299A8] underline" onClick={() => setTime(suggestion.time)}>改用這個時間</button>}</p>
                        )}
                        {/* 換時間／換長度：撞到的那幾天跳過 */}
                        {p.weekdays.length > 0 && <div className="flex flex-wrap items-center gap-1.5 text-xs">
                            <span className="text-[#8299A8]">{step === 'scan' ? '或換時間：' : '時間：'}</span>
                            <input type="time" className={input} value={useTime} onChange={e => setTime(e.target.value)} />
                            <select className={input} value={p.minutes} onChange={e => set('minutes', +e.target.value)}>
                                {[30, 45, 60, 90, 120, 150, 180].map(n => <option key={n} value={n}>{n % 60 ? `${n} 分鐘` : `${n / 60} 小時`}</option>)}
                            </select>
                        </div>}
                        {p.weekdays.length > 0 && useTime && (time || init.time || step === 'form') && (
                            <p className={skipped.length ? 'text-[#BA8781]' : 'text-[#5E8A62]'}>
                                {span(useTime, p.minutes)}：{skipped.length
                                    ? `OK，不過會跳過 ${skipped.map(d => `${mdOf(d)}（${hits[d]}）`).join('、')}，其他 ${okDates.length} 天可以排。`
                                    : `${okDates.length} 天都可以排。`}
                            </p>
                        )}
                    </div>
                )}

            {step === 'scan' && (
                <div className="flex justify-end gap-2">
                    <Btn variant="ghost" className="!py-1.5 text-xs" onClick={() => onDone(null)}>不排了</Btn>
                    {scan && !scanning && p.weekdays.length > 0 && useTime && <Btn className="!py-1.5 text-xs" disabled={!okDates.length} onClick={() => { setTime(useTime); setStep('form'); }}>
                        <Check className="w-3.5 h-3.5" />好，排 {span(useTime, p.minutes)}{skipped.length ? `（跳過 ${skipped.length} 天）` : ''}</Btn>}
                </div>
            )}

            {step === 'form' && (
                <>
                    <div className="grid grid-cols-2 gap-2">
                        <label className="text-xs">
                            <span className={label}>學生 *{students.length === 1 ? `（是${students[0].name}嗎？）` : ''}</span>
                            <select className={`${input} w-full`} value={p.studentId} onChange={e => setP(x => ({ ...x, studentId: e.target.value, subject: '', location: '' }))}>
                                <option value="">— 選學生 —</option>
                                {students.map(s => <option key={s.id} value={s.id}>{s.name}{s.grade ? `（${s.grade}）` : ''}</option>)}
                            </select>
                        </label>
                        <label className="text-xs">
                            <span className={label}>科目 *</span>
                            {subjects.length > 1 ? (
                                <select className={`${input} w-full`} value={p.subject} onChange={e => set('subject', e.target.value)}>
                                    <option value="">— {student.name}上 {subjects.length} 科，選一科 —</option>
                                    {subjects.map(s => <option key={s}>{s}</option>)}
                                </select>
                            ) : <div className={`${input} w-full text-[#8299A8]`}>{p.subject || (p.studentId ? '這位學生沒有科目' : '先選學生')}</div>}
                        </label>
                    </div>
                    <div>
                        <span className={label}>上課方式 *</span>
                        <div className="flex gap-1.5">
                            <button type="button" className={chip(p.mode === 'online')} onClick={() => set('mode', 'online')}>線上</button>
                            <button type="button" className={chip(p.mode === 'offline')} onClick={() => set('mode', 'offline')}>實體</button>
                        </div>
                        {p.mode === 'offline' && <input className={`${input} w-full mt-1.5`} value={p.location} maxLength={200} onChange={e => set('location', e.target.value)} placeholder="上課地點，例如：學生家（新北市新莊區中正路 510 號）" />}
                    </div>
                    <div className="text-xs text-[#8299A8]">會排 {okDates.length} 堂：{okDates.map(mdOf).join('、')}。主題、教材排好後再填。</div>
                    {error && <div className="text-xs text-[#BA8781]">{error}</div>}
                    <div className="flex items-center justify-end gap-2">
                        {missing.length > 0 && <span className="text-xs text-[#BA8781] mr-auto">一定要填：{missing.join('、')}</span>}
                        <Btn variant="ghost" className="!py-1.5 text-xs" disabled={busy} onClick={() => setStep('scan')}>回去改時間</Btn>
                        <Btn variant="green" className="!py-1.5 text-xs" disabled={busy || missing.length > 0 || !okDates.length}
                             onClick={() => setApproval({ server: 'calendar', tool: 'create_class', args: { student_id: p.studentId, subject: p.subject, count: okDates.length },
                                 summary: `幫${student?.name}排 ${okDates.length} 堂${p.subject}（${wdText} ${span(useTime, p.minutes)}），要排嗎？`,
                                 preview: `${p.mode === 'online' ? '線上' : `實體（${p.location.trim()}）`}\n${okDates.map(mdOf).join('、')}` + (skipped.length ? `\n跳過：${skipped.map(mdOf).join('、')}` : '') })}>
                            {busy ? <Loader className="w-3.5 h-3.5 animate-spin" /> : <CalendarPlus className="w-3.5 h-3.5" />}{busy ? '排課中…' : `排這 ${okDates.length} 堂`}</Btn>
                    </div>
                </>
            )}
            <ApprovalDialog request={approval} onApprove={create} onCancel={() => setApproval(null)} />
        </div>
    );
}

// 一次排很多天、有些資料還沒給：排好後在對話裡問要不要補（也可以直接跟 AI 說）。
// 補的時候用 calendar/update_class_info，一次改剛剛排的那幾堂（不改時間，不用核准）
export function ScheduleFollowup({ followup, onDone }) {
    const { ids, gaps, subject } = followup;
    const [v, setV] = useState({ title: '', material: '', location: '' });
    const [materials, setMaterials] = useState([]);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    useEffect(() => { if (gaps.includes('教材')) MaterialService.listMaterials().then(setMaterials).catch(() => setMaterials([])); }, []); // eslint-disable-line react-hooks/exhaustive-deps
    const mats = materials.filter(m => coreSubject(m.subject) === coreSubject(subject));
    const filled = (gaps.includes('主題') && v.title.trim()) || (gaps.includes('教材') && v.material) || (gaps.includes('上課地點') && v.location.trim());
    const save = async () => {
        setBusy(true); setError('');
        try {
            await callTool('calendar', 'update_class_info', {
                class_ids: ids,
                ...(v.title.trim() && { title: v.title.trim() }),
                ...(v.location.trim() && { location: v.location.trim() }),
                ...(v.material === NO_MATERIAL ? { no_material: true } : v.material && { material_id: v.material }),
            });
            const what = [v.title.trim() && `主題「${v.title.trim()}」`, v.material && (v.material === NO_MATERIAL ? '不用教材' : `教材「${mats.find(m => String(m.id) === v.material)?.filename}」`),
                v.location.trim() && `地點「${v.location.trim()}」`].filter(Boolean);
            onDone(`已幫這 ${ids.length} 堂課補上${what.join('、')}。`);
        } catch (e) { setError(friendlyError(e)); setBusy(false); }
    };
    const input = 'border border-[#B3B0A6] rounded-lg px-2.5 py-1.5 text-sm font-sans focus:outline-none focus:border-[#8299A8] bg-white w-full';
    return (
        <div className="w-full sm:max-w-xl bg-[#F4F4F1] rounded-2xl p-4 space-y-2 text-[#5D5963]">
            <div className="text-xs font-sans text-[#8299A8]">補上剛剛 {ids.length} 堂課的資料（沒填的就先不補）</div>
            {gaps.includes('主題') && <input className={input} value={v.title} maxLength={100} placeholder="主題，例如：一元一次方程式" onChange={e => setV({ ...v, title: e.target.value })} />}
            {gaps.includes('教材') && (
                <select className={input} value={v.material} onChange={e => setV({ ...v, material: e.target.value })}>
                    <option value="">教材：先不選（當天會提醒你）</option>
                    <option value={NO_MATERIAL}>不用教材（螢幕分享／口頭講解）</option>
                    {mats.map(m => <option key={m.id} value={String(m.id)}>{m.filename}{m.grade ? `［${m.grade}］` : ''}</option>)}
                </select>
            )}
            {gaps.includes('上課地點') && <input className={input} value={v.location} maxLength={200} placeholder="上課地點" onChange={e => setV({ ...v, location: e.target.value })} />}
            {error && <div className="text-xs text-[#BA8781]">{error}</div>}
            <div className="flex justify-end gap-2">
                <Btn variant="ghost" className="!py-1.5 text-xs" disabled={busy} onClick={() => onDone(null)}>先不用</Btn>
                <Btn className="!py-1.5 text-xs" disabled={busy || !filled} onClick={save}>{busy ? <Loader className="w-3.5 h-3.5 animate-spin" /> : <Check className="w-3.5 h-3.5" />}補上</Btn>
            </div>
        </div>
    );
}
