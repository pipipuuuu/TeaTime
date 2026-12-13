// ======================================================================
// 檔案：teatime-frontend/src/views/teacher/HomeworkPanel.jsx
// 這是什麼：學生管理裡的「課後作業」：發布作業（選教材 → AI 出題 → 老師修改 → AI 規劃教法 → 發布）和發布紀錄。
// 用到的 MCP 工具：records/list_class_history（帶出最近上課用的教材）
// 對應課程（PPT）：【期末 System 1 / System 2】AI 出的題目和教法，老師都可以先看、先改，才發布給學生（human-in-the-loop）
// 下課自動產生的草稿（homework/drafts.js）也從這裡打開：題目、教法都先填好，老師只要檢查、設定開放時間再發布。
// ======================================================================
import { useEffect, useMemo, useRef, useState } from 'react';
import { BookOpen, Upload, Loader, Sparkles, Plus, Trash2, CheckCircle2, AlertTriangle, RefreshCw, ChevronDown, ChevronUp, Send, Cloud, Pencil, Save, Wand2, Undo2 } from 'lucide-react';
import { callTool } from '../../mcp/client.js';
import { MaterialService } from '../../../services/api.js';
import { Btn, ErrorBox, fmtDate, fmtTime } from './ui.jsx';
import { generateQuestions, generatePlans, MismatchError, strictChecks } from '../../homework/ai.js';
import AiFirstPicker from '../../AiFirstPicker.jsx';
import { checkQuestions, answerText, SIMPLIFIED, cleanQuestion, focusItems, focusOwner, coversItem } from '../../homework/prompts.js';
import { useAssignments, saveAssignment, deleteAssignment, submissionOf, statusOf, STATUS } from '../../homework/store.js';
import { deleteDraft, questionMaterial, rangeLabel, rangeText, rangeUsable } from '../../homework/drafts.js';
import { coordinateQuestions, reviewQuestions, applyFixes, errorsOf, warningsOf } from '../../homework/coordinator.js';
import { friendlyError } from '../../errors.js';
import { confirmDialog } from '../../../components/ConfirmDialog.jsx';
import { guessSubjectFromName } from '../../subjects.js';
import HomeworkReport from './HomeworkReport.jsx';

// 發布作業時「上傳教材」：目前用內建教材，先不給老師自己上傳。之後要開放改成 true
const SHOW_HW_UPLOAD = false;
import { sourceOf } from '../../homework/source.js';

const pad = (n) => String(n).padStart(2, '0');
const toLocalInput = (ms) => { const d = new Date(ms); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`; };
const fmtMs = (ms) => `${fmtDate(new Date(ms).toISOString())} ${fmtTime(new Date(ms).toISOString())}`;
const input = 'w-full border border-[#B3B0A6] rounded-lg px-3 py-2 font-sans text-sm focus:outline-none focus:border-[#8299A8] bg-white';

// 系統檢查的結果：「要先改」和「提醒」分開，同一題的放在一起。
// 以前每一行都寫「系統檢查：第 N 題：…」，一長串很難讀；而且提醒是程式比對，各科出題方式不同，不一定都是錯
const QNO = /^第\s*(\d+)\s*題(?!和)[：:]?\s*(?:的)?/;
function groupChecks(list) {
    const general = [], byQ = new Map();
    for (const t of list) {
        const m = String(t).match(QNO);
        if (!m) { general.push(t); continue; }
        const n = Number(m[1]);
        byQ.set(n, [...(byQ.get(n) || []), String(t).slice(m[0].length)]);
    }
    return { general, byQ: [...byQ.entries()].sort((a, b) => a[0] - b[0]) };
}
function CheckGroup({ title, list, tone }) {
    if (!list.length) return null;
    const { general, byQ } = groupChecks(list);
    return (
        <div className="space-y-1">
            <div className={`font-medium ${tone}`}>{title}</div>
            <ul className="space-y-1">
                {general.map((t, k) => <li key={'g' + k} className="leading-relaxed">・{t}</li>)}
                {byQ.map(([n, items]) => (
                    <li key={n} className="flex gap-2 leading-relaxed">
                        <span className="flex-shrink-0 rounded bg-white/70 px-1.5 font-medium text-[#5D5963]">第 {n} 題</span>
                        <span>{items.map(t => t.replace(/[。.]$/, '')).join('；')}</span>
                    </li>
                ))}
            </ul>
        </div>
    );
}
// 教學重點打勾：老師備忘的每一項，有一題專門考它就打勾，後面列出考到它的題號
function FocusChecklist({ focus, qs }) {
    const items = focusItems(focus);
    if (items.length < 2 || !qs.length) return null;
    const owner = focusOwner(qs, items);
    return (
        <div className="flex flex-wrap items-center gap-1.5 text-xs font-sans">
            <span className="text-[#8299A8]">教學重點</span>
            {items.map((item, it) => {
                const ok = owner.includes(it);
                const nos = qs.map((q, i) => (owner[i] === it || (owner[i] < 0 && coversItem(q, item)) ? i + 1 : 0)).filter(Boolean);
                return (
                    <span key={item} className={`rounded-full border px-2 py-0.5 ${ok ? 'border-[#9CB39E] bg-[#9CB39E]/15 text-[#5E7A61]' : 'border-[#BA8781]/50 bg-[#BA8781]/10 text-[#BA8781]'}`}>
                        {ok ? '✓' : '✗'} {item}{ok ? `（第 ${nos.join('、')} 題）` : '（沒有題目）'}
                    </span>
                );
            })}
        </div>
    );
}
function CheckList({ blocks, warns }) {
    return (
        <div className="rounded-lg bg-[#E5D298]/25 px-3 py-2 text-xs font-sans text-[#9A6B2F] space-y-2">
            <div className="flex items-center gap-1 text-[#8299A8]"><AlertTriangle className="w-3.5 h-3.5 flex-shrink-0" />系統檢查（程式自動比對）</div>
            <CheckGroup title="要先改好才能發布" list={blocks} tone="text-[#BA8781]" />
            <CheckGroup title={blocks.length ? '其他提醒（看過覺得沒問題可以不用改）' : '提醒（看過覺得沒問題可以不用改，直接發布）'} list={warns} tone="text-[#9A6B2F]" />
        </div>
    );
}
const emptyQuestion = () => ({ type: 'choice', q: '', options: ['', '', '', ''], answer: -1, accept: [], explain: '', point: '' });

function Section({ n, title, done, children, hint }) {
    return (
        <section className="rounded-xl border border-[#E8E6E1] bg-white p-4">
            <div className="flex items-center gap-2 mb-3">
                <span className={`w-6 h-6 rounded-full flex items-center justify-center text-xs font-bold ${done ? 'bg-[#9CB39E] text-white' : 'bg-[#F4F4F1] text-[#8299A8]'}`}>
                    {done ? <CheckCircle2 className="w-4 h-4" /> : n}
                </span>
                <h3 className="font-bold text-[#5D5963]">{title}</h3>
                {hint && <span className="text-xs font-sans text-[#B3B0A6]">{hint}</span>}
            </div>
            {children}
        </section>
    );
}

// 出題範圍：每一頁一個小方塊，顯示上課停留幾分鐘；亮的是這次出題會用到的頁面，點一下可以加入／拿掉
function PageRange({ pages, sel, toggle, stale }) {
    const total = pages.total || pages.texts.length;
    const mins = Object.entries(pages.minutes || {}).filter(([i]) => sel.includes(+i)).reduce((t, [, m]) => t + m, 0);
    const ink = new Set(pages.ink || []);
    const usable = rangeUsable(rangeText(pages, sel));
    return (
        <div className="mt-3 pt-3 border-t border-[#E8E6E1] text-sm font-sans">
            <div className="text-[#5D5963]">
                這次出題範圍：<b>{sel.length ? rangeLabel(sel) : '還沒選頁面'}</b>
                {sel.length > 0 && <span className="text-xs text-[#8299A8]">（上課停留約 {Math.round(mins)} 分鐘）</span>}
            </div>
            <p className="text-[12.5px] text-[#B3B0A6] mt-0.5">上課時一頁停留滿 1 分鐘、或在那頁畫過筆記才算有上到；點頁碼可以加入或拿掉。學生的星星助教仍然看得到整份教材。</p>
            <div className="flex flex-wrap gap-1.5 mt-2 max-h-28 overflow-y-auto">
                {Array.from({ length: total }, (_, i) => {
                    const on = sel.includes(i), m = pages.minutes?.[i] || 0;
                    return (
                        <button key={i} type="button" onClick={() => toggle(i)} title={(pages.texts[i] || '').trim() ? '' : '這頁讀不到文字（可能是圖片）'}
                            className={`min-w-[3.25rem] px-2 py-1 rounded-lg border text-xs leading-tight ${on ? 'bg-[#8299A8] border-[#8299A8] text-white' : 'bg-white border-[#E8E6E1] text-[#8299A8] hover:border-[#8299A8]'}`}>
                            <div className="font-bold">{i + 1}{ink.has(i) ? ' ✎' : ''}</div>
                            <div className={on ? 'text-white/80' : 'text-[#B3B0A6]'}>{m >= 0.1 ? `${m < 10 ? m.toFixed(1) : Math.round(m)} 分` : '—'}</div>
                        </button>
                    );
                })}
            </div>
            {!usable && <p className="text-xs text-[#9A6B2F] mt-2">選到的頁面文字太少（或沒選），出題會改用整份教材。</p>}
            {stale && <p className="text-xs text-[#9A6B2F] mt-2">出題範圍改了，請在下面按「AI 依教材出題」重新出題。</p>}
        </div>
    );
}

// ---------------- 發布作業（給一位學生） ----------------
// 教材：直接用老師最近一次上這位學生的課選的教材；那堂課沒有選教材才讓老師上傳，科目只能選這位學生有上的。
// ---- 發布作業（分步驟的表單）----
export function HomeworkPublish({ student, onPublished, draft = null }) {
    const subjects = student.subjects?.length ? student.subjects : ['數學'];

    // 1. 教材
    const [source, setSource] = useState({ loading: true }); // { lastClass, material, error }
    const [mat, setMat] = useState(() => (draft?.material
        ? { name: draft.fileName, text: draft.material, subject: draft.subject, materialId: draft.materialId, fromClass: null, fromDraft: true }
        : null)); // { name, text, subject, materialId, fromClass, fromDraft }
    const [subject, setSubject] = useState(draft?.subject || subjects[0]);
    const [matError, setMatError] = useState('');
    const [reading, setReading] = useState(false);

    useEffect(() => {
        let alive = true;
        (async () => {
            try {
                if (draft?.material) return; // 草稿已經帶著教材全文
                if (draft?.materialId) { // 草稿只記了教材（例如沒寫教學重點），讀那份教材
                    setReading(true);
                    const full = await MaterialService.getMaterialContent(draft.materialId);
                    if (!alive) return;
                    if (!full.content?.trim()) throw new Error(full.textError || (SHOW_HW_UPLOAD ? '這份教材讀不到文字（可能是掃描的圖片 PDF），請改用上傳' : '這份教材讀不到文字（可能是掃描的圖片 PDF），請替上課換一份教材再發布作業'));
                    setMat({ name: full.filename, text: full.content, subject: draft.subject, materialId: draft.materialId, fromClass: null, fromDraft: true });
                    return;
                }
                const r = await callTool('records', 'list_class_history', { student_id: student.id, limit: 20 });
                const last = (r.classes || []).find(c => c.material);
                if (!alive) return;
                setSource({ lastClass: last || null });
                if (!last) return;
                setSubject(last.subject || subjects[0]);
                setReading(true);
                const full = await MaterialService.getMaterialContent(last.material.id); // 雲端教材會用老師的授權從 Google 讀
                if (!alive) return;
                if (!full.content?.trim()) throw new Error(full.textError || (SHOW_HW_UPLOAD ? '這份教材讀不到文字（可能是掃描的圖片 PDF），請改用上傳' : '這份教材讀不到文字（可能是掃描的圖片 PDF），請替上課換一份教材再發布作業'));
                setMat({ name: full.filename, text: full.content, subject: last.subject, materialId: last.material.id, fromClass: last });
            } catch (e) {
                if (alive) setMatError(friendlyError(e, '讀取上課教材失敗'));
            } finally {
                if (alive) { setSource(s => ({ ...s, loading: false })); setReading(false); }
            }
        })();
        return () => { alive = false; };
    }, [student.id]); // eslint-disable-line react-hooks/exhaustive-deps

    const uploadFile = async (e) => {
        const file = e.target.files?.[0];
        e.target.value = '';
        if (!file) return;
        setReading(true); setMatError('');
        try {
            const fd = new FormData();
            fd.append('file', file);
            const res = await fetch('/api/materials/extract', { method: 'POST', body: fd });
            const body = await res.json().catch(() => null);
            if (!res.ok) throw new Error(body?.detail || '讀取檔案失敗，請換一個檔案再試。');
            if (!body.content?.trim()) throw new Error('檔案裡沒有讀到文字（可能是掃描的圖片 PDF），請換一個檔案');
            // 從檔名猜科目：學生有上這一科就直接選好；沒有上就提醒老師（科目只能選學生有上的）
            const guess = guessSubjectFromName(file.name);
            const sub = guess && subjects.includes(guess) ? guess : subject;
            setSubject(sub);
            setMat({ name: file.name, text: body.content, subject: sub, materialId: null, fromClass: null });
            if (guess && !subjects.includes(guess)) setMatError(`這份教材看起來是${guess}，但${student.name}沒有上${guess}，作業科目先用「${sub}」，可以在上面改。`);
        } catch (err) { setMatError(friendlyError(err)); }
        finally { setReading(false); }
    };

    // 2. 教學重點、3. 開放時間
    const [focus, setFocus] = useState(draft?.focus || '');
    const [start, setStart] = useState(() => Math.ceil(Date.now() / 600000) * 600000);
    const [end, setEnd] = useState(() => Math.ceil(Date.now() / 600000) * 600000 + 3 * 86400000);

    // 4. 題目、5. 教學方式
    const [qs, setQs] = useState(draft?.questions || []);
    const [plans, setPlans] = useState(draft?.plans || []);
    const [title, setTitle] = useState(draft?.title || '');
    const [busy, setBusy] = useState('');
    const [error, setError] = useState(null);
    const [strict, setStrict] = useState(false);
    useEffect(() => { strictChecks().then(setStrict); }, []);
    // 【System 2】MCP 審查結果（questions/review_questions）。記下審查當時每題的內容（sigs）：
    // 老師改過的題目和驗證過的不一樣，按「AI 規劃教學方式」或「發布」時會自動重新驗證，沒通過就停下來（防護欄，不靠老師記得按）
    const sig = (q) => JSON.stringify([q.type, q.q, q.options, q.answer, q.accept]);
    const [review, setReview] = useState(() => (draft?.review ? { ...draft.review, sigs: (draft.questions || []).map(sig) } : null));
    // MCP 自動修正過的題目：每題 null 或 { changes, before（修正前，給「還原」用）, sig（修正後的內容；老師再改過就不顯示） }
    const withSigs = (list, fx) => list.map((q, i) => (fx?.[i] ? { ...fx[i], sig: sig(q) } : null));
    const [fixes, setFixes] = useState(() => withSigs(draft?.questions || [], draft?.fixes));
    // 老師按了「還原」的題目（記內容）：之後驗證不再自動修正它
    const [kept, setKept] = useState(() => new Set());
    // 出題的是哪一個 AI：老師改過題目再驗證時，一樣交給另一個 AI 驗（交叉驗證）
    const [madeBy, setMadeBy] = useState(draft?.madeBy || '');
    const baseChecks = useMemo(() => checkQuestions(qs, strict, focus), [qs, strict, focus]);
    const combine = (list, rv) => {
        if (!strict || !list.length) return { ...baseChecks, pending: [] };
        const base = checkQuestions(list, strict, focus);
        const blocks = [...base.blocks], warns = [...base.warns], pending = [];
        list.forEach((q, i) => {
            const r = rv?.results?.[i];
            if (!r || rv.sigs?.[i] !== sig(q)) { pending.push(i + 1); return; }
            errorsOf(r).forEach(t => blocks.push(`第 ${i + 1} 題：${t}`));
            warningsOf(r).forEach(t => warns.push(`第 ${i + 1} 題：${t}`));
        });
        return { blocks, warns, pending };
    };
    const checks = useMemo(() => combine(qs, review), [baseChecks, strict, qs, review, focus]); // eslint-disable-line react-hooks/exhaustive-deps

    /** 有題目還沒驗證（新加的、老師改過的）就先自動跑一次 MCP 驗證，回傳最新的檢查結果 */
    // 程式有把握的錯（計算題答案、解析）MCP 會直接修好並換上，老師只要核對；回傳的 questions 是修正後的題目
    const ensureChecked = async () => {
        if (!strict || !checks.pending.length) return { ...checks, questions: qs };
        setBusy('MCP 自動驗證修改過的題目（程式驗算＋驗證代理獨立解題），約 10 秒…');
        const r = await reviewQuestions({ subject: mat?.subject || subject, materialId: mat?.materialId, questions: qs,
            noFix: qs.map(q => kept.has(sig(q))), madeBy });
        const fx = applyFixes(qs, r);
        if (fx.fixes.some(Boolean)) {
            setQs(fx.questions); setPlans([]);
            setFixes(old => fx.questions.map((q, i) => (fx.fixes[i] ? { ...fx.fixes[i], sig: sig(q) } : old[i] || null)));
        }
        const rv = { ...r, sigs: fx.questions.map(sig) };
        setReview(rv);
        return { ...combine(fx.questions, rv), questions: fx.questions };
    };
    /** 老師不同意自動修正：換回修正前的題目，之後也不再自動修正這一題 */
    const undoFix = (i) => {
        const before = fixes[i]?.before;
        if (!before) return;
        setKept(k => new Set(k).add(sig(before)));
        setQs(list => list.map((q, k) => (k === i ? before : q)));
        setFixes(list => list.map((f, k) => (k === i ? null : f)));
        setPlans([]);
    };

    // 打開還沒驗證過的草稿（例如 sys1 時出的）：先自動驗證一次，讓老師在修改前就看到 AI 原本的錯
    const autoChecked = useRef(false);
    useEffect(() => {
        if (!strict || autoChecked.current || !qs.length || review) return;
        autoChecked.current = true;
        ensureChecked().catch(e => setError({ message: `驗證失敗：${friendlyError(e)}` })).finally(() => setBusy(''));
    }, [strict]); // eslint-disable-line react-hooks/exhaustive-deps

    // 出題範圍：下課時偵測到有上到的頁面（停留滿 60 秒或畫過筆記），老師可以點頁碼增減
    const pages = mat?.fromDraft ? draft?.pages : null;
    const [sel, setSel] = useState(() => draft?.pages?.selected || []);
    const madeWith = useRef(JSON.stringify([...(draft?.pages?.selected || [])].sort((a, b) => a - b)));
    const selKey = JSON.stringify([...sel].sort((a, b) => a - b));
    const togglePage = (i) => setSel(s => (s.includes(i) ? s.filter(x => x !== i) : [...s, i]));
    // 出題、規劃教法用「選到的頁面」；發布給學生的還是整份教材（星星助教要有整章的知識）
    // 以前出給這位學生、同一科的作業：畫面上可以看，出題時也請 AI 不要再出一樣的題目
    const past = useAssignments(student.id).list.filter(a => a.subject === (mat?.subject || subject));
    const avoid = past.flatMap(a => a.questions.map(q => q.q)).filter(Boolean);
    const ctx = () => ({ subject: mat?.subject || subject, focus: focus.trim(), material: questionMaterial(mat?.text || '', pages, sel), avoid });
    const retry = (n) => setBusy(b => b.replace(/（.*）$/, '') + (n === 'coverage' ? '（有教學重點沒考到，正在自動補題）' : `（AI 格式不對，重試第 ${n} 次）`));

    const makeQuestions = async () => {
        setError(null);
        if (!mat) return setError({ message: '請先準備教材' });
        if (!focus.trim()) return setError({ message: '請先寫今天的教學重點' });
        setBusy('AI 正在依教材出題，約 10～30 秒…');
        try {
            if (strict) { // sys2：交給協調器（照出題表出題 → MCP 驗證 → 有問題的直接改一次）
                const r = await coordinateQuestions({ ...ctx(), materialId: mat?.materialId }, setBusy);
                setQs(r.questions); setTitle(r.title); setPlans([]); madeWith.current = selKey;
                setReview({ ...r.review, sigs: r.questions.map(sig) }); setFixes(withSigs(r.questions, r.fixes)); setMadeBy(r.madeBy || '');
                return;
            }
            const r = await generateQuestions(ctx(), retry);
            setQs(r.questions); setTitle(r.title); setPlans([]); madeWith.current = selKey;
        } catch (e) {
            setError({ message: e instanceof MismatchError
                ? `教學重點和教材對不上：${e.message.replace(/[。.]$/, '')}。請確認教材，或修改教學重點。`
                : `出題失敗：${friendlyError(e)}` });
        } finally { setBusy(''); }
    };
    const makePlans = async () => {
        setError(null);
        let c;
        try {
            c = await ensureChecked();
            setBusy('');
            if (c.blocks.length) return setError({ message: '題目還有問題，請先修正：' + c.blocks.join(' ') });
        } catch (e) { setBusy(''); return setError({ message: `驗證失敗：${friendlyError(e)}` }); }
        setBusy('AI 正在規劃每一題的教學方式，約 10～30 秒…');
        try { setPlans(await generatePlans({ ...ctx(), questions: c.questions }, retry)); }
        catch (e) { setError({ message: `產生教學方式失敗：${friendlyError(e)}` }); }
        finally { setBusy(''); }
    };

    const setQ = (i, patch) => { setQs(list => list.map((q, k) => (k === i ? { ...q, ...patch } : q))); setPlans([]); };
    const setPlan = (i, patch) => setPlans(list => list.map((p, k) => (k === i ? { ...p, ...patch } : p)));

    const [publishing, setPublishing] = useState(false);
    const publish = async () => {
        setError(null);
        const problems = [];
        if (!(end > start)) problems.push('結束時間要晚於開始時間。');
        if (end <= Date.now()) problems.push('結束時間已經過了。');
        if (!qs.length) problems.push('還沒有題目。');
        if (plans.length !== qs.length) problems.push('還沒有產生教學方式。');
        const missing = plans.map((p, i) => (!p.remind || !p.guide || !p.check ? i + 1 : 0)).filter(Boolean);
        if (missing.length) problems.push(`第 ${missing.join('、')} 題的教學方式還有欄位沒填。`);
        let checked;
        try { checked = await ensureChecked(); }
        catch (e) { return setError({ message: `驗證失敗：${friendlyError(e)}` }); }
        finally { setBusy(''); }
        if (checked.blocks.length) problems.push(...checked.blocks);
        if (problems.length) return setError({ message: problems.join(' ') });
        const c = ctx();
        const a = {
            id: 'a' + Date.now(), studentId: student.id, studentName: student.name,
            start, end, subject: c.subject, material: mat.text, fileName: mat.name, materialId: mat.materialId,
            focus: c.focus, title: title.trim() || `${c.subject} 課後練習`, questions: checked.questions, plans, publishedAt: Date.now(),
        };
        // 存到後端（records/publish_assignment），學生用自己的手機打開星星助教也收得到
        setPublishing(true);
        try { await saveAssignment(a); }
        catch (e) { return setError({ message: `發布失敗：${friendlyError(e)}` }); }
        finally { setPublishing(false); }
        if (draft) deleteDraft(draft.id); // 發布了，草稿就不用留
        onPublished(a);
    };

    const planSimplified = strict ? plans.map((p, i) => (SIMPLIFIED.test(p.remind + p.guide + p.check) ? i + 1 : 0)).filter(Boolean) : [];

    return (
        <div className="space-y-3">
            <Section n={1} title="教材" done={!!mat} hint={mat?.fromDraft ? '用剛剛上課的教材' : mat?.fromClass ? '用上次上課的教材' : ''}>
                {source.loading || reading ? (
                    <div className="flex items-center gap-2 text-sm font-sans text-[#8299A8]"><Loader className="w-4 h-4 animate-spin" />{source.loading ? '找上次上課的教材…' : '讀取教材內容…'}</div>
                ) : mat ? (
                    <div className="flex items-start gap-3">
                        <BookOpen className="w-5 h-5 text-[#8299A8] flex-shrink-0 mt-0.5" />
                        <div className="flex-1 min-w-0 text-sm font-sans">
                            <div className="text-[#5D5963] font-medium truncate">{mat.name}</div>
                            <div className="text-xs text-[#8299A8]">
                                {mat.fromClass
                                    ? `${fmtDate(mat.fromClass.start)} 上課用的教材・${mat.fromClass.subject}・${mat.fromClass.title}`
                                    : mat.fromDraft ? `${fmtDate(new Date(draft.createdAt).toISOString())} 下課時的教材・${mat.subject}`
                                    : <>上傳的檔案・{subjects.length > 1 ? (
                                        <select value={mat.subject || subject} onChange={e => { setSubject(e.target.value); setMat(m => ({ ...m, subject: e.target.value })); setMatError(''); }}
                                            className="bg-transparent text-[#8299A8] underline decoration-dotted cursor-pointer focus:outline-none">
                                            {subjects.map(s => <option key={s}>{s}</option>)}
                                        </select>
                                    ) : (mat.subject || subject)}</>}・{mat.text.length.toLocaleString()} 字
                            </div>
                        </div>
                        {!mat.fromClass && !mat.fromDraft && <button onClick={() => setMat(null)} className="text-xs font-sans text-[#8299A8] hover:underline">換一個</button>}
                    </div>
                ) : (
                    <div className="space-y-2">
                        <p className="text-sm font-sans text-[#8299A8]">
                            {SHOW_HW_UPLOAD
                                ? (source.lastClass === null ? `${student.name} 上過的課都沒有選教材，請上傳這次作業要用的教材。` : '上次上課的教材讀不到，請上傳這次作業要用的教材。')
                                : (source.lastClass === null ? `${student.name} 上過的課都沒有選教材：請先替上課選好教材，再回來發布作業。` : '上次上課的教材讀不到：請替上課換一份教材，再回來發布作業。')}
                        </p>
                        {/* 上傳教材：目前用內建教材，先藏起來；之後要開放，把 SHOW_HW_UPLOAD 改成 true */}
                        {SHOW_HW_UPLOAD && <>
                        <div className="flex flex-wrap items-center gap-2">
                            <label className="text-xs font-sans text-[#8299A8]">科目
                                <select value={subject} onChange={e => setSubject(e.target.value)} className={`${input} !w-auto ml-1 inline-block`}>
                                    {subjects.map(s => <option key={s}>{s}</option>)}
                                </select>
                            </label>
                            <label className="flex items-center gap-1.5 px-3 py-2 rounded-lg border border-[#B3B0A6] text-[#5D5963] text-sm font-sans cursor-pointer hover:bg-[#F4F4F1]">
                                <Upload className="w-4 h-4" />上傳教材（PDF、Word、TXT）
                                <input type="file" accept=".pdf,.docx,.txt,.md" className="hidden" onChange={uploadFile} />
                            </label>
                        </div>
                        <p className="text-[12.5px] font-sans text-[#B3B0A6]">上傳的檔案只用來出這份作業，不會放進教材庫。</p>
                        </>}
                    </div>
                )}
                {mat && pages && !reading && <PageRange pages={pages} sel={sel} toggle={togglePage} stale={qs.length > 0 && selKey !== madeWith.current} />}
                {matError && <p className="text-xs font-sans text-[#BA8781] mt-2">{matError}</p>}
            </Section>

            <Section n={2} title="今天的教學重點" done={!!focus.trim()}>
                <textarea value={focus} onChange={e => { setFocus(e.target.value); }} rows={2} className={input}
                          placeholder="例如：一元一次方程式的移項法則；AI 只會出教材裡有、而且跟重點相關的題目" />
            </Section>

            <Section n={3} title="開放時間" done={end > start && end > Date.now()}>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    <label className="text-xs font-sans text-[#8299A8]">開始
                        <input type="datetime-local" className={input} value={toLocalInput(start)} onChange={e => setStart(new Date(e.target.value).getTime())} />
                    </label>
                    <label className="text-xs font-sans text-[#8299A8]">結束
                        <input type="datetime-local" className={input} value={toLocalInput(end)} onChange={e => setEnd(new Date(e.target.value).getTime())} />
                    </label>
                </div>
            </Section>

            <Section n={4} title="題目" done={qs.length > 0 && !checks.blocks.length && !checks.pending?.length} hint={qs.length ? `共 ${qs.length} 題，可以直接修改` : ''}>
                <PastQuestions list={past} studentName={student.name} />
                {!qs.length ? (
                    <div className="space-y-3">
                    <AiFirstPicker disabled={!!busy} />
                    <div className="flex flex-wrap items-center gap-3">
                        <Btn onClick={makeQuestions} disabled={!!busy || !mat || !focus.trim()}><Sparkles className="w-4 h-4" />AI 依教材出題</Btn>
                        {!busy && (!mat || !focus.trim()) && (
                            <span className="text-xs font-sans text-[#B3B0A6]">{!mat ? '要先在第 1 步準備教材' : '要先在第 2 步寫今天的教學重點'}</span>
                        )}
                    </div>
                    </div>
                ) : (
                    <div className="space-y-3">
                        <FocusChecklist focus={focus} qs={qs} />
                        {qs.map((q, i) => <QuestionEditor key={i} q={q} i={i} onChange={p => setQ(i, p)}
                            src={sourceOf(q, mat?.text, pages)}
                            check={strict && review?.sigs?.[i] === sig(q) ? review.results?.[i]?.check : null}
                            fix={fixes[i]?.sig === sig(q) ? fixes[i] : null} onUndoFix={() => undoFix(i)}
                            onDelete={() => { setQs(qs.filter((_, k) => k !== i)); setFixes(fixes.filter((_, k) => k !== i)); setPlans([]); }} />)}
                        <div className="flex flex-wrap gap-2">
                            <Btn variant="ghost" className="!py-1.5 text-xs" onClick={() => { setQs([...qs, emptyQuestion()]); setPlans([]); }}><Plus className="w-3.5 h-3.5" />加一題</Btn>
                            <Btn variant="ghost" className="!py-1.5 text-xs" disabled={!!busy} onClick={makeQuestions}><RefreshCw className="w-3.5 h-3.5" />重新出題</Btn>
                        </div>
                        {strict && review && (
                            <div className="text-xs font-sans text-[#8299A8]">
                                MCP 驗證：{review.passed}／{review.results.length} 題通過
                                {review.agent?.ran ? '（程式規則＋驗證代理）' : `（只跑了程式規則；驗證代理沒有執行：${review.agent?.error || 'AI 沒有回應'}）`}
                                {fixes.some(Boolean) && `・自動修正 ${fixes.filter(Boolean).length} 題（標綠色的，請核對）`}
                                {draft?.reviewLog?.length > 1 && '・下課出題時已自動修改有問題的題目'}
                            </div>
                        )}
                        {strict && checks.pending.length > 0 && (
                            <div className="text-xs font-sans text-[#8299A8]">
                                第 {checks.pending.join('、')} 題修改過，按「AI 規劃教學方式」或「發布」時會自動重新驗證
                            </div>
                        )}
                        {[...checks.blocks, ...checks.warns].length > 0 && (
                            <CheckList blocks={checks.blocks} warns={checks.warns} />
                        )}
                    </div>
                )}
            </Section>

            <Section n={5} title="學生寫錯時，星星助教怎麼教" done={plans.length > 0 && plans.length === qs.length}>
                {!plans.length ? (
                    <div className="flex flex-wrap items-center gap-3">
                        <Btn onClick={makePlans} disabled={!!busy || !qs.length}><Sparkles className="w-4 h-4" />AI 規劃教學方式</Btn>
                        {!busy && !qs.length && <span className="text-xs font-sans text-[#B3B0A6]">要先在第 4 步出好題目</span>}
                    </div>
                ) : (
                    <div className="space-y-3">
                        {plans.map((p, i) => (
                            <div key={i} className="rounded-lg border border-[#E8E6E1] p-3 space-y-2">
                                <div className="text-sm font-sans"><b className="text-[#5D5963]">第 {i + 1} 題</b> <span className="text-[#8299A8]">{qs[i]?.q}（答案：{qs[i] ? answerText(qs[i]) : ''}）</span></div>
                                {[['remind', '先提醒的重點', 2], ['guide', '引導方式', 3], ['check', '確認學會的問題', 1]].map(([k, label, rows]) => (
                                    <label key={k} className="block text-xs font-sans text-[#8299A8]">{label}
                                        <textarea rows={rows} className={input} value={p[k]} onChange={e => setPlan(i, { [k]: e.target.value })} />
                                    </label>
                                ))}
                            </div>
                        ))}
                        <Btn variant="ghost" className="!py-1.5 text-xs" disabled={!!busy} onClick={makePlans}><RefreshCw className="w-3.5 h-3.5" />重新規劃</Btn>
                        {planSimplified.length > 0 && <p className="text-xs font-sans text-[#9A6B2F]">系統檢查：第 {planSimplified.join('、')} 題的教學方式可能有簡體字，請檢查。</p>}
                    </div>
                )}
            </Section>

            <Section n={6} title="發布" done={false}>
                <label className="block text-xs font-sans text-[#8299A8] mb-3">作業名稱
                    <input className={input} value={title} onChange={e => setTitle(e.target.value)} placeholder={`${mat?.subject || subject} 課後練習`} />
                </label>
                <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-xs font-sans text-[#B3B0A6]">只會發給 {student.name}，在 {fmtMs(start)} 出現在他的星星助教</span>
                    <Btn onClick={publish} disabled={!!busy || publishing}>{publishing ? <Loader className="w-4 h-4 animate-spin" /> : <Send className="w-4 h-4" />}發布給 {student.name}</Btn>
                </div>
            </Section>

            {busy && <div className="sticky bottom-0 flex items-center gap-2 rounded-lg bg-[#8299A8] text-white text-sm font-sans px-3 py-2 shadow"><Loader className="w-4 h-4 animate-spin" />{busy}</div>}
            <ErrorBox error={error} />
        </div>
    );
}

// 一題的編輯器：題目、選項、答案、解析
// 每一題 AI 驗算的結果（和智能出題完成頁一樣：通過／請確認／沒驗到＋原因）
const AI_NAME = { gemini: 'Gemini', cloudflare: 'Llama（Cloudflare）' };
function CheckLine({ check }) {
    if (!check) return null;
    const who = (k) => AI_NAME[k] || k || 'AI';
    const pair = check.by ? `${who(check.made_by)} 出題、${who(check.by)} 獨立解題` : '';
    const [tone, text] = check.status === 'ok' ? ['text-[#5E7A61]', `AI 驗算：通過（${pair || 'AI 獨立解題'}）`]
        : check.status === 'issue' ? ['text-[#9A6B2F]', `AI 驗算：請確認答案（${pair}）：${check.note}`]
        : ['text-[#9A6B2F]', `AI 驗算：沒有驗算到（${check.note || '原因不明'}），請老師自己看一下答案`];
    return <div className={`text-xs font-sans ${tone}`}>{text}</div>;
}

function QuestionEditor({ q, i, onChange, onDelete, fix, onUndoFix, src, check }) {
    const setOpt = (j, v) => onChange({ options: q.options.map((o, k) => (k === j ? v : o)) });
    return (
        <div className="rounded-lg border border-[#E8E6E1] p-3 space-y-2">
            <div className="flex items-center gap-2">
                <b className="text-sm text-[#5D5963]">第 {i + 1} 題</b>
                <select value={q.type} aria-label={`第 ${i + 1} 題題型`}
                        onChange={e => onChange(e.target.value === 'choice'
                            ? { type: 'choice', options: q.options.length === 4 ? q.options : ['', '', '', ''], answer: -1, accept: [] }
                            : { type: 'fill', options: [], answer: -1 })}
                        className="border border-[#B3B0A6] rounded-lg px-2 py-1 text-xs font-sans bg-white">
                    <option value="choice">選擇題</option><option value="fill">填充題</option>
                </select>
                <button onClick={onDelete} className="ml-auto p-1 text-[#B3B0A6] hover:text-[#BA8781]" aria-label={`刪除第 ${i + 1} 題`}><Trash2 className="w-4 h-4" /></button>
            </div>
            {fix && (
                <div className="flex items-start gap-2 rounded-lg bg-[#9CB39E]/15 px-3 py-2 text-xs font-sans text-[#5E7A61]">
                    <Wand2 className="w-3.5 h-3.5 flex-shrink-0 mt-0.5" />
                    <div className="flex-1 space-y-0.5">
                        <div className="font-bold">MCP 已自動修正，請核對</div>
                        {fix.changes.map((c, k) => <div key={k}>{c}</div>)}
                    </div>
                    <button onClick={onUndoFix} className="flex items-center gap-1 text-[#8299A8] hover:underline whitespace-nowrap" aria-label={`還原第 ${i + 1} 題的自動修正`}>
                        <Undo2 className="w-3.5 h-3.5" />還原
                    </button>
                </div>
            )}
            <textarea rows={2} className={input} value={q.q} onChange={e => onChange({ q: e.target.value })} aria-label={`第 ${i + 1} 題題目`} />
            {q.type === 'choice' ? (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
                    {q.options.map((o, j) => (
                        <label key={j} className={`flex items-center gap-2 rounded-lg border px-2 py-1 ${q.answer === j ? 'border-[#9CB39E] bg-[#9CB39E]/10' : 'border-[#E8E6E1]'}`}>
                            <input type="radio" name={`ans${i}`} checked={q.answer === j} onChange={() => onChange({ answer: j })} aria-label={`第 ${i + 1} 題答案是 ${'ABCD'[j]}`} />
                            <span className="text-xs font-bold text-[#8299A8]">{'ABCD'[j]}</span>
                            <input className="flex-1 min-w-0 text-sm font-sans bg-transparent focus:outline-none" value={o} onChange={e => setOpt(j, e.target.value)} />
                        </label>
                    ))}
                </div>
            ) : (
                <label className="block text-xs font-sans text-[#8299A8]">可以算對的答案（用「、」分隔）
                    <input className={input} value={q.accept.join('、')} onChange={e => onChange({ accept: e.target.value.split(/[、,，]/).map(s => s.trim()).filter(Boolean) })} />
                </label>
            )}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <label className="text-xs font-sans text-[#8299A8]">知識點<input className={input} value={q.point} onChange={e => onChange({ point: e.target.value })} /></label>
                <label className="text-xs font-sans text-[#8299A8]">解析<input className={input} value={q.explain} onChange={e => onChange({ explain: e.target.value })} /></label>
            </div>
            {q.syllabus?.code && (
                <div className="text-xs font-sans text-[#8299A8]" title="108 課綱學習內容（教育部代碼）">
                    課綱 <b>{q.syllabus.code}</b>　{q.syllabus.text}
                </div>
            )}
            <CheckLine check={check} />
            {/* 出處：AI 抄的教材原句，程式在教材裡找到才顯示；找不到就用正確答案找出現的那一行（標「推測」） */}
            <div className="text-xs font-sans text-[#8299A8]" title={src?.guessed ? 'AI 沒有寫出處，這是用正確答案在教材裡找到的位置' : '這題出題依據的教材原句'}>
                出處 {src ? <><b>{src.page ? `教材第 ${src.page} 頁` : '教材'}</b>{src.guessed && '（推測）'}<span className="ml-2">「{src.quote}」</span></>
                    : <span className="text-[#B3B0A6]">在教材裡找不到這題的依據，請確認是不是教材的內容</span>}
            </div>
        </div>
    );
}

// 以前出過的題目（同一位學生、同一科）：出新題目前先看一眼，避免重複
function PastQuestions({ list, studentName }) {
    const [open, setOpen] = useState(false);
    if (!list.length) return null;
    const total = list.reduce((n, a) => n + a.questions.length, 0);
    return (
        <div className="mb-3 rounded-lg border border-[#E8E6E1] bg-[#F4F4F1]/60 text-sm font-sans">
            <button onClick={() => setOpen(!open)} aria-expanded={open} className="w-full flex items-center gap-2 px-3 py-2 text-left text-[#8299A8] hover:underline">
                {open ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
                以前出給 {studentName} 的題目（{list.length} 份作業、{total} 題，AI 出題時會避開）
            </button>
            {open && (
                <div className="px-3 pb-3 space-y-3 max-h-72 overflow-y-auto">
                    {list.map(a => (
                        <div key={a.id}>
                            <div className="text-xs text-[#8299A8] mb-1">{fmtMs(a.start)}｜{a.title}{a.focus ? `｜教學重點：${a.focus}` : ''}</div>
                            <ol className="list-decimal pl-5 space-y-1 text-[#5D5963]">
                                {a.questions.map((q, i) => (
                                    <li key={i}>{q.q}<span className="ml-2 text-xs text-[#8299A8]">答案：{answerText(q)}</span></li>
                                ))}
                            </ol>
                        </div>
                    ))}
                </div>
            )}
        </div>
    );
}

// ---------------- 修改已發布、還沒開始的作業 ----------------
// 後端（records/publish_assignment）同一個 id 再發一次＝修改；作業開始後後端會拒絕，避免學生寫到一半題目被換掉
export function HomeworkEdit({ student, assignment, onSaved, onCancel }) {
    const [title, setTitle] = useState(assignment.title || '');
    const [start, setStart] = useState(assignment.start);
    const [end, setEnd] = useState(assignment.end);
    const [qs, setQs] = useState(() => assignment.questions.map(cleanQuestion));
    const [plans, setPlans] = useState(() => assignment.plans || []);
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState(null);
    const checks = useMemo(() => checkQuestions(qs, true, assignment.focus), [qs, assignment.focus]);

    const setQ = (i, patch) => setQs(list => list.map((q, k) => (k === i ? { ...q, ...patch } : q)));
    const removeQ = (i) => { setQs(list => list.filter((_, k) => k !== i)); setPlans(list => list.filter((_, k) => k !== i)); };
    const setPlan = (i, patch) => setPlans(list => list.map((p, k) => (k === i ? { ...p, ...patch } : p)));

    const save = async () => {
        setError(null);
        const problems = [];
        if (assignment.start <= Date.now()) problems.push('這份作業已經開始，不能再修改。');
        if (!(end > start)) problems.push('結束時間要晚於開始時間。');
        if (end <= Date.now()) problems.push('結束時間已經過了。');
        problems.push(...checks.blocks);
        const missing = plans.map((p, i) => (!p?.remind || !p?.guide || !p?.check ? i + 1 : 0)).filter(Boolean);
        if (missing.length) problems.push(`第 ${missing.join('、')} 題的教學方式還有欄位沒填。`);
        if (problems.length) return setError({ message: problems.join(' ') });
        setSaving(true);
        try {
            const a = await saveAssignment({ ...assignment, title: title.trim() || assignment.title, start, end, questions: qs, plans, editedAt: Date.now() });
            onSaved(a);
        } catch (e) { setError({ message: `儲存失敗：${friendlyError(e)}` }); }
        finally { setSaving(false); }
    };

    return (
        <div className="space-y-3">
            <Section n={1} title="作業名稱和開放時間" done={end > start}>
                <label className="block text-xs font-sans text-[#8299A8] mb-2">作業名稱
                    <input className={input} value={title} onChange={e => setTitle(e.target.value)} />
                </label>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    <label className="text-xs font-sans text-[#8299A8]">開始
                        <input type="datetime-local" className={input} value={toLocalInput(start)} onChange={e => setStart(new Date(e.target.value).getTime())} />
                    </label>
                    <label className="text-xs font-sans text-[#8299A8]">結束
                        <input type="datetime-local" className={input} value={toLocalInput(end)} onChange={e => setEnd(new Date(e.target.value).getTime())} />
                    </label>
                </div>
            </Section>

            <Section n={2} title="題目" done={qs.length > 0 && !checks.blocks.length} hint={`共 ${qs.length} 題`}>
                <div className="space-y-3">
                    {qs.map((q, i) => <QuestionEditor key={i} q={q} i={i} onChange={p => setQ(i, p)} onDelete={() => removeQ(i)}
                        src={sourceOf(q, assignment.material, null)} />)}
                    {[...checks.blocks, ...checks.warns].length > 0 && (
                        <CheckList blocks={checks.blocks} warns={checks.warns} />
                    )}
                </div>
            </Section>

            <Section n={3} title="學生寫錯時，星星助教怎麼教" done={plans.length === qs.length} hint="改了題目的話，記得一起看這裡">
                <div className="space-y-3">
                    {plans.map((p, i) => (
                        <div key={i} className="rounded-lg border border-[#E8E6E1] p-3 space-y-2">
                            <div className="text-sm font-sans"><b className="text-[#5D5963]">第 {i + 1} 題</b> <span className="text-[#8299A8]">{qs[i]?.q}（答案：{qs[i] ? answerText(qs[i]) : ''}）</span></div>
                            {[['remind', '先提醒的重點', 2], ['guide', '引導方式', 3], ['check', '確認學會的問題', 1]].map(([k, label, rows]) => (
                                <label key={k} className="block text-xs font-sans text-[#8299A8]">{label}
                                    <textarea rows={rows} className={input} value={p?.[k] || ''} onChange={e => setPlan(i, { [k]: e.target.value })} />
                                </label>
                            ))}
                        </div>
                    ))}
                </div>
            </Section>

            <ErrorBox error={error} />
            <div className="flex flex-wrap items-center justify-end gap-2">
                <Btn variant="ghost" onClick={onCancel} disabled={saving}>取消</Btn>
                <Btn onClick={save} disabled={saving}>{saving ? <Loader className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}儲存修改</Btn>
            </div>
            <p className="text-xs font-sans text-[#B3B0A6] text-right">作業開始（{fmtMs(assignment.start)}）之前都可以改；開始後學生在寫，就不能改了。</p>
        </div>
    );
}

// ---------------- 這位學生的發布紀錄 ----------------
// ---- 發布紀錄＋學生交卷狀況 ----
export function HomeworkHistory({ student, onEdit }) {
    const { list, loading, error } = useAssignments(student.id);
    const [open, setOpen] = useState(null);
    const [delError, setDelError] = useState(null);
    const [viewing, setViewing] = useState(null); // 「查看成效」打開的那份作業
    const now = Date.now();
    const remove = async (a) => {
        if (!(await confirmDialog(`刪除「${a.title}」？`, { detail: '還沒開始，學生不會看到。' }))) return;
        setDelError(null);
        try { await deleteAssignment(a.id); } catch (e) { setDelError(e); }
    };

    if (loading && !list.length) return <div className="flex items-center justify-center gap-2 text-sm font-sans text-[#8299A8] py-10"><Loader className="w-4 h-4 animate-spin" />讀取發布紀錄…</div>;
    if (error && !list.length) return <ErrorBox error={error} />;
    if (!list.length) return <div className="text-sm font-sans text-[#B3B0A6] py-10 text-center">還沒有發布過作業給 {student.name}</div>;
    return (
        <div className="space-y-2">
            <ErrorBox error={delError} />
            {viewing && submissionOf(viewing.id) && (
                <HomeworkReport assignment={viewing} submission={submissionOf(viewing.id)} studentName={student.name} onClose={() => setViewing(null)} />
            )}
            {list.map(a => {
                const st = statusOf(a, now), sub = submissionOf(a.id), expanded = open === a.id;
                return (
                    <div key={a.id} className="rounded-xl border border-[#E8E6E1] bg-white">
                        <div className="flex items-center">
                        <button onClick={() => setOpen(expanded ? null : a.id)} className="flex-1 min-w-0 flex items-center gap-3 p-3 text-left" aria-expanded={expanded}>
                            <span className="flex-1 min-w-0">
                                <span className="block text-sm font-sans font-medium text-[#5D5963] truncate">{a.subject}｜{a.title}</span>
                                <span className="block text-xs font-sans text-[#8299A8]">
                                    {fmtMs(a.start)} – {fmtMs(a.end)}・{a.questions.length} 題
                                    {sub ? `・答對 ${sub.score} / ${sub.results.length}${sub.done ? '・已完成' : '・複習錯題中'}` : st !== 'upcoming' ? '・還沒寫' : ''}
                                </span>
                            </span>
                            <span className={`text-[12.5px] font-sans rounded-full px-2 py-0.5 flex-shrink-0 ${STATUS[st][1]}`}>{STATUS[st][0]}</span>
                            {expanded ? <ChevronUp className="w-4 h-4 text-[#B3B0A6]" /> : <ChevronDown className="w-4 h-4 text-[#B3B0A6]" />}
                        </button>
                        {/* 學生寫完、和助教複習完（已完成）才能看成效分析 */}
                        {sub?.done && (
                            <button onClick={() => setViewing(a)} className="mr-3 flex-shrink-0 text-xs font-sans px-2.5 py-1 rounded-lg border border-[#8299A8] text-[#8299A8] hover:bg-[#8299A8] hover:text-white">
                                查看成效
                            </button>
                        )}
                        </div>
                        {expanded && (
                            <div className="border-t border-[#F4F4F1] p-3 space-y-2 text-sm font-sans">
                                <div className="text-xs text-[#8299A8] flex flex-wrap gap-x-3">
                                    <span className="flex items-center gap-1">{a.materialId ? <Cloud className="w-3 h-3" /> : <BookOpen className="w-3 h-3" />}教材：{a.fileName}</span>
                                    <span>教學重點：{a.focus || '（沒有寫）'}</span>
                                </div>
                                <ol className="list-decimal pl-5 space-y-1.5">
                                    {a.questions.map((q, i) => {
                                        const r = sub?.results?.[i];
                                        return (
                                            <li key={i} className="text-[#5D5963]">
                                                {q.q}
                                                <div className="text-xs text-[#8299A8]">答案：{answerText(q)}{r && <span className={r.correct ? 'text-[#5E8A62]' : 'text-[#BA8781]'}>　{student.name}：{r.given || '（沒寫）'} {r.correct ? '✓' : '✗'}</span>}</div>
                                            </li>
                                        );
                                    })}
                                </ol>
                                {st === 'upcoming' && (
                                    <div className="flex justify-end gap-4">
                                        {onEdit && <button onClick={() => onEdit(a)}
                                                className="flex items-center gap-1 text-xs text-[#8299A8] hover:underline"><Pencil className="w-3.5 h-3.5" />編輯這份作業</button>}
                                        <button onClick={() => remove(a)}
                                                className="flex items-center gap-1 text-xs text-[#BA8781] hover:underline"><Trash2 className="w-3.5 h-3.5" />刪除這份作業</button>
                                    </div>
                                )}
                            </div>
                        )}
                    </div>
                );
            })}
        </div>
    );
}
