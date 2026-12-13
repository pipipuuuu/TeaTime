// ======================================================================
// 檔案：teatime-frontend/src/classroom/PracticePanel.jsx
// 這是什麼：上課頁的「隨堂練習」面板（老師端）。
//   ・把備課好的答案卡發給學生（只傳題號和題型，正確答案留在老師這邊，學生沒辦法偷看）
//   ・學生在星星助教作答，答案即時傳回來；程式對答案
//   ・老師看的是考卷本身：學生的答案和對錯標在考卷每一題旁邊（onMarks 交給頁面去畫，只有老師看得到）
//   ・右邊是精簡的答案卡格子：點一格，考卷（或詳解版）跳到那一題，下面可以按對錯、帶學生看
//   ・看得到學生現在翻到考卷第幾頁，可以「跟過去」
//   ・公布答案、存到學習紀錄（calendar/save_class_practice_result）
// 兩邊沒連上時不能發題，畫面會說為什麼；學生斷線重連，題目和寫好的答案會自動補傳。
// ======================================================================
import { useEffect, useMemo, useRef, useState } from 'react';
import { Send, Eye, Save, RotateCcw, Check, X, KeyRound, Star, Loader2, ClipboardList, Wifi, WifiOff, Users, MapPin } from 'lucide-react';
import { callTool } from '../mcp/client.js';
import { checkAnswer, itemKey } from './answerKey.js';

const store = (classId) => `teatime-practice-${classId}`;
// 星星助教的上課功能版本（ai-tutor/home.js 的 ROOM_VER）：2 起學生才能自己翻考卷看題目
const STUDENT_VER = 2;
const CELL = {
    wrong: 'bg-[#BA8781]/45 text-white',
    pending: 'bg-[#E0B85C]/35 text-white',
    right: 'bg-[#9CB39E]/35 text-white',
    empty: 'bg-white/5 text-white/45',
};

export default function PracticePanel({ classId, prep, linkOpen, studentName, send, apiRef, onJump, onShowStudent, canShowStudent, hasKey, onOpenPrep, onToggleKey, keyOpen, quizDoc, onMarks, onFollow }) {
    const sections = useMemo(() => prep?.sections || [], [prep]);
    const options = prep?.options || { star: true, instantCheck: false };
    const saved0 = useMemo(() => { try { return JSON.parse(sessionStorage.getItem(store(classId)) || 'null'); } catch { return null; } }, [classId]);
    // 上課中重新整理頁面也不會不見（存在這個分頁）
    const [quiz, setQuiz] = useState(saved0?.quiz || null);           // { id, sel: [大題索引], state: open|revealed|closed }
    const [answers, setAnswers] = useState(saved0?.answers || {});
    const [marks, setMarks] = useState(saved0?.marks || {});          // 老師按的對／錯（優先於程式對答案）
    const [sel, setSel] = useState(() => saved0?.quiz?.sel || sections.map((_, i) => i));
    const [acked, setAcked] = useState(false);                        // 學生那邊收到題目了
    const [stuVer, setStuVer] = useState(null);                       // 學生星星助教的版本（收到題目時回報；舊版不會回報）
    const [doneAt, setDoneAt] = useState(saved0?.doneAt || null);     // 學生按了「寫完了」
    const [saveState, setSaveState] = useState(saved0?.saveState || null); // { at, score } | { error }
    const [dirty, setDirty] = useState(saved0?.dirty || false);
    const [saving, setSaving] = useState(false);
    const [picked, setPicked] = useState(null);       // 答案卡上點選的那一格（題目的 k）
    const [only, setOnly] = useState(null);           // 只看哪一種：wrong | pending | empty | right
    const [onExam, setOnExam] = useState(true);       // 答案標在考卷上
    const [stuPage, setStuPage] = useState(undefined); // 學生在看考卷第幾頁；null：在看老師畫面；undefined：還不知道

    useEffect(() => { if (!quiz) setSel(sections.map((_, i) => i)); }, [sections]); // eslint-disable-line react-hooks/exhaustive-deps
    useEffect(() => {
        sessionStorage.setItem(store(classId), JSON.stringify({ quiz, answers, marks, doneAt, saveState, dirty }));
    }, [classId, quiz, answers, marks, doneAt, saveState, dirty]);

    // 發出去的題目
    const list = useMemo(() => {
        if (!quiz) return [];
        const out = [];
        quiz.sel.forEach(si => (sections[si]?.items || []).forEach(it => out.push({ k: itemKey(si, it.n), si, sec: sections[si].name, it })));
        return out;
    }, [quiz, sections]);
    const gradeOf = (row) => {
        const v = answers[row.k];
        if (row.k in marks) return marks[row.k];
        return checkAnswer(row.it, v);
    };
    const rows = list.map((r, idx) => {
        const v = answers[r.k], g = gradeOf(r);
        const status = g === true ? 'right' : g === false ? 'wrong' : (v != null && String(v).trim() !== '') ? 'pending' : 'empty';
        return { ...r, idx, v, g, status };
    });
    const count = (s) => rows.filter(r => r.status === s).length;
    const cur = rows.find(r => r.k === picked) || null;

    // 考卷上的標記：每一題的位置、學生的答案、對錯（交給上課頁畫在考卷上）
    const markList = !quiz || quiz.state === 'closed' || !onExam ? null
        : rows.filter(r => r.it.pos).map(r => ({
            page: r.it.pos.page, x: r.it.pos.x, y: r.it.pos.y, tone: r.status, sel: r.k === picked,
            text: r.status === 'empty' ? '' : String(r.v).length > 8 ? String(r.v).slice(0, 7) + '…' : String(r.v),
        }));
    const markSig = JSON.stringify(markList);
    useEffect(() => { onMarks?.(markList); }, [markSig]); // eslint-disable-line react-hooks/exhaustive-deps
    useEffect(() => () => onMarks?.(null), []); // eslint-disable-line react-hooks/exhaustive-deps

    // ---- 傳給學生 ----
    const live = useRef({});
    const quizMsg = () => {
        if (!quiz) return null;
        if (quiz.state === 'closed') return { t: 'quiz', id: quiz.id, state: 'closed' };
        const showMarks = options.instantCheck || quiz.state === 'revealed';
        const m = {}, key = {};
        list.forEach(r => {
            const g = gradeOf(r);
            if (showMarks && g !== null) m[r.k] = g;
            if (quiz.state === 'revealed' && r.it.type !== 'manual' && r.it.answer) key[r.k] = r.it.answer.split(/[／/|｜]/)[0];
        });
        return {
            t: 'quiz', id: quiz.id, state: quiz.state, title: prep?.title || '隨堂練習', star: options.star !== false, instantCheck: !!options.instantCheck,
            // 學生自己翻考卷看題目：考卷幾頁；題目位置是在考卷上找的話，帶上第幾頁、哪裡（點題號會跳過去）
            doc: quizDoc ? { pages: quizDoc.pages } : null,
            items: list.map(r => {
                const pos = quizDoc?.pos && r.it.pos;
                return { k: r.k, sec: r.sec, n: r.it.n, type: r.it.type, ...(pos ? { p: pos.page, x: pos.x, y: pos.y } : {}) };
            }),
            answers, marks: m, key,
        };
    };
    live.current = { quizMsg, quiz, list };
    const resend = () => { const m = live.current.quizMsg(); if (m) send(m); };
    // 狀態變了（對錯、公布、收回）就把整份傳一次：學生那邊永遠跟老師一樣
    useEffect(() => { if (quiz && linkOpen) resend(); }, [quiz, marks, linkOpen, quizDoc?.pages, quizDoc?.pos]); // eslint-disable-line react-hooks/exhaustive-deps
    useEffect(() => { if (!linkOpen) setAcked(false); }, [linkOpen]);

    const onMessage = (m) => {
        const q = live.current.quiz;
        if (!q || m.id !== q.id) return false;
        if (m.t === 'quizAck') { setAcked(true); setStuVer(Number(m.v) || 0); return true; }
        if (m.t === 'quizDone') { setDoneAt(Date.now()); return true; }
        if (m.t === 'qat') { setStuPage(Number.isInteger(m.page) ? m.page : null); return true; }
        if (m.t === 'ans' && q.state === 'open' && live.current.list.some(r => r.k === m.k)) {
            setAnswers(a => ({ ...a, [m.k]: String(m.v ?? '').slice(0, 200) }));
            setMarks(mk => { if (!(m.k in mk)) return mk; const n = { ...mk }; delete n[m.k]; return n; }); // 改了答案，老師之前按的對錯作廢
            setDirty(true);
            return true;
        }
        return false;
    };
    // 答案進來後：要馬上告訴學生對錯的話，傳一次
    useEffect(() => { if (quiz && linkOpen && options.instantCheck) resend(); }, [answers]); // eslint-disable-line react-hooks/exhaustive-deps

    const save = async () => {
        if (!list.length) return;
        setSaving(true);
        try {
            const items = list.map(r => {
                const g = gradeOf(r), v = answers[r.k];
                const empty = v == null || String(v).trim() === '';
                // 沒寫的題目算錯（老師批改的題目還沒按對錯就先不算）
                return { key: `${r.sec} ${r.it.n}`, answer: v || '', correct: g !== null ? g : (empty && r.it.type !== 'manual' ? false : null) };
            });
            const res = await callTool('calendar', 'save_class_practice_result', { class_id: classId, items });
            setSaveState({ at: Date.now(), score: res.results.score, graded: res.results.graded });
            setDirty(false);
        } catch (e) { setSaveState({ error: e.message }); }
        finally { setSaving(false); }
    };
    if (apiRef) apiRef.current = { onMessage, resend, save: () => (live.current.quiz && dirty ? save() : Promise.resolve()) };

    const start = () => {
        if (!linkOpen) return;
        if (quiz && Object.keys(answers).length && !window.confirm('重新發題會清掉這次學生寫的答案（存過的學習紀錄不會不見），確定嗎？')) return;
        setAnswers({}); setMarks({}); setDoneAt(null); setAcked(false); setSaveState(null); setDirty(false); setPicked(null); setOnly(null); setStuPage(undefined);
        setQuiz({ id: Date.now().toString(36), sel: [...sel].sort((a, b) => a - b), state: 'open' });
    };
    const setState = (state) => setQuiz(q => ({ ...q, state }));
    const mark = (k, v) => { setMarks(m => { const n = { ...m }; if (v === null) delete n[k]; else n[k] = v; return n; }); setDirty(true); };
    const pick = (r) => { setPicked(r.k); if (r.it.pos) onJump(r.it.pos); };
    // 答案卡格子照大題分組（照考卷順序）
    const groups = [];
    rows.forEach(r => { if (!groups.length || groups[groups.length - 1].si !== r.si) groups.push({ si: r.si, sec: r.sec, rows: [] }); groups[groups.length - 1].rows.push(r); });

    // ---- 畫面 ----
    if (!classId) return <Box><Empty>從課表進來的課才能做隨堂練習（要先備課）。</Empty></Box>;
    if (!prep || !sections.length) return (
        <Box>
            <Empty>
                {prep
                    ? <>這堂課備課了，但答案卡是空的，所以沒有題目可以發。<br />打開備課，勾要練習的大題（或按「自動找題目和答案」），再按「儲存備課」。</>
                    : <>這堂課還沒備課。<br />放考卷和你的詳解版，程式會自動找出題號和答案（不用 AI）。</>}
                <button onClick={onOpenPrep} className="mt-3 inline-flex items-center gap-1 bg-[#8299A8] hover:bg-[#6f8796] rounded-md px-3 py-1.5 text-xs font-medium text-white"><ClipboardList className="w-3.5 h-3.5" />{prep ? "打開備課" : "現在備課"}</button>
            </Empty>
        </Box>
    );

    const linkBadge = linkOpen
        ? <span className="inline-flex items-center gap-1 text-[#A8C5AA]"><Wifi className="w-3 h-3" />{studentName}已連上</span>
        : <span className="inline-flex items-center gap-1 text-[#F0B8B2]"><WifiOff className="w-3 h-3" />{studentName}還沒連上</span>;

    return (
        <Box>
            <div className="px-3 pt-3 pb-2 border-b border-white/10 space-y-1.5">
                <div className="flex items-center gap-2">
                    <span className="font-medium text-sm truncate flex-1">{prep.title || '隨堂練習'}</span>
                    {hasKey && (
                        <button onClick={onToggleKey} className={`inline-flex items-center gap-1 text-[12.5px] rounded px-1.5 py-0.5 ${keyOpen ? 'bg-[#E0B85C] text-[#2F2D33]' : 'bg-white/10 hover:bg-white/20'}`} title="你的詳解版，學生看不到">
                            <KeyRound className="w-3 h-3" />詳解
                        </button>
                    )}
                    <button onClick={onOpenPrep} className="text-[12.5px] text-white/60 hover:text-white underline">改備課</button>
                </div>
                <div className="flex items-center gap-2 text-[12.5px] text-white/60">
                    {linkBadge}
                    {options.star !== false && <span className="inline-flex items-center gap-0.5"><Star className="w-3 h-3 text-[#E0B85C]" />星星陪寫</span>}
                    {options.instantCheck && <span>・馬上對答案</span>}
                </div>
            </div>

            {!quiz || quiz.state === 'closed' ? (
                <div className="flex-1 overflow-y-auto p-3 space-y-2 text-sm">
                    {quiz?.state === 'closed' && <div className="text-xs text-white/60">上一次的練習已經收回。{saveState?.at ? `已存到學習紀錄（${saveState.score} 分）。` : ''}</div>}
                    <div className="text-xs text-white/60">要發哪幾大題？</div>
                    {sections.map((s, i) => (
                        <label key={i} className="flex items-center gap-2 rounded-lg bg-white/5 px-2 py-1.5 cursor-pointer">
                            <input type="checkbox" checked={sel.includes(i)} onChange={e => setSel(e.target.checked ? [...sel, i] : sel.filter(x => x !== i))} />
                            <span className="flex-1 truncate">{s.name}</span>
                            <span className="text-[12.5px] text-white/50">{s.items.length} 題</span>
                        </label>
                    ))}
                    <button onClick={start} disabled={!linkOpen || !sel.length}
                            className="w-full mt-2 inline-flex items-center justify-center gap-1.5 bg-[#9CB39E] hover:bg-[#8aa58c] disabled:bg-white/10 disabled:text-white/40 rounded-lg py-2 font-medium">
                        <Send className="w-4 h-4" />發給學生
                    </button>
                    {!linkOpen && <div className="text-[12.5px] text-[#F0B8B2]">{studentName}還沒從星星助教加入上課，連上後才能發題（不然學生收不到）。</div>}
                </div>
            ) : (
                <>
                    <div className="px-3 py-2 border-b border-white/10 space-y-1.5">
                        <div className="text-[12.5px] text-white/70 flex flex-wrap gap-x-2">
                            <span>{linkOpen ? (acked ? '✓ 學生收到了' : <><Loader2 className="inline w-3 h-3 animate-spin" /> 傳送中…</>) : <span className="text-[#F0B8B2]">學生斷線了，連回來會接著寫（答案不會不見）</span>}</span>
                            {doneAt && <span className="text-[#A8C5AA]">・學生說寫完了</span>}
                        </div>
                        {linkOpen && acked && stuVer !== null && stuVer < STUDENT_VER && (
                            <div className="rounded-md bg-[#E0B85C]/20 border border-[#E0B85C]/50 px-2 py-1.5 text-[12.5px] text-[#F3DFA8] leading-relaxed">
                                {studentName}的星星助教是舊版，{quizDoc ? '看不到考卷題目' : '有些功能不能用'}。
                                請{studentName}按「離開」，把星星助教整個關掉再打開（電腦就重新整理），然後重新加入上課；題目和寫好的答案會自動補上。
                            </div>
                        )}
                        <div className="grid grid-cols-4 gap-1 text-center">
                            <Stat n={count('wrong')} label="錯" cls="text-[#F0B8B2]" on={only === 'wrong'} onClick={() => setOnly(o => o === 'wrong' ? null : 'wrong')} />
                            <Stat n={count('pending')} label="待批改" cls="text-[#E0B85C]" on={only === 'pending'} onClick={() => setOnly(o => o === 'pending' ? null : 'pending')} />
                            <Stat n={count('empty')} label="沒寫" cls="text-white/50" on={only === 'empty'} onClick={() => setOnly(o => o === 'empty' ? null : 'empty')} />
                            <Stat n={count('right')} label="對" cls="text-[#A8C5AA]" on={only === 'right'} onClick={() => setOnly(o => o === 'right' ? null : 'right')} />
                        </div>
                        {quizDoc && (
                            <div className="flex items-center gap-1.5 text-[12.5px] text-white/70">
                                <MapPin className="w-3 h-3 flex-shrink-0" />
                                <span className="flex-1 truncate">{stuPage === undefined ? `${studentName}還沒翻考卷` : stuPage === null ? `${studentName}在看你的畫面` : `${studentName}在看考卷第 ${stuPage + 1} 頁`}</span>
                                {Number.isInteger(stuPage) && onFollow && <button onClick={() => onFollow(stuPage)} className="rounded bg-white/10 hover:bg-white/20 px-1.5 py-0.5">跟過去</button>}
                            </div>
                        )}
                    </div>
                    <div className="flex-1 overflow-y-auto p-2 space-y-2">
                        <div className="flex items-center gap-2 text-[12.5px] text-white/50">
                            <span className="flex-1">{only ? '只列' + { wrong: '錯的', pending: '待批改', empty: '沒寫', right: '對的' }[only] : '點一格：考卷跳到那一題'}</span>
                            {rows.some(r => r.it.pos) && (
                                <label className="inline-flex items-center gap-1 cursor-pointer" title="學生的答案和對錯標在考卷每一題旁邊（只有你看得到）">
                                    <input type="checkbox" checked={onExam} onChange={e => setOnExam(e.target.checked)} />標在考卷上
                                </label>
                            )}
                        </div>
                        {groups.map(gp => {
                            const shown = gp.rows.filter(r => !only || r.status === only);
                            if (!shown.length) return null;
                            const bad = gp.rows.filter(r => r.status === 'wrong').length, blank = gp.rows.filter(r => r.status === 'empty').length;
                            return (
                                <div key={gp.si}>
                                    <div className="flex items-baseline gap-1.5 text-[12.5px] mb-1">
                                        <span className="font-medium text-white/85 truncate flex-1" title={gp.sec}>{gp.sec}</span>
                                        <span className="text-white/45 flex-shrink-0">{bad ? <span className="text-[#F0B8B2]">錯 {bad}</span> : null}{bad && blank ? '・' : ''}{blank ? `沒寫 ${blank}` : ''}</span>
                                    </div>
                                    <div className="grid grid-cols-5 gap-1">
                                        {shown.map(r => (
                                            <button key={r.k} onClick={() => pick(r)} title={`${r.it.n}：${r.status === 'empty' ? '沒寫' : r.v}`}
                                                    className={`rounded-md px-0.5 py-0.5 text-center leading-tight ${CELL[r.status]} ${r.k === picked ? 'ring-2 ring-[#E0B85C]' : 'hover:ring-1 hover:ring-white/40'}`}>
                                                <div className="text-[11px] opacity-70 tabular-nums">{r.it.n}</div>
                                                <div className="text-[12.5px] font-semibold truncate">{r.status === 'empty' ? '—' : r.v}</div>
                                            </button>
                                        ))}
                                    </div>
                                </div>
                            );
                        })}
                    </div>
                    {cur && (
                        <div className="px-2 py-1.5 border-t border-white/10 text-xs space-y-1 bg-white/5">
                            <div className="flex items-center gap-1">
                                <span className="flex-1 truncate text-white/60" title={cur.sec}>{cur.sec}・第 {cur.it.n} 題</span>
                                <button onClick={() => setPicked(null)} aria-label="取消選取" className="p-0.5 rounded hover:bg-white/15"><X className="w-3 h-3" /></button>
                            </div>
                            <div className="flex items-center gap-1.5">
                                <span className="flex-1 min-w-0 truncate">
                                    學生：{cur.status === 'empty' ? <span className="text-white/40">沒寫</span> : <b className={cur.status === 'wrong' ? 'text-[#F0B8B2]' : ''}>{cur.v}</b>}
                                    {cur.it.type !== 'manual' && cur.it.answer && <span className="text-white/50">・答案 {cur.it.answer}</span>}
                                </span>
                                {cur.status !== 'empty' && <>
                                    <button onClick={() => mark(cur.k, cur.g === true && cur.k in marks ? null : true)} title="對"
                                            className={`w-6 h-6 rounded flex items-center justify-center ${cur.g === true ? 'bg-[#9CB39E]' : 'bg-white/10 hover:bg-white/20'}`}><Check className="w-3.5 h-3.5" /></button>
                                    <button onClick={() => mark(cur.k, cur.g === false && cur.k in marks ? null : false)} title="錯"
                                            className={`w-6 h-6 rounded flex items-center justify-center ${cur.g === false ? 'bg-[#BA8781]' : 'bg-white/10 hover:bg-white/20'}`}><X className="w-3.5 h-3.5" /></button>
                                </>}
                                {canShowStudent && cur.it.pos && (
                                    <button onClick={() => onShowStudent(cur.it.pos)} title="學生的畫面也跳到這一題，一起講解" className="inline-flex items-center gap-0.5 rounded bg-white/10 hover:bg-white/20 px-1.5 h-6"><Users className="w-3.5 h-3.5" />帶學生看</button>
                                )}
                            </div>
                            {!cur.it.pos && <div className="text-[12px] text-white/45">這題沒有找到在考卷上的位置，請自己翻到這一題</div>}
                        </div>
                    )}
                    <div className="p-2 border-t border-white/10 grid grid-cols-2 gap-1.5 text-xs">
                        {quiz.state === 'open'
                            ? <PBtn onClick={() => setState('revealed')} icon={Eye}>公布答案</PBtn>
                            : <PBtn onClick={() => setState('open')} icon={Eye}>收起答案</PBtn>}
                        <PBtn onClick={save} icon={saving ? Loader2 : Save} disabled={saving} hint={saveState?.at && !dirty ? `已存（${saveState.score} 分）` : null}>存到學習紀錄</PBtn>
                        <PBtn onClick={() => setState('closed')} icon={X}>收回題目</PBtn>
                        <PBtn onClick={start} icon={RotateCcw} disabled={!linkOpen}>重新發題</PBtn>
                    </div>
                    {saveState?.error && <div className="px-3 pb-2 text-[12.5px] text-[#F0B8B2]">沒存成功：{saveState.error}</div>}
                </>
            )}
        </Box>
    );
}

function Box({ children }) {
    return <div className="h-full flex flex-col rounded-xl bg-black/30 font-sans text-white overflow-hidden">{children}</div>;
}
function Empty({ children }) {
    return <div className="flex-1 flex flex-col items-center justify-center text-center text-sm text-white/70 p-4">{children}</div>;
}
function Stat({ n, label, cls, on, onClick }) {
    return (
        <button onClick={onClick} title={on ? '看全部' : `只列${label}的`} className={`rounded py-1 ${on ? 'bg-white/25 ring-1 ring-white/50' : 'bg-white/5 hover:bg-white/10'}`}>
            <div className={`text-base font-bold tabular-nums ${cls}`}>{n}</div><div className="text-[12px] text-white/50">{label}</div>
        </button>
    );
}
function PBtn({ children, icon: Icon, hint, ...props }) {
    return (
        <button {...props} className="inline-flex items-center justify-center gap-1 rounded-md bg-white/10 hover:bg-white/20 disabled:opacity-40 py-1.5 px-1">
            <Icon className={`w-3.5 h-3.5 ${Icon === Loader2 ? 'animate-spin' : ''}`} />{hint || children}
        </button>
    );
}
