// ======================================================================
// 檔案：teatime-frontend/src/views/teacher/ExamScoresCard.jsx
// 這是什麼：學生資料頁的「學校段考・模考成績」：登記成績、每一科進步多少、成績走勢圖、全部成績列表。
// 用到的 MCP 工具：records/get_exam_progress、record_exam_score、delete_exam_score
// 進步多少是 server 用程式算的（換成百分制再比，滿分不同的模考也能比），不讓 AI 算
// ======================================================================
import { useMemo, useState } from 'react';
import { Plus, Trash2, TrendingUp, TrendingDown, Minus, X } from 'lucide-react';
import { callTool, refreshServer } from '../../mcp/client.js';
import { useTool } from '../../mcp/useTool.js';
import { Btn, ErrorBox, Loading, ToolBadge } from './ui.jsx';
import { friendlyError } from '../../errors.js';
import { confirmDialog } from '../../../components/ConfirmDialog.jsx';

// 科目顏色跟著科目走（不管篩選後剩幾科，數學永遠是藍色）。這 5 色用 dataviz 的驗證程式檢查過色盲可分辨；
// 對比偏低的顏色旁邊一定有文字標籤（圖上直接標科目、下面有成績表），不只靠顏色辨認
const SUBJECT_COLOR = { 數學: '#257de0', 國文: '#f47230', 英文: '#00b894', 社會: '#f2a600', 自然: '#ee7fac' };
const colorOf = (sub) => SUBJECT_COLOR[sub] || '#8299A8';
const TYPES = ['全部', '段考', '模考'];
const EXAM_NAMES = ['第一次段考', '第二次段考', '第三次段考', '第一次模考', '第二次模考', '第三次模考'];
const today = () => new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10);
const shortDate = (d) => { const [, m, day] = d.split('-'); return `${+m}/${+day}`; };
const pct = (v) => (Number.isInteger(v) ? v : v.toFixed(1));

function Change({ value, label }) {
    if (value == null) return <span className="text-[12.5px] text-[#B3B0A6]">只有一次成績</span>;
    const up = value >= 3, down = value <= -3;
    const Icon = up ? TrendingUp : down ? TrendingDown : Minus;
    const color = up ? '#5E8A62' : down ? '#BA8781' : '#8299A8';
    return (
        <span className="inline-flex items-center gap-1 text-xs font-medium" style={{ color }}>
            <Icon className="w-3.5 h-3.5" />{label} {value > 0 ? '+' : ''}{pct(value)} 分{up ? '（進步）' : down ? '（退步）' : '（持平）'}
        </span>
    );
}

// 每一科一格：最近一次的分數（百分制）、比上次、比第一次
function SubjectTiles({ subjects }) {
    return (
        // 每格至少 11rem，放得下幾格就排幾格（固定 5 欄時，窄螢幕「比上次 +8 分（進步）」會被擠成兩行）
        <div className="grid grid-cols-[repeat(auto-fill,minmax(11rem,1fr))] gap-2 mb-4">
            {subjects.map(s => (
                <div key={s.subject} className="rounded-xl border border-[#E8E6E1] bg-white p-3">
                    <div className="flex items-center gap-1.5 text-xs font-sans text-[#8299A8]">
                        <span className="w-2.5 h-2.5 rounded-full" style={{ backgroundColor: colorOf(s.subject) }} />{s.subject}
                    </div>
                    <div className="text-2xl font-bold text-[#5D5963] mt-1">{pct(s.latest.percent)}</div>
                    <div className="text-[12.5px] font-sans text-[#B3B0A6] mb-1 truncate">{s.latest.examName}{s.latest.fullScore !== 100 && `（${s.latest.score}/${s.latest.fullScore}）`}</div>
                    <div className="font-sans"><Change value={s.change} label="比上次" /></div>
                    {s.sinceFirst != null && s.count > 2 && <div className="text-[12.5px] font-sans text-[#8299A8] mt-0.5">比第一次 {s.sinceFirst > 0 ? '+' : ''}{pct(s.sinceFirst)} 分</div>}
                </div>
            ))}
        </div>
    );
}

// 走勢圖：橫軸是每一次考試（照日期），縱軸 0–100（百分制）。一科一條線，線尾直接標科目名稱
function TrendChart({ scores }) {
    const [hover, setHover] = useState(null);
    const exams = useMemo(() => {
        const seen = new Map();
        scores.forEach(r => { const k = `${r.date}|${r.examName}`; if (!seen.has(k)) seen.set(k, { key: k, date: r.date, name: r.examName }); });
        return [...seen.values()].sort((a, b) => a.date.localeCompare(b.date) || a.name.localeCompare(b.name));
    }, [scores]);
    const subjects = [...new Set(scores.map(r => r.subject))];
    if (exams.length < 2) return <div className="text-sm font-sans text-[#B3B0A6] py-6 text-center">登記兩次以上的考試，就會畫出成績走勢</div>;

    const W = 640, H = 220, L = 36, R = 64, T = 12, B = 44;
    const x = (i) => L + (exams.length === 1 ? 0 : (i * (W - L - R)) / (exams.length - 1));
    const y = (v) => T + ((100 - v) * (H - T - B)) / 100;
    const idx = new Map(exams.map((e, i) => [e.key, i]));
    const lines = subjects.map(sub => ({
        sub, pts: scores.filter(r => r.subject === sub).map(r => ({ ...r, i: idx.get(`${r.date}|${r.examName}`) })).sort((a, b) => a.i - b.i),
    }));
    // 線尾的科目名稱：太靠近的往下推，避免疊在一起
    const ends = lines.map(l => ({ sub: l.sub, y: y(l.pts[l.pts.length - 1].percent), x: x(l.pts[l.pts.length - 1].i) })).sort((a, b) => a.y - b.y);
    ends.forEach((e, k) => { if (k && e.y - ends[k - 1].y < 16) e.y = ends[k - 1].y + 16; });

    return (
        <div className="relative">
            <div className="flex flex-wrap gap-3 mb-1 text-xs font-sans text-[#5D5963]" aria-hidden="true">
                {subjects.map(sub => <span key={sub} className="flex items-center gap-1.5"><span className="w-3 h-0.5 rounded" style={{ backgroundColor: colorOf(sub) }} />{sub}</span>)}
            </div>
            <svg viewBox={`0 0 ${W} ${H}`} className="w-full h-auto" role="img" aria-label={`成績走勢：${subjects.join('、')}，共 ${exams.length} 次考試`}>
                {[0, 25, 50, 75, 100].map(v => (
                    <g key={v}>
                        <line x1={L} x2={W - R} y1={y(v)} y2={y(v)} stroke="#E8E6E1" strokeWidth="1" />
                        <text x={L - 6} y={y(v) + 4} textAnchor="end" fontSize="12" fill="#B3B0A6">{v}</text>
                    </g>
                ))}
                {exams.map((e, i) => (
                    // 第一個靠左、最後一個靠右對齊，才不會壓到左邊的分數刻度或超出圖
                    <text key={e.key} x={x(i)} y={H - B + 16} textAnchor={i === 0 ? 'start' : i === exams.length - 1 ? 'end' : 'middle'} fontSize="12" fill="#8299A8">
                        <tspan x={x(i)}>{shortDate(e.date)}</tspan>
                        <tspan x={x(i)} dy="12">{e.name.length > 6 ? e.name.slice(-5) : e.name}</tspan>
                    </text>
                ))}
                {lines.map(({ sub, pts }) => (
                    <g key={sub}>
                        <polyline points={pts.map(p => `${x(p.i)},${y(p.percent)}`).join(' ')} fill="none" stroke={colorOf(sub)} strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" />
                        {pts.map(p => (
                            <g key={p.id} onMouseEnter={() => setHover(p)} onMouseLeave={() => setHover(null)}>
                                <circle cx={x(p.i)} cy={y(p.percent)} r="12" fill="transparent" />
                                <circle cx={x(p.i)} cy={y(p.percent)} r={hover?.id === p.id ? 6 : 4.5} fill={colorOf(sub)} stroke="#fff" strokeWidth="2" />
                            </g>
                        ))}
                    </g>
                ))}
                {ends.map(e => <text key={e.sub} x={e.x + 9} y={e.y + 4} fontSize="13" fill="#5D5963">{e.sub}</text>)}
            </svg>
            {hover && (
                <div className="absolute pointer-events-none bg-white border border-[#E8E6E1] shadow-md rounded-lg px-2.5 py-1.5 text-xs font-sans text-[#5D5963]"
                     style={{ left: `${(x(hover.i) / W) * 100}%`, top: `${(y(hover.percent) / H) * 100}%`, transform: 'translate(-50%, calc(-100% - 8px))' }}>
                    <div className="flex items-center gap-1.5 font-medium"><span className="w-2 h-2 rounded-full" style={{ backgroundColor: colorOf(hover.subject) }} />{hover.subject}・{hover.examName}</div>
                    <div>{hover.score} / {hover.fullScore} 分{hover.fullScore !== 100 && `（百分制 ${pct(hover.percent)}）`}・{hover.date}</div>
                </div>
            )}
        </div>
    );
}

// 登記成績：一次考試可以同時填好幾科（只會出現你教這位學生的科目）
function AddScores({ s, onClose, onSaved }) {
    const [f, setF] = useState({ exam_type: '段考', exam_name: '', exam_date: today(), full_score: 100 });
    const [scores, setScores] = useState({});
    const [state, setState] = useState({ busy: false, error: null });
    const input = 'w-full border border-[#B3B0A6] rounded-lg px-3 py-1.5 text-sm bg-white focus:outline-none focus:border-[#8299A8]';
    const save = async () => {
        const filled = s.subjects.filter(sub => String(scores[sub] ?? '').trim() !== '');
        if (!f.exam_name.trim()) return setState({ busy: false, error: { message: '請填考試名稱，例如「第一次段考」' } });
        if (!filled.length) return setState({ busy: false, error: { message: '至少填一科的分數' } });
        const full = Number(f.full_score);
        const bad = filled.filter(sub => !/^\d+$/.test(String(scores[sub]).trim()) || Number(scores[sub]) > full);
        if (bad.length) return setState({ busy: false, error: { message: `${bad.join('、')} 的分數要是 0 到 ${full} 的整數` } });
        setState({ busy: true, error: null });
        const failed = [];
        for (const sub of filled) {
            try {
                await callTool('records', 'record_exam_score', { student_id: s.id, subject: sub, ...f, exam_name: f.exam_name.trim(), full_score: full, score: Number(scores[sub]) });
            } catch (e) { failed.push(`${sub}：${friendlyError(e)}`); }
        }
        refreshServer('records');
        onSaved();
        if (failed.length) setState({ busy: false, error: { message: `有些科目沒登記成功（其他已存好）：${failed.join('；')}` } });
        else onClose();
    };
    return (
        <div className="rounded-xl border border-[#E8E6E1] bg-[#F4F4F1]/50 p-3 mb-4 space-y-3 text-sm font-sans">
            <div className="flex items-center justify-between">
                <div className="font-medium text-[#5D5963]">登記成績</div>
                <button onClick={onClose} aria-label="關閉" className="text-[#B3B0A6] hover:text-[#5D5963]"><X className="w-4 h-4" /></button>
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                <label className="text-xs text-[#8299A8]">種類
                    <select className={input} value={f.exam_type} onChange={e => setF({ ...f, exam_type: e.target.value })}>
                        <option>段考</option><option>模考</option>
                    </select>
                </label>
                <label className="text-xs text-[#8299A8] col-span-2 sm:col-span-1">考試名稱
                    <input className={input} list="exam-names" value={f.exam_name} onChange={e => setF({ ...f, exam_name: e.target.value })} placeholder="第一次段考" />
                    <datalist id="exam-names">{EXAM_NAMES.filter(n => n.includes(f.exam_type)).map(n => <option key={n} value={n} />)}</datalist>
                </label>
                <label className="text-xs text-[#8299A8]">考試日期
                    <input className={input} type="date" max={today()} value={f.exam_date} onChange={e => setF({ ...f, exam_date: e.target.value })} />
                </label>
                <label className="text-xs text-[#8299A8]">滿分
                    <input className={input} type="number" min="1" value={f.full_score} onChange={e => setF({ ...f, full_score: e.target.value })} />
                </label>
            </div>
            <div className="flex flex-wrap gap-2">
                {s.subjects.map(sub => (
                    <label key={sub} className="text-xs text-[#8299A8] w-24">{sub}
                        <input className={input} inputMode="numeric" value={scores[sub] ?? ''} onChange={e => setScores({ ...scores, [sub]: e.target.value })} placeholder="分數" />
                    </label>
                ))}
            </div>
            <p className="text-[12.5px] text-[#B3B0A6]">只能登記你教 {s.name} 的科目；沒考或還不知道的科目留空就好。</p>
            <ErrorBox error={state.error} />
            <div className="flex items-center justify-between">
                <ToolBadge server="records" tool="record_exam_score" />
                <Btn className="!py-1.5 text-xs" disabled={state.busy} onClick={save}>{state.busy ? '儲存中…' : '儲存'}</Btn>
            </div>
        </div>
    );
}

export default function ExamScoresCard({ s }) {
    const prog = useTool('records', 'get_exam_progress', { student_id: s.id });
    const [adding, setAdding] = useState(false);
    const [type, setType] = useState('全部');
    const [delError, setDelError] = useState(null);
    const all = prog.data?.scores || [];
    const scores = type === '全部' ? all : all.filter(r => r.examType === type);
    // 篩選後的進步也要重算：只比同一種考試（段考比段考、模考比模考）
    const subjects = useMemo(() => {
        if (type === '全部') return prog.data?.subjects || [];
        return [...new Set(scores.map(r => r.subject))].map(sub => {
            const h = scores.filter(r => r.subject === sub);
            const last = h[h.length - 1], prev = h[h.length - 2];
            return { subject: sub, count: h.length, latest: last, change: prev ? +(last.percent - prev.percent).toFixed(1) : null,
                     sinceFirst: h.length > 1 ? +(last.percent - h[0].percent).toFixed(1) : null };
        });
    }, [type, scores, prog.data]);
    const reload = () => { refreshServer('records'); prog.reload(); };
    const remove = async (r) => {
        if (!(await confirmDialog(`刪除「${r.examName}」的${r.subject}（${r.score} 分）？`, { detail: '刪掉後要重新登記。' }))) return;
        setDelError(null);
        try { await callTool('records', 'delete_exam_score', { score_id: r.id }); reload(); } catch (e) { setDelError(e); }
    };

    return (
        <div className="morandi-card p-5">
            <div className="flex items-center justify-between gap-2 mb-3">
                <div className="font-bold text-[#5D5963]">學校段考・模考成績</div>
                {!adding && <Btn className="!py-1.5 text-xs" onClick={() => setAdding(true)}><Plus className="w-3.5 h-3.5" />登記成績</Btn>}
            </div>
            {adding && <AddScores s={s} onClose={() => setAdding(false)} onSaved={reload} />}
            <ErrorBox error={prog.error || delError} />
            {prog.loading && !prog.data ? <Loading /> : all.length === 0 ? (
                <div className="text-sm font-sans text-[#B3B0A6] py-6 text-center">還沒有登記過 {s.name} 的段考、模考成績。按「登記成績」開始記錄，就能看到每一科的進步。</div>
            ) : (
                <>
                    <div className="flex gap-1.5 mb-3" role="group" aria-label="考試種類">
                        {TYPES.map(t => (
                            <button key={t} onClick={() => setType(t)} aria-pressed={type === t}
                                    className={`px-3 py-1 rounded-full text-xs font-sans border ${type === t ? 'bg-[#8299A8] border-[#8299A8] text-white' : 'border-[#E8E6E1] text-[#5D5963] hover:border-[#B3B0A6]'}`}>{t}</button>
                        ))}
                    </div>
                    {scores.length === 0 ? <div className="text-sm font-sans text-[#B3B0A6] py-6 text-center">還沒有{type}成績</div> : (
                        <>
                            <SubjectTiles subjects={subjects} />
                            <TrendChart scores={scores} />
                            <details className="mt-3">
                                <summary className="text-xs font-sans text-[#8299A8] cursor-pointer hover:underline">全部成績（{scores.length} 筆）</summary>
                                <table className="w-full mt-2 text-xs font-sans text-[#5D5963]">
                                    <thead><tr className="text-left text-[#8299A8]"><th className="py-1 font-normal">日期</th><th className="font-normal">考試</th><th className="font-normal">科目</th><th className="font-normal text-right">分數</th><th /></tr></thead>
                                    <tbody>
                                        {[...scores].reverse().map(r => (
                                            <tr key={r.id} className="border-t border-[#F4F4F1]">
                                                <td className="py-1.5">{r.date}</td>
                                                <td>{r.examType}・{r.examName}</td>
                                                <td><span className="inline-flex items-center gap-1"><span className="w-2 h-2 rounded-full" style={{ backgroundColor: colorOf(r.subject) }} />{r.subject}</span></td>
                                                <td className="text-right">{r.score}{r.fullScore !== 100 && ` / ${r.fullScore}`}</td>
                                                <td className="text-right w-8">
                                                    <button onClick={() => remove(r)} aria-label={`刪除 ${r.examName} ${r.subject}`} className="text-[#B3B0A6] hover:text-[#BA8781]"><Trash2 className="w-3.5 h-3.5" /></button>
                                                </td>
                                            </tr>
                                        ))}
                                    </tbody>
                                </table>
                            </details>
                        </>
                    )}
                </>
            )}
            <div className="mt-3"><ToolBadge server="records" tool="get_exam_progress" /></div>
        </div>
    );
}
