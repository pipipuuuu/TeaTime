// ======================================================================
// 檔案：teatime-frontend/src/views/teacher/WeakPractice.jsx
// 這是什麼：學生分析「建議下次練習」底下的「針對弱點出題」。
//          老師勾選學生最常錯的觀念（例如氣候圖判讀、季風），每個觀念照選的題型出題存進題庫。
//          題型和智能出題同一份（src/examSections.js）：社會有題組、國文有字音字形、英文有克漏字…
//          出好的題目直接在這裡展開看（題目、答案、AI 驗算結果），點一題看詳解，不好的可以刪掉。
//          全程走 MCP：recommend_practice 給每個觀念是哪一科、對到哪個課本單元（topic_info），
//          再呼叫 questions 的 generate_exam（focus_concept：每一題都只考這個觀念）。
//          出好的題目主題就是那個觀念，「建議下次練習」重新讀一次就會列出來。
// ======================================================================
import { useCallback, useEffect, useRef, useState } from 'react';
import { Sparkles, ChevronDown, ChevronRight } from 'lucide-react';
import { ERR, refreshServer } from '../../mcp/client.js';
import { generateExam } from '../../mcp/generateExam.js';
import { getAiFirst } from '../../aiFirst.js';
import { friendlyError } from '../../errors.js';
import { ExamService } from '../../../services/api.js';
import ExamDetailModal from '../../../components/ExamDetailModal.jsx';
import { Btn } from './ui.jsx';
import { defaultSections, rowCount, sectionSubject, toSections } from '../../examSections.js';

const MAX_PER_CONCEPT = 30;   // 後端單次最多 30 題

// 期末 demo：學生預設勾哪些觀念、題型出幾題（key 是學生 ID）。
// 王大同（s03）：氣候圖判讀＋等高線判讀，社會單選 2 題、題組 2 組×2 題。
// 後端 services/demo_practice.py 認得這組設定（學生、觀念、題型都一樣才算），改這裡要一起改那邊。
const PRESETS = {
    s03: { topics: ['氣候圖判讀', '等高線判讀'],
           rows: { soc_single: { count: 2 }, soc_group: { unit: 2, sizes: [2, 2] }, soc_short: { count: 0 } } },
};

// 針對弱點出題的預設題型：這科的大題都先設 0，第一個單題的選擇題設 3 題；題組記下原本每組幾題（加組時用）
// 這位學生有 PRESETS 就照它設
const weakDefaults = (subject, preset) => {
    const rows = defaultSections(subject).map(r => ({ ...r, unit: r.sizes[0] || 3, count: 0, sizes: [] }));
    const first = rows.find(r => r.mode !== 'group' && r.type === 'single') || rows.find(r => r.mode !== 'group');
    if (first) first.count = 3;
    const set = preset?.rows || {};
    return rows.some(r => set[r.key]) ? rows.map(r => ({ ...r, ...(set[r.key] || {}) })) : rows;
};

// 小的加減按鈕
function Step({ value, onChange, min = 0, max = 10, unit, disabled }) {
    const b = 'w-5 h-5 rounded border border-[#B3B0A6] text-[#8299A8] leading-none disabled:opacity-30';
    return (
        <span className="inline-flex items-center gap-1">
            <button type="button" className={b} disabled={disabled || value <= min} onClick={() => onChange(value - 1)}>−</button>
            <span className={`w-4 text-center ${value ? 'text-[#5D5963]' : 'text-[#B3B0A6]'}`}>{value}</span>
            <button type="button" className={b} disabled={disabled || value >= max} onClick={() => onChange(value + 1)}>+</button>
            {unit && <span className="text-[#B3B0A6]">{unit}</span>}
        </span>
    );
}
const CHECK = {   // 題目的 AI 驗算結果（content.ai_check.status）
    ok: ['✓ 驗算通過', 'text-[#7E9A80]'],
    issue: ['⚠ 請確認答案', 'text-[#9A6B1F]'],
    unchecked: ['⚠ 沒驗算到', 'text-[#9A6B1F]'],
    na: ['不用驗算', 'text-[#B3B0A6]'],
};

export default function WeakPractice({ practice, studentId }) {
    const info = practice.data?.topic_info || [];
    const missing = new Set(practice.data?.missing_topics || []);
    const preset = PRESETS[studentId];
    // 預設勾題庫還沒有題目的觀念（這位學生有 PRESETS 就勾它列的）
    const [picked, setPicked] = useState(() => {
        const want = preset ? info.filter(x => preset.topics.includes(x.topic)) : [];
        return new Set((want.length ? want : info.filter(x => missing.has(x.topic))).map(x => x.topic));
    });
    // 題型設定：科目 → 這科的大題（每個觀念都照這個出）
    const [cfg, setCfg] = useState(() => Object.fromEntries(
        [...new Set(info.map(x => sectionSubject(x.subject)))].map(subj => [subj, weakDefaults(subj, preset)])));
    const [busy, setBusy] = useState(false);
    const [progress, setProgress] = useState(null);   // { topic, k, n, current, total, message }
    const [results, setResults] = useState([]);       // 每個觀念出題的結果
    const [bank, setBank] = useState({});             // 觀念 → 題庫裡這個觀念的題目（新的在前）
    const [bankError, setBankError] = useState('');
    const [open, setOpen] = useState(null);           // 展開看題目的觀念
    const [detail, setDetail] = useState(null);       // 點開看詳解的題目
    const abortRef = useRef(null);
    const topicsKey = info.map(x => x.topic).join('|');

    // 題庫裡這些觀念的題目（題目的主題就是觀念名稱）
    const loadBank = useCallback(async () => {
        const topics = topicsKey ? topicsKey.split('|') : [];
        if (!topics.length) return;
        try {
            const all = await ExamService.getAllExams();
            const by = {};
            for (const e of Array.isArray(all) ? all : []) {
                if (topics.includes(e.topic)) (by[e.topic] ||= []).push(e);
            }
            for (const t of Object.keys(by)) by[t].sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
            setBank(by); setBankError('');
        } catch (e) {
            setBankError(friendlyError(e, '題庫讀不到，請稍後再試。'));
        }
    }, [topicsKey]);
    useEffect(() => { loadBank(); }, [loadBank]);

    if (!info.length) return null;
    const toggle = (t) => setPicked(s => { const n = new Set(s); n.has(t) ? n.delete(t) : n.add(t); return n; });
    const chosen = info.filter(x => picked.has(x.topic));
    const subjOf = (x) => sectionSubject(x.subject);
    const perConcept = (x) => (cfg[subjOf(x)] || []).reduce((a, r) => a + rowCount(r), 0);
    const totalAll = chosen.reduce((a, x) => a + perConcept(x), 0);
    // 要顯示題型的科目：勾了的觀念的科目（都沒勾就列全部）
    const shownSubjects = [...new Set((chosen.length ? chosen : info).map(subjOf))];
    const setRow = (subj, key, patch) => setCfg(c => ({ ...c, [subj]: c[subj].map(r => (r.key === key ? { ...r, ...patch } : r)) }));
    const tooMany = chosen.some(x => perConcept(x) > MAX_PER_CONCEPT);

    const run = async () => {
        abortRef.current = new AbortController();
        const signal = abortRef.current.signal;
        setBusy(true); setResults([]);
        const out = [];
        for (const [k, x] of chosen.entries()) {
            const want = perConcept(x);
            setProgress({ topic: x.topic, k: k + 1, n: chosen.length, current: 0, total: want, message: '' });
            try {
                const r = await generateExam({
                    sections: toSections(cfg[subjOf(x)] || []),
                    // 對到課本單元：用那一課的課本內容出題（科目、年級跟著單元）；對不到就只給科目和觀念
                    ...(x.unit_ids?.length ? { unit_ids: x.unit_ids, use_examples: false } : { subject: x.subject }),
                    grade: x.grade || undefined, topic: x.topic, focus_concept: x.topic, ai_first: getAiFirst(),
                    student_id: studentId,
                }, {
                    signal,
                    onProgress: ({ progress: current, total, message }) =>
                        setProgress(p => ({ ...p, current, total: total || want, message: message || '' })),
                });
                out.push({ topic: x.topic, want, saved: r.saved || 0, skipped: r.skipped || [],
                           flagged: r.flagged || [], verification: r.verification || null });
            } catch (e) {
                if (e.cancelled || e.code === ERR.CANCELLED || e.name === 'AbortError') {
                    out.push({ topic: x.topic, error: '已取消（這個觀念這次出的題目不會存）' });
                    setResults([...out]);
                    break;
                }
                out.push({ topic: x.topic, error: friendlyError(e, '出題失敗，請稍後再試。') });
            }
            setResults([...out]);
            await loadBank();
            if (out[out.length - 1].saved) setOpen(x.topic);   // 出好就展開這個觀念的題目
        }
        abortRef.current = null;
        setBusy(false); setProgress(null);
        refreshServer('questions');   // 唯讀工具有 30 秒快取：題庫變了，重新問一次
        practice.reload();   // 新題目的主題就是這個觀念：「建議下次練習」會列出來
    };

    const remove = async (id) => {
        try { await ExamService.deleteExam(id); } catch (e) { setBankError(friendlyError(e, '刪除失敗，請稍後再試。')); }
        await loadBank();
        refreshServer('questions');
        practice.reload();
    };

    return (
        <div className="mt-3 rounded-lg border border-dashed border-[#C9A96E]/60 bg-[#FFFAF0] p-3 text-sm font-sans">
            <div className="flex items-center gap-1.5 text-xs font-bold text-[#9A6B2F] mb-2"><Sparkles className="w-3.5 h-3.5" />針對弱點出題</div>
            <div className="space-y-1.5">
                {info.map(x => {
                    const qs = bank[x.topic] || [];
                    const isOpen = open === x.topic;
                    return (
                        <div key={x.topic}>
                            <div className="flex items-start gap-2">
                                <input type="checkbox" className="mt-1 cursor-pointer" checked={picked.has(x.topic)} disabled={busy}
                                       onChange={() => toggle(x.topic)} aria-label={`針對「${x.topic}」出題`} />
                                <span className="min-w-0 flex-1 cursor-pointer" onClick={() => !busy && toggle(x.topic)}>
                                    <span className="text-[#5D5963]">{x.topic}</span>
                                    <span className="block text-[12.5px] text-[#8299A8]">
                                        {x.subject}・{x.unit_label ? `${x.grade}${x.unit_label}` : `${x.unit || '沒有對到課本單元'}（只依觀念出題）`}
                                    </span>
                                </span>
                                {qs.length > 0 ? (
                                    <button onClick={() => setOpen(isOpen ? null : x.topic)}
                                            className="flex items-center text-[12.5px] text-[#8299A8] hover:text-[#5D5963] flex-shrink-0 mt-0.5">
                                        題庫 {qs.length} 題・{isOpen ? '收起' : '查看'}
                                        {isOpen ? <ChevronDown className="w-3 h-3" /> : <ChevronRight className="w-3 h-3" />}
                                    </button>
                                ) : <span className="text-[12.5px] text-[#B3B0A6] flex-shrink-0 mt-0.5">題庫還沒有</span>}
                            </div>
                            {isOpen && qs.length > 0 && (
                                <ul className="mt-1.5 ml-5 space-y-1.5">
                                    {qs.map((e, i) => {
                                        const c = CHECK[e.content?.ai_check?.status] || null;
                                        return (
                                            <li key={e.id}>
                                                <button onClick={() => setDetail(e)}
                                                        className="w-full text-left rounded border border-[#E8E6E1] bg-white px-2.5 py-1.5 hover:border-[#8299A8]">
                                                    <span className="block text-[#5D5963] text-xs leading-relaxed line-clamp-3 whitespace-pre-line">{i + 1}. {e.stemText}</span>
                                                    {e.content?.figure?.image && (
                                                        // 程式依資料畫的氣候圖、等高線圖（點開看大圖）
                                                        <img src={e.content.figure.image} alt="題目附圖" className="mt-1 max-h-32 rounded border border-[#E8E6E1]" />
                                                    )}
                                                    <span className="block text-[12.5px] text-[#8299A8] mt-0.5">
                                                        答案 {e.answerText || '—'}
                                                        {c && <span className={`ml-2 ${c[1]}`}>{c[0]}</span>}
                                                        <span className="ml-2 text-[#B3B0A6]">點開看選項和詳解</span>
                                                    </span>
                                                </button>
                                            </li>
                                        );
                                    })}
                                </ul>
                            )}
                        </div>
                    );
                })}
            </div>
            {bankError && <div className="mt-2 text-xs text-[#BA8781]">{bankError}</div>}
            {/* 題型：和智能出題同一份，依科目列出（社會有題組、國文有字音字形…）；每個勾選的觀念都照這個出 */}
            {shownSubjects.map(subj => (
                <div key={subj} className="mt-2.5 rounded border border-[#E8E6E1] bg-white px-2.5 py-2">
                    <div className="text-[12.5px] text-[#8299A8] mb-1">
                        {subj} 題型（每個觀念各出）
                    </div>
                    <div className="space-y-1">
                        {(cfg[subj] || []).map(r => (
                            <div key={r.key} className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
                                <span className={`w-20 flex-shrink-0 ${rowCount(r) ? 'text-[#5D5963]' : 'text-[#B3B0A6]'}`} title={r.desc}>{r.label}</span>
                                {r.mode === 'group' ? (
                                    <>
                                        <Step value={r.sizes.length} max={4} unit="組" disabled={busy}
                                              onChange={g => setRow(subj, r.key, { sizes: Array(g).fill(r.unit) })} />
                                        <span className="text-[#B3B0A6]">×</span>
                                        <Step value={r.unit} min={2} max={6} unit="題" disabled={busy}
                                              onChange={u => setRow(subj, r.key, { unit: u, sizes: r.sizes.map(() => u) })} />
                                    </>
                                ) : (
                                    <Step value={r.count} max={10} unit="題" disabled={busy}
                                          onChange={n => setRow(subj, r.key, { count: n })} />
                                )}
                            </div>
                        ))}
                    </div>
                </div>
            ))}
            <div className="flex flex-wrap items-center gap-2 mt-2.5">
                <span className="text-xs text-[#8299A8]">
                    {chosen.length ? `${chosen.length} 個觀念，共 ${totalAll} 題` : '先勾要出題的觀念'}
                    {tooMany && <span className="block text-[#BA8781]">一個觀念最多 {MAX_PER_CONCEPT} 題</span>}
                </span>
                {busy
                    ? <Btn variant="ghost" className="!py-1 text-xs ml-auto" onClick={() => abortRef.current?.abort()}>取消</Btn>
                    : <Btn className="!py-1 text-xs ml-auto" disabled={!totalAll || tooMany || chosen.some(x => !perConcept(x))} onClick={run}>
                        <Sparkles className="w-3.5 h-3.5" />出題
                      </Btn>}
            </div>
            {busy && progress && (
                <div className="mt-2 text-xs text-[#8299A8]">
                    正在出「{progress.topic}」（第 {progress.k} / {progress.n} 個觀念）{progress.current ? `・${progress.current} / ${progress.total} 題` : ''}
                    {progress.message ? `：${progress.message}` : ''}
                </div>
            )}
            {results.length > 0 && (
                <ul className="mt-2 space-y-1.5 text-xs">
                    {results.map(r => (
                        <li key={r.topic} className={r.error || r.saved < r.want ? 'text-[#9A6B1F]' : 'text-[#7E9A80]'}>
                            {r.error ? `⚠ ${r.topic}：${r.error}` : (
                                <>
                                    {r.saved >= r.want ? '✓' : '⚠'} {r.topic}：存了 {r.saved} / {r.want} 題
                                    {r.verification?.message ? `（AI 驗算：${r.verification.message}）` : ''}
                                    {r.saved > 0 && (
                                        <button onClick={() => setOpen(r.topic)} className="ml-1 underline text-[#8299A8]">查看</button>
                                    )}
                                    {r.skipped.map((s, i) => (
                                        <span key={i} className="block text-[#9A6B1F] pl-3">沒存：{s.reason}{s.stem ? `（${String(s.stem).slice(0, 30)}…）` : ''}</span>
                                    ))}
                                    {r.flagged.length > 0 && <span className="block pl-3">有 {r.flagged.length} 題請老師確認答案（點開題目看）</span>}
                                </>
                            )}
                        </li>
                    ))}
                </ul>
            )}
            {detail && <ExamDetailModal exam={detail} onClose={() => setDetail(null)} onDelete={remove} />}
        </div>
    );
}
