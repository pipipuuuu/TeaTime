// ======================================================================
// 檔案：teatime-frontend/src/views/teacher/HomeworkReport.jsx
// 這是什麼：課後作業「查看成效」視窗：最上面是 AI 的簡短分析（學生問題點都附上學生的原話），
//          下面是每一題的作答狀況（錯的題目有沒有和星星助教弄懂），最後是和助教的對話。
// ======================================================================
import { useEffect, useState } from 'react';
import { X, Loader, RefreshCw, CheckCircle2 } from 'lucide-react';
import { answerText } from '../../homework/prompts.js';
import { analyzeSubmission, cachedReport } from '../../homework/report.js';
import { friendlyError } from '../../errors.js';

function Stat({ value, label }) {
    return (
        <div className="rounded-lg bg-[#F4F4F1] px-3 py-2 text-center">
            <div className="text-lg font-bold text-[#5D5963]">{value}</div>
            <div className="text-[12.5px] font-sans text-[#8299A8]">{label}</div>
        </div>
    );
}

export default function HomeworkReport({ assignment: a, submission: sub, studentName, onClose }) {
    const [report, setReport] = useState(() => cachedReport(a, sub));
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');

    const run = async () => {
        setBusy(true); setError('');
        try { setReport(await analyzeSubmission(a, sub)); }
        catch (e) { setError(friendlyError(e, 'AI 分析失敗')); }
        finally { setBusy(false); }
    };
    useEffect(() => { if (!report) run(); }, []); // eslint-disable-line react-hooks/exhaustive-deps

    const total = sub.results.length, resolved = sub.resolved || [];
    const wrongCount = sub.results.filter(r => !r.correct).length;
    const studentTurns = (sub.chat || []).filter(m => m.role === 'student').length;
    const guards = Array.isArray(sub.guardLog) ? sub.guardLog : [];
    const blockedInputs = guards.filter(g => g.action === 'input-blocked'), leaks = guards.filter(g => g.action !== 'input-blocked');

    return (
        <div className="fixed inset-0 z-40 bg-black/30 flex items-center justify-center p-4" onClick={onClose}>
            <div className="morandi-card w-full max-w-2xl p-5 max-h-[90vh] overflow-auto space-y-4" onClick={e => e.stopPropagation()}>
                <div className="flex items-start justify-between gap-3">
                    <div>
                        <div className="font-bold text-[#5D5963]">{a.subject}｜{a.title}</div>
                        <div className="text-xs font-sans text-[#8299A8]">{studentName} 的課後作業成效</div>
                    </div>
                    <button onClick={onClose} aria-label="關閉" className="text-[#B3B0A6] hover:text-[#5D5963]"><X className="w-4 h-4" /></button>
                </div>

                {/* 快速分析 */}
                <section className="rounded-xl border border-[#E8E6E1] bg-white p-4 space-y-3">
                    <div className="flex items-center gap-2">
                        <h3 className="font-bold text-[#5D5963] flex-1">快速分析</h3>
                        <button onClick={run} disabled={busy} className="flex items-center gap-1 text-xs font-sans text-[#8299A8] hover:underline disabled:opacity-50">
                            <RefreshCw className={`w-3.5 h-3.5 ${busy ? 'animate-spin' : ''}`} />重新分析
                        </button>
                    </div>
                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                        <Stat value={`${sub.score} / ${total}`} label="答對題數" />
                        <Stat value={`${Math.round(sub.score / Math.max(1, total) * 100)}%`} label="正確率" />
                        <Stat value={wrongCount ? `${resolved.length} / ${wrongCount}` : '—'} label="錯題已弄懂" />
                        <Stat value={sub.done ? '已完成' : '進行中'} label="課後複習" />
                    </div>
                    <div className="text-sm font-sans text-[#5D5963] space-y-2">
                        {busy && !report ? (
                            <div className="flex items-center gap-2 text-[#8299A8]"><Loader className="w-4 h-4 animate-spin" />AI 正在分析…</div>
                        ) : error ? (
                            <p className="text-[#BA8781]">{error}</p>
                        ) : report && (<>
                            <p>{report.summary}</p>
                            {report.problems.length > 0 && (<>
                                <div className="font-bold text-xs text-[#8299A8] pt-1">學生問題點</div>
                                <ul className="list-disc pl-5 space-y-1">
                                    {report.problems.map((p, i) => (
                                        <li key={i}>{p.issue}<div className="text-xs text-[#8299A8]">學生原話：「{p.evidence}」</div></li>
                                    ))}
                                </ul>
                            </>)}
                            {report.suggestions.length > 0 && (<>
                                <div className="font-bold text-xs text-[#8299A8] pt-1">下次上課可以加強</div>
                                <ul className="list-disc pl-5 space-y-1">{report.suggestions.map((t, i) => <li key={i}>{t}</li>)}</ul>
                            </>)}
                            <p className="flex items-start gap-1 text-[12.5px] text-[#9CB39E]">
                                <CheckCircle2 className="w-3.5 h-3.5 flex-shrink-0 mt-px" />
                                分數由系統直接計算；每個問題點都核對過學生實際的作答或發言{report.droppedCount > 0 ? `（另有 ${report.droppedCount} 筆找不到學生原話，已自動移除）` : ''}。
                            </p>
                        </>)}
                    </div>
                </section>

                {/* 【System 2】系統防護紀錄：星星助教端被程式擋下的事（學生想改規則的訊息、助教差點說出答案的回覆） */}
                {guards.length > 0 && (
                    <section className="rounded-xl border border-[#BA8781]/40 bg-[#BA8781]/5 p-4 space-y-2 text-sm font-sans">
                        <h3 className="font-bold text-[#5D5963]">系統防護紀錄</h3>
                        <p className="text-xs text-[#8299A8]">
                            {blockedInputs.length > 0 && `攔下 ${blockedInputs.length} 則學生想改助教規則或冒充老師的訊息（沒有送給 AI）`}
                            {blockedInputs.length > 0 && leaks.length > 0 && '；'}
                            {leaks.length > 0 && `擋下 ${leaks.length} 次助教想直接說出答案（請 AI 重寫或換成引導句）`}。
                        </p>
                        <ul className="space-y-1.5">
                            {guards.map((g, i) => (
                                <li key={i} className="text-xs text-[#5D5963]">
                                    <span className="font-bold">{g.action === 'input-blocked' ? '攔下學生訊息' : '擋下助教回覆'}</span>：{(g.leaks || []).join('、')}
                                    {g.student && <div className="text-[#8299A8]">學生：「{g.student}」</div>}
                                    {g.sent && <div className="text-[#8299A8]">實際送出：「{g.sent}」</div>}
                                </li>
                            ))}
                        </ul>
                    </section>
                )}

                {/* 詳細答題狀況 */}
                <section className="rounded-xl border border-[#E8E6E1] bg-white p-4">
                    <h3 className="font-bold text-[#5D5963] mb-2">詳細答題狀況</h3>
                    <div className="overflow-x-auto">
                        <table className="w-full text-sm font-sans text-left">
                            <thead>
                                <tr className="text-xs text-[#8299A8] border-b border-[#E8E6E1]">
                                    <th className="py-1.5 pr-2 font-medium">題目</th>
                                    <th className="py-1.5 pr-2 font-medium whitespace-nowrap">學生答案</th>
                                    <th className="py-1.5 pr-2 font-medium whitespace-nowrap">正確答案</th>
                                    <th className="py-1.5 font-medium whitespace-nowrap">結果</th>
                                </tr>
                            </thead>
                            <tbody>
                                {a.questions.map((q, i) => {
                                    const r = sub.results[i] || {};
                                    const fixed = !r.correct && resolved.includes(i);
                                    return (
                                        <tr key={i} className="border-b border-[#F4F4F1] align-top text-[#5D5963]">
                                            <td className="py-2 pr-2">{i + 1}. {q.q}{q.point && <div className="text-[12.5px] text-[#B3B0A6]">{q.point}</div>}</td>
                                            <td className="py-2 pr-2">{r.given || '（沒寫）'}</td>
                                            <td className="py-2 pr-2">{answerText(q)}</td>
                                            <td className={`py-2 whitespace-nowrap ${r.correct ? 'text-[#5E8A62]' : fixed ? 'text-[#9A6B2F]' : 'text-[#BA8781]'}`}>
                                                {r.correct ? '✓ 對' : fixed ? '✗ 錯 → 已弄懂' : '✗ 錯'}
                                            </td>
                                        </tr>
                                    );
                                })}
                            </tbody>
                        </table>
                    </div>
                </section>

                {/* 和星星助教的對話 */}
                <section className="rounded-xl border border-[#E8E6E1] bg-white p-4 space-y-2 text-sm font-sans">
                    <h3 className="font-bold text-[#5D5963]">和星星助教的對話</h3>
                    {!sub.chat?.length ? (
                        <p className="text-[#B3B0A6]">{sub.score === total ? '全部答對，不需要和助教複習。' : '還沒開始和助教複習。'}</p>
                    ) : (<>
                        {report?.chatSummary?.length > 0 && <ul className="list-disc pl-5 space-y-1 text-[#5D5963]">{report.chatSummary.map((t, i) => <li key={i}>{t}</li>)}</ul>}
                        <details>
                            <summary className="cursor-pointer text-xs text-[#8299A8]">全部對話（學生說了 {studentTurns} 次）</summary>
                            <div className="mt-2 space-y-1.5 max-h-72 overflow-y-auto">
                                {sub.chat.map((m, i) => (
                                    <div key={i} className={m.role === 'tutor' ? 'text-[#5D5963]' : 'text-[#8299A8]'}>
                                        <span className="text-[12.5px] font-bold mr-1">{m.role === 'tutor' ? '助教' : studentName}</span>{m.text}
                                    </div>
                                ))}
                            </div>
                        </details>
                    </>)}
                </section>
            </div>
        </div>
    );
}
