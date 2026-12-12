// ======================================================================
// 檔案：teatime-frontend/src/views/teacher/WeakPractice.jsx
// 這是什麼：學生分析「建議下次練習」底下的「針對弱點出題」。
//          老師勾選學生最常錯的觀念（例如氣候圖判讀、季風），每個觀念各出幾題單選題存進題庫。
//          全程走 MCP：recommend_practice 給每個觀念是哪一科、對到哪個課本單元（topic_info），
//          再呼叫 questions 的 generate_exam（focus_concept：每一題都只考這個觀念）。
//          出好的題目主題就是那個觀念，「建議下次練習」重新讀一次就會列出來。
// ======================================================================
import { useRef, useState } from 'react';
import { Sparkles } from 'lucide-react';
import { callTool, ERR } from '../../mcp/client.js';
import { getAiFirst } from '../../aiFirst.js';
import { friendlyError } from '../../errors.js';
import { Btn } from './ui.jsx';

const COUNTS = [2, 3, 5];

export default function WeakPractice({ practice }) {
    const info = practice.data?.topic_info || [];
    const missing = new Set(practice.data?.missing_topics || []);
    // 預設勾題庫還沒有題目的觀念
    const [picked, setPicked] = useState(() => new Set(info.filter(x => missing.has(x.topic)).map(x => x.topic)));
    const [per, setPer] = useState(3);
    const [busy, setBusy] = useState(false);
    const [progress, setProgress] = useState(null);   // { topic, k, n, current, total, message }
    const [results, setResults] = useState([]);       // 每個觀念出題的結果
    const abortRef = useRef(null);

    if (!info.length) return null;
    const toggle = (t) => setPicked(s => { const n = new Set(s); n.has(t) ? n.delete(t) : n.add(t); return n; });
    const chosen = info.filter(x => picked.has(x.topic));

    const run = async () => {
        abortRef.current = new AbortController();
        const signal = abortRef.current.signal;
        setBusy(true); setResults([]);
        const out = [];
        for (const [k, x] of chosen.entries()) {
            setProgress({ topic: x.topic, k: k + 1, n: chosen.length, current: 0, total: per, message: '' });
            try {
                const r = await callTool('questions', 'generate_exam', {
                    sections: [{ kind: 'single', title: '單選題', type: 'single', count: per, points: 2 }],
                    // 對到課本單元：用那一課的課本內容出題（科目、年級跟著單元）；對不到就只給科目和觀念
                    ...(x.unit_ids?.length ? { unit_ids: x.unit_ids, use_examples: false } : { subject: x.subject }),
                    grade: x.grade || undefined, topic: x.topic, focus_concept: x.topic, ai_first: getAiFirst(),
                }, {
                    signal,
                    onProgress: ({ progress: current, total, message }) =>
                        setProgress(p => ({ ...p, current, total: total || per, message: message || '' })),
                });
                out.push({ topic: x.topic, want: per, saved: r.saved || 0, skipped: r.skipped || [],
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
        }
        abortRef.current = null;
        setBusy(false); setProgress(null);
        practice.reload();   // 新題目的主題就是這個觀念：「建議下次練習」會列出來
    };

    return (
        <div className="mt-3 rounded-lg border border-dashed border-[#C9A96E]/60 bg-[#FFFAF0] p-3 text-sm font-sans">
            <div className="flex items-center gap-1.5 text-xs font-bold text-[#9A6B2F] mb-2"><Sparkles className="w-3.5 h-3.5" />針對弱點出題</div>
            <div className="space-y-1">
                {info.map(x => (
                    <label key={x.topic} className="flex items-start gap-2 cursor-pointer">
                        <input type="checkbox" className="mt-1" checked={picked.has(x.topic)} disabled={busy} onChange={() => toggle(x.topic)} />
                        <span className="min-w-0">
                            <span className="text-[#5D5963]">{x.topic}</span>
                            <span className="block text-[11px] text-[#8299A8]">
                                {x.subject}・{x.unit_label ? `${x.grade}${x.unit_label}` : `${x.unit || '沒有對到課本單元'}（只依觀念出題）`}
                                {missing.has(x.topic) ? '・題庫還沒有' : ''}
                            </span>
                        </span>
                    </label>
                ))}
            </div>
            <div className="flex flex-wrap items-center gap-2 mt-2.5">
                <span className="text-xs text-[#8299A8]">每個觀念</span>
                <select value={per} disabled={busy} onChange={e => setPer(Number(e.target.value))}
                        className="text-xs border border-[#E8E6E1] rounded px-1.5 py-1 bg-white">
                    {COUNTS.map(n => <option key={n} value={n}>{n} 題</option>)}
                </select>
                {busy
                    ? <Btn variant="ghost" className="!py-1 text-xs ml-auto" onClick={() => abortRef.current?.abort()}>取消</Btn>
                    : <Btn className="!py-1 text-xs ml-auto" disabled={!chosen.length} onClick={run}>
                        <Sparkles className="w-3.5 h-3.5" />出 {chosen.length * per} 題單選題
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
                                    {r.skipped.map((s, i) => (
                                        <span key={i} className="block text-[#9A6B1F] pl-3">沒存：{s.reason}{s.stem ? `（${String(s.stem).slice(0, 30)}…）` : ''}</span>
                                    ))}
                                    {r.flagged.length > 0 && <span className="block pl-3">有 {r.flagged.length} 題請老師確認答案（到題庫點開看）</span>}
                                </>
                            )}
                        </li>
                    ))}
                    <li className="text-[11px] text-[#B3B0A6]">題目存在題庫，點開可以看每題的驗算結果，也可以排進考卷。</li>
                </ul>
            )}
        </div>
    );
}
