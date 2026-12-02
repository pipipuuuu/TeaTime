import React, { useMemo, useState } from 'react';
import { Video, TrendingUp, TrendingDown, Minus, MessageCircle, Search, Info, ArrowLeft, ChevronRight } from 'lucide-react';
import { useTool } from '../../mcp/useTool.js';
import { PageHeader, ToolBadge, Loading, ErrorBox, Btn, ScoreBar, fmtDate, fmtTime } from './ui.jsx';

const TREND = {
    up: { icon: TrendingUp, text: '進步中', color: '#9CB39E' },
    down: { icon: TrendingDown, text: '退步', color: '#BA8781' },
    flat: { icon: Minus, text: '持平', color: '#8299A8' },
    unknown: { icon: Minus, text: '資料不足', color: '#B3B0A6' },
};

const AVATAR_COLORS = ['#8299A8', '#BA8781', '#9CB39E', '#A89BB0', '#C9A96E'];

// 上方搜尋，下方每位學生一張卡片；點卡片才進入學生資料
export default function StudentsView({ onStartClass, onDraftReport }) {
    const list = useTool('records', 'list_students', {});
    const [selected, setSelected] = useState(null);
    const [q, setQ] = useState('');

    const keyword = q.trim();
    const students = useMemo(() => (list.data?.students || []).filter(s =>
        !keyword || [s.name, s.grade, s.school, ...s.subjects].some(v => v?.includes(keyword))), [list.data, keyword]);

    if (selected) {
        return (
            <div className="max-w-6xl mx-auto">
                <button onClick={() => setSelected(null)} className="flex items-center gap-1 text-sm font-sans text-[#8299A8] hover:text-[#5D5963] mb-4">
                    <ArrowLeft className="w-4 h-4" />回到學生列表
                </button>
                <StudentDetail key={selected} studentId={selected} onStartClass={onStartClass} onDraftReport={onDraftReport} />
            </div>
        );
    }

    return (
        <div className="max-w-6xl mx-auto">
            <PageHeader title="管理學生" desc="學生資料、學習成效，從這裡直接開始上課" />
            <div className="relative mb-4">
                <Search className="w-4 h-4 absolute left-3 top-3 text-[#B3B0A6]" />
                <input value={q} onChange={e => setQ(e.target.value)} placeholder="搜尋姓名、年級、學校或科目"
                       className="w-full bg-white border border-[#E8E6E1] rounded-xl pl-9 pr-3 py-2.5 text-sm font-sans focus:outline-none focus:border-[#8299A8]" />
            </div>
            <ErrorBox error={list.error} />
            {list.loading && !list.data ? <Loading /> : (
                <>
                    {students.length === 0 && <div className="text-sm font-sans text-[#B3B0A6] py-8 text-center">找不到符合「{keyword}」的學生</div>}
                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                        {students.map((s, i) => (
                            <button key={s.id} onClick={() => setSelected(s.id)}
                                    className="morandi-card p-4 text-left flex items-center gap-3 hover:shadow-md hover:-translate-y-0.5 transition-all">
                                <span className="w-11 h-11 rounded-full flex items-center justify-center text-white font-bold flex-shrink-0"
                                      style={{ backgroundColor: AVATAR_COLORS[i % AVATAR_COLORS.length] }}>{s.name.slice(-1)}</span>
                                <span className="flex-1 min-w-0">
                                    <span className="block font-bold text-[#5D5963]">{s.name}</span>
                                    <span className="block text-xs font-sans text-[#8299A8] truncate">{s.grade}{s.school ? `・${s.school}` : ''}</span>
                                    <span className="flex flex-wrap gap-1 mt-1.5">
                                        {s.subjects.map(sub => <span key={sub} className="text-[11px] font-sans bg-[#F4F4F1] text-[#5D5963] rounded-full px-2 py-0.5">{sub}</span>)}
                                    </span>
                                </span>
                                <ChevronRight className="w-4 h-4 text-[#B3B0A6] flex-shrink-0" />
                            </button>
                        ))}
                    </div>
                </>
            )}
            <div className="mt-3"><ToolBadge server="records" tool="list_students" /></div>
        </div>
    );
}

function StudentDetail({ studentId, onStartClass, onDraftReport }) {
    const profile = useTool('records', 'get_student_profile', { student_id: studentId });
    const perf = useTool('records', 'get_student_performance', { student_id: studentId });
    const practice = useTool('questions', 'recommend_practice', { student_id: studentId, count: 3 });
    const range = useMemo(() => ({ date_from: new Date().toISOString(), date_to: new Date(Date.now() + 14 * 86400_000).toISOString(), student_id: studentId }), [studentId]);
    const upcoming = useTool('calendar', 'list_classes', range);

    const s = profile.data?.student;
    const p = perf.data;
    const trend = TREND[p?.trend || 'unknown'];
    const nextClass = upcoming.data?.classes?.[0];

    if (profile.loading && !s) return <div className="morandi-card p-6"><Loading /></div>;
    if (profile.error) return <div className="morandi-card p-6"><ErrorBox error={profile.error} /></div>;

    return (
        <div className="space-y-4">
            <div className="morandi-card p-5">
                <div className="flex flex-wrap items-start justify-between gap-3">
                    <div>
                        <div className="text-xl font-bold text-[#5D5963]">{s.name}</div>
                        <div className="text-sm font-sans text-[#8299A8] mt-0.5">{s.grade}・{s.school}・{s.subjects.join('、')}</div>
                        <div className="text-xs font-sans text-[#B3B0A6] mt-1">
                            家長：{s.parent.name}（{s.parent.lineLinked ? '已綁定 LINE' : '尚未綁定 LINE'}）
                        </div>
                        {s.note && <div className="text-sm font-sans text-[#5D5963] mt-2 bg-[#F4F4F1] rounded px-2 py-1 inline-block">備註：{s.note}</div>}
                    </div>
                    <div className="flex flex-wrap gap-2">
                        <Btn variant="ghost" onClick={() => onDraftReport(studentId)}><MessageCircle className="w-4 h-4" />家長報告</Btn>
                        <Btn variant="green" onClick={() => onStartClass({ studentId, classId: nextClass?.id, materialId: nextClass?.materialId })}>
                            <Video className="w-4 h-4" />開始上課
                        </Btn>
                    </div>
                </div>
                <div className="mt-3 flex items-center gap-1 text-[11px] font-sans text-[#B3B0A6]">
                    <Info className="w-3 h-3" />這份資料標記為 {profile.data?._meta?.privacy_level}，只給老師看（第 6 週 _meta 範例 3）
                </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                <div className="morandi-card p-4">
                    <div className="text-xs font-sans text-[#8299A8] mb-1">平均分數</div>
                    <div className="text-3xl font-bold text-[#5D5963]">{p?.average ?? '—'}</div>
                    <div className="flex items-center gap-1 text-sm font-sans mt-1" style={{ color: trend.color }}>
                        <trend.icon className="w-4 h-4" />{trend.text}
                    </div>
                    {p?._meta && <div className="text-[11px] font-sans text-[#B3B0A6] mt-2">可信度 {Math.round(p._meta.confidence * 100)}%（{p._meta.sample_size ?? 0} 筆紀錄）</div>}
                </div>
                <div className="morandi-card p-4">
                    <div className="text-xs font-sans text-[#8299A8] mb-2">最常錯的觀念</div>
                    {(p?.weakTopics || []).length === 0 ? <div className="text-sm text-[#B3B0A6] font-sans">沒有錯題紀錄</div> : (
                        <div className="flex flex-wrap gap-1.5">
                            {p.weakTopics.slice(0, 5).map(w => (
                                <span key={w.topic} className="text-xs font-sans bg-[#BA8781]/10 text-[#BA8781] border border-[#BA8781]/30 rounded-full px-2 py-0.5">{w.topic} ×{w.count}</span>
                            ))}
                        </div>
                    )}
                </div>
                <div className="morandi-card p-4">
                    <div className="text-xs font-sans text-[#8299A8] mb-2">下一堂課</div>
                    {nextClass ? (
                        <div className="text-sm font-sans text-[#5D5963]">
                            <div className="font-medium">{fmtDate(nextClass.start)} {fmtTime(nextClass.start)}</div>
                            <div className="text-[#8299A8]">{nextClass.subject}・{nextClass.title}</div>
                        </div>
                    ) : <div className="text-sm text-[#B3B0A6] font-sans">兩週內沒有排課</div>}
                </div>
            </div>

            <div className="morandi-card p-5">
                <div className="flex items-center justify-between mb-3">
                    <div className="font-bold text-[#5D5963]">作業成績紀錄</div>
                    <ToolBadge server="records" tool="get_student_performance" />
                </div>
                <ErrorBox error={perf.error} />
                {perf.loading && !p ? <Loading /> : (
                    <div className="space-y-2.5">
                        {(p?.history || []).slice().reverse().map((h, i) => (
                            <div key={i} className="grid grid-cols-[90px_1fr_40px] sm:grid-cols-[100px_160px_1fr_40px] items-center gap-3 text-sm font-sans">
                                <span className="text-[#B3B0A6]">{fmtDate(h.date)}</span>
                                <span className="text-[#5D5963] hidden sm:block truncate">{h.subject}・{h.unit}</span>
                                <ScoreBar score={h.score} />
                                <span className="text-right font-medium text-[#5D5963]">{h.score}</span>
                            </div>
                        ))}
                    </div>
                )}
                <p className="text-xs font-sans text-[#B3B0A6] mt-3">分數由星星助教 APP 用程式對答案算出，再透過 records/record_attempt 寫回（程式負責算，AI 負責說明）。</p>
            </div>

            <div className="morandi-card p-5">
                <div className="flex items-center justify-between mb-3">
                    <div className="font-bold text-[#5D5963]">建議下次練習</div>
                    <ToolBadge server="questions" tool="recommend_practice" />
                </div>
                {practice.loading && !practice.data ? <Loading /> : (
                    <ul className="space-y-1.5 text-sm font-sans text-[#5D5963]">
                        {(practice.data?.questions || []).map(q => <li key={q.id} className="bg-[#F4F4F1] rounded px-3 py-2">{q.stem}</li>)}
                        {practice.data?.questions?.length === 0 && <li className="text-[#B3B0A6]">目前沒有需要加強的觀念</li>}
                    </ul>
                )}
            </div>
        </div>
    );
}
