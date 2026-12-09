// ======================================================================
// 檔案：teatime-frontend/src/views/teacher/ClassPrepDialog.jsx
// 這是什麼：上課前「備課」，照家教老師的習慣只做兩件事：
//   1. 寫這堂課的教學重點（一條一條）：上課時在視訊畫面右邊打勾，下課後用打勾的出課後複習、寫家長回報。
//   2. 選這堂課的考卷（只列這一科的「考卷」：自己的、題庫存的、其他 AI 出的）和自己的詳解版。
//      考卷是題庫存的就直接帶入答案卡；PDF 由程式自動找大題、題號、答案（不用 AI），老師再改一改就好。
//      上課時按「隨堂練習」就能發題。
// ======================================================================
import { useEffect, useMemo, useState } from 'react';
import { X, Upload, Wand2, Plus, Trash2, Loader, Star, FileText, KeyRound, ListChecks } from 'lucide-react';
import { callTool } from '../../mcp/client.js';
import { MaterialService } from '../../../services/api.js';
import { openDoc, canShowAsPages } from '../../classroom/doc.js';
import { detectAnswerCard } from '../../classroom/answerKey.js';
import { Btn, ErrorBox, Loading, ToolBadge } from './ui.jsx';
import { coreSubject } from '../../subjects.js';

const TYPES = { choice: '選擇', fill: '填充', manual: '老師批改' };
const input = 'border border-[#E8E6E1] rounded-md px-2 py-1 text-sm font-sans text-[#5D5963] bg-white focus:outline-none focus:border-[#8299A8]';
const countItems = (secs) => secs.reduce((n, s) => n + s.items.length, 0);
const MAX_ITEMS = 300;          // 後端一堂課最多存 300 題
// 題庫題本（一份 PDF 好幾個單元、幾百題）不要整份塞進答案卡，先讓老師勾這堂課要用的單元
const isBankLike = (secs) => secs.length > 8 || countItems(secs) > 60;

// 答案卡的狀況：幾題有答案、幾題沒找到答案、幾題要老師批改
function answerStats(secs) {
    let withAns = 0, missing = 0, manual = 0;
    for (const s of secs) for (const i of s.items) {
        if (i.type === 'manual') manual++;
        else if (String(i.answer || '').trim()) withAns++;
        else missing++;
    }
    return { withAns, missing, manual };
}
function statsText(secs) {
    const { withAns, missing, manual } = answerStats(secs);
    const parts = [];
    if (withAns) parts.push(`${withAns} 題有答案`);
    if (missing) parts.push(`${missing} 題沒找到答案（請補上，或把那個大題改成「老師批改」）`);
    if (manual) parts.push(`${manual} 題是老師批改（上課時你按對／錯）`);
    const tail = !missing && withAns ? '請快速看一下有沒有錯。' : '';
    return parts.join('，') + '。' + tail;
}

// 勾了哪些大題（bank.picked）→ 照原本順序的大題
const bankChosen = (bank) => [...(bank?.picked || [])].sort((a, b) => a - b).map(i => bank.found[i]);

// 題庫題本：依單元分組，讓老師勾這堂課要用的大題。
// 勾的狀態存在 bank.picked（上一層），老師勾完直接按「儲存備課」也會自動放進答案卡，不會白勾
function BankPicker({ bank, onChange, onPick, onCancel }) {
    const picked = bank.picked || new Set();
    const groups = useMemo(() => {
        const g = [];
        bank.found.forEach((sec, i) => {
            const name = sec.unit || '其他';
            let cur = g[g.length - 1];
            if (!cur || cur.name !== name) { cur = { name, idx: [] }; g.push(cur); }
            cur.idx.push(i);
        });
        return g;
    }, [bank.found]);
    const toggle = (idx, on) => { const next = new Set(picked); idx.forEach(i => (on ? next.add(i) : next.delete(i))); onChange(next); };
    const chosen = bankChosen(bank);
    const total = countItems(chosen);
    const pagesOf = (idx) => {
        const a = Math.min(...idx.map(i => bank.found[i].pages?.[0] || 0)), b = Math.max(...idx.map(i => bank.found[i].pages?.[1] || 0));
        return a ? (a === b ? `第 ${a} 頁` : `第 ${a}–${b} 頁`) : '';
    };
    return (
        <div className="rounded-lg border border-[#8299A8]/50 bg-white p-3 space-y-2">
            <div className="text-sm font-sans text-[#5D5963]">
                「{bank.filename}」像是題庫題本：找到 <b>{groups.length}</b> 個單元、{bank.found.length} 個大題、{countItems(bank.found)} 題。
                勾這堂課要用的大題（勾完可以先按「放進答案卡」檢查答案，或直接按下面的「儲存備課」）。
            </div>
            <div className="max-h-72 overflow-y-auto space-y-2 pr-1">
                {groups.map(g => {
                    const all = g.idx.every(i => picked.has(i)), some = g.idx.some(i => picked.has(i));
                    return (
                        <div key={g.name + g.idx[0]} className="rounded-md border border-[#E8E6E1] bg-[#F9F9F7]">
                            <label className="flex items-center gap-2 px-2.5 py-1.5 text-sm font-sans font-medium text-[#5D5963] cursor-pointer">
                                <input type="checkbox" checked={all} ref={el => { if (el) el.indeterminate = some && !all; }} onChange={e => toggle(g.idx, e.target.checked)} />
                                <span className="flex-1 min-w-0 truncate">{g.name}</span>
                                <span className="text-xs font-normal text-[#8299A8] flex-shrink-0">{pagesOf(g.idx)}・{g.idx.reduce((n, i) => n + bank.found[i].items.length, 0)} 題</span>
                            </label>
                            <div className="px-2.5 pb-1.5 pl-8 grid gap-x-4 gap-y-0.5 sm:grid-cols-2">
                                {g.idx.map(i => {
                                    const sec = bank.found[i], st = answerStats([sec]);
                                    return (
                                        <label key={i} className="flex items-center gap-1.5 text-xs font-sans text-[#5D5963] cursor-pointer min-w-0">
                                            <input type="checkbox" checked={picked.has(i)} onChange={e => toggle([i], e.target.checked)} />
                                            <span className="truncate">{sec.name.replace(`${g.name}・`, '') || sec.name}</span>
                                            <span className="text-[#B3B0A6] flex-shrink-0">{sec.items.length} 題・{TYPES[sec.items[0]?.type] || ''}{st.missing ? `・${st.missing} 題缺答案` : ''}</span>
                                        </label>
                                    );
                                })}
                            </div>
                        </div>
                    );
                })}
            </div>
            <div className="flex flex-wrap items-center gap-2">
                <span className={`text-xs font-sans ${total > MAX_ITEMS ? 'text-[#BA8781]' : 'text-[#8299A8]'}`}>
                    已勾 {chosen.length} 個大題、{total} 題{total > MAX_ITEMS ? `（一堂課最多 ${MAX_ITEMS} 題，請少勾一些）` : ''}
                </span>
                <span className="flex-1" />
                <Btn variant="ghost" className="!py-1 text-xs" onClick={onCancel}>不用了</Btn>
                <Btn className="!py-1 text-xs" disabled={!chosen.length || total > MAX_ITEMS} onClick={() => onPick(chosen)}>放進答案卡</Btn>
            </div>
        </div>
    );
}

// 讀教材檔案的文字（PDF 才有）
async function readTextPages(material) {
    const f = await MaterialService.getMaterialFile(material.id, material);
    if (!f) throw new Error(`「${material.filename}」沒有原始檔，請重新上傳 PDF`);
    const doc = await openDoc(f.blob, f.mimeType, f.filename || material.filename);
    if (!doc) throw new Error('這個檔案不是 PDF 或圖片');
    try { return await doc.textPages(); } finally { doc.close(); }
}

// 選一份考卷（從教材庫的「考卷」選，或從電腦上傳成考卷）。options 已經只剩這一科的考卷
function MaterialPick({ icon: Icon, label, hint, value, onChange, options, onUploaded, subject }) {
    const [busy, setBusy] = useState(false);
    const [err, setErr] = useState(null);
    const upload = async (file) => {
        if (!file) return;
        if (!canShowAsPages(file.type, file.name)) { setErr(new Error('請選 PDF 或圖片檔')); return; }
        setBusy(true); setErr(null);
        try { const m = await MaterialService.uploadMaterial(file, subject || '', '', 'exam'); onUploaded(m); onChange(m.id, m); }
        catch (e) { setErr(e); } finally { setBusy(false); }
    };
    return (
        <div className="space-y-1">
            <div className="flex items-center gap-1.5 text-sm font-medium text-[#5D5963]"><Icon className="w-4 h-4 text-[#8299A8]" />{label}</div>
            <div className="text-xs font-sans text-[#8299A8]">{hint}</div>
            <div className="flex gap-2">
                <select className={`${input} flex-1 min-w-0`} value={value || ''} onChange={e => onChange(e.target.value || null)}>
                    <option value="">（不用）</option>
                    {options.map(m => <option key={m.id} value={m.id}>{m.filename}{m.answerKey?.length ? '（附答案）' : ''}</option>)}
                </select>
                <label title="從電腦上傳（會放進教材庫的考卷）" className={`flex-shrink-0 whitespace-nowrap inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-[#B3B0A6] text-xs font-sans text-[#5D5963] bg-white cursor-pointer hover:bg-[#F4F4F1] ${busy ? 'opacity-50 pointer-events-none' : ''}`}>
                    {busy ? <Loader className="w-3.5 h-3.5 animate-spin" /> : <Upload className="w-3.5 h-3.5" />}上傳
                    <input type="file" className="hidden" accept=".pdf,image/*" onChange={e => { upload(e.target.files?.[0]); e.target.value = ''; }} />
                </label>
            </div>
            <ErrorBox error={err} />
        </div>
    );
}

// 教學重點清單：一條一條寫，上課時打勾（這裡也可以先勾掉不用講的）
function PointsEditor({ points, onChange }) {
    const [draft, setDraft] = useState('');
    const add = () => {
        // 用「；」隔開可以一次加好幾個
        const lines = draft.split(/[；;]+/).map(t => t.trim()).filter(Boolean);
        if (!lines.length) return;
        onChange([...points, ...lines.map(text => ({ text, done: false }))].slice(0, 30));
        setDraft('');
    };
    return (
        <div className="space-y-1.5">
            {points.map((p, i) => (
                <div key={i} className="flex items-center gap-2 rounded-lg border border-[#E8E6E1] bg-white px-2.5 py-1.5">
                    <span className="w-5 text-xs font-mono text-[#B3B0A6] text-right flex-shrink-0">{i + 1}.</span>
                    <input className="flex-1 min-w-0 text-sm font-sans text-[#5D5963] bg-transparent focus:outline-none" value={p.text}
                        onChange={e => onChange(points.map((x, j) => j === i ? { ...x, text: e.target.value } : x))} />
                    <button type="button" title="刪掉這個重點" onClick={() => onChange(points.filter((_, j) => j !== i))}
                        className="text-[#B3B0A6] hover:text-[#BA8781] flex-shrink-0"><X className="w-4 h-4" /></button>
                </div>
            ))}
            <div className="flex gap-2">
                <input className={`${input} flex-1 min-w-0 !py-1.5`} value={draft} onChange={e => setDraft(e.target.value)}
                    placeholder={points.length ? '再加一個重點，按 Enter' : '例如：移項法則、去括號、應用題列式（按 Enter 加一條）'}
                    onKeyDown={e => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) { e.preventDefault(); add(); } }} />
                <Btn variant="ghost" className="!py-1 text-xs" onClick={add} disabled={!draft.trim()}><Plus className="w-3.5 h-3.5" />加入</Btn>
            </div>
        </div>
    );
}

// 一題：題號＋答案（選擇題點 A～E；填充題打字，可以用「/」寫好幾個可以的答案；老師批改的題目答案只是給老師參考）
function ItemCell({ it, onChange, onDelete }) {
    return (
        <div className="flex items-center gap-1 rounded-md border border-[#E8E6E1] bg-white pl-1.5 pr-1 py-1">
            <span className="text-xs font-mono text-[#8299A8] min-w-[1.5rem] text-right flex-shrink-0">{it.n}.</span>
            {it.type === 'choice' ? (
                <span className="flex gap-0.5">
                    {'ABCDE'.split('').map(L => (
                        <button key={L} type="button" onClick={() => onChange({ ...it, answer: it.answer === L ? '' : L })}
                            className={`w-6 h-6 rounded text-xs font-sans ${it.answer === L ? 'bg-[#8299A8] text-white' : 'text-[#5D5963] hover:bg-[#F4F4F1]'}`}>{L}</button>
                    ))}
                </span>
            ) : (
                <input className="min-w-0 flex-1 text-sm font-sans text-[#5D5963] px-1 py-0.5 rounded focus:outline-none focus:bg-[#F4F4F1]"
                    placeholder={it.type === 'fill' ? '答案' : '參考答案（可不填）'} value={it.answer} onChange={e => onChange({ ...it, answer: e.target.value })} />
            )}
            <button type="button" title="刪掉這題" onClick={onDelete} className="text-[#B3B0A6] hover:text-[#BA8781] flex-shrink-0"><X className="w-3.5 h-3.5" /></button>
        </div>
    );
}

function SectionEditor({ sec, onChange, onDelete }) {
    const setItems = (items) => onChange({ ...sec, items });
    const type = sec.items[0]?.type || 'choice';
    const missing = sec.items.filter(i => i.type !== 'manual' && !String(i.answer).trim()).length;
    const addOne = () => {
        // 題號可能是「3(2)」（題組的小題），用前面的數字算
        const n = String(Math.max(0, ...sec.items.map(i => parseInt(i.n, 10) || 0)) + 1);
        setItems([...sec.items, { n, type, answer: '', pos: null }]);
    };
    return (
        <div className="rounded-lg border border-[#E8E6E1] bg-[#F9F9F7] p-3 space-y-2">
            <div className="flex flex-wrap items-center gap-2">
                <input className={`${input} flex-1 min-w-[12rem] max-w-sm font-medium`} title={sec.name} aria-label="大題名稱" value={sec.name} onChange={e => onChange({ ...sec, name: e.target.value })} />
                <select className={input} value={type} title="這一大題的題型"
                    onChange={e => setItems(sec.items.map(i => ({ ...i, type: e.target.value, answer: e.target.value === 'choice' && !/^[A-E]$/.test(i.answer) ? '' : i.answer })))}>
                    {Object.entries(TYPES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                </select>
                <span className="text-xs font-sans text-[#8299A8]">{sec.items.length} 題{missing ? `・${missing} 題還沒有答案` : ''}</span>
                <button type="button" onClick={addOne} className="ml-auto inline-flex items-center gap-1 text-xs font-sans text-[#8299A8] hover:text-[#5D5963]"><Plus className="w-3.5 h-3.5" />加一題</button>
                <button type="button" onClick={onDelete} className="inline-flex items-center gap-1 text-xs font-sans text-[#B3B0A6] hover:text-[#BA8781]"><Trash2 className="w-3.5 h-3.5" />刪掉這大題</button>
            </div>
            {type === 'manual' && <div className="text-xs font-sans text-[#8299A8]">學生寫的答案會傳給你，上課時你按「對／錯」。</div>}
            <div className="grid gap-1.5" style={{ gridTemplateColumns: `repeat(auto-fill, minmax(${type === 'choice' ? 180 : 150}px, 1fr))` }}>
                {sec.items.map((it, i) => (
                    <ItemCell key={i} it={it}
                        onChange={(v) => setItems(sec.items.map((x, j) => j === i ? v : x))}
                        onDelete={() => setItems(sec.items.filter((_, j) => j !== i))} />
                ))}
            </div>
        </div>
    );
}

export default function ClassPrepDialog({ cls, onClose, onSaved }) {
    const [loaded, setLoaded] = useState(null);   // { prep, results }
    const [loadErr, setLoadErr] = useState(null);
    const [materials, setMaterials] = useState([]);
    const [title, setTitle] = useState('');
    const [examId, setExamId] = useState(null);
    const [keyId, setKeyId] = useState(null);
    const [posId, setPosId] = useState(null);     // 題目位置是在哪一份 PDF 上找到的
    const [sections, setSections] = useState([]);
    const [options, setOptions] = useState({ star: true, instantCheck: false });
    const [range, setRange] = useState({ from: 1, to: '' });
    const [detecting, setDetecting] = useState(false);
    const [detectMsg, setDetectMsg] = useState(null);
    const [bank, setBank] = useState(null);       // 題庫題本：{ filename, srcId, found }，等老師勾單元
    const [saving, setSaving] = useState(false);
    const [err, setErr] = useState(null);
    const [newSec, setNewSec] = useState({ name: '', count: 10, type: 'choice' });
    const [points, setPoints] = useState([]);

    useEffect(() => {
        MaterialService.listMaterials().then(setMaterials).catch(() => setMaterials([]));
        callTool('calendar', 'get_class_prep', { class_id: cls.id }).then(r => {
            setLoaded(r);
            const p = r.prep;
            setTitle(p?.title || cls.title || cls.subject || '');
            setPoints(p?.points || []);
            setExamId(p?.examMaterialId || null);
            setKeyId(p?.keyMaterialId || null);
            setPosId(p?.posMaterialId || null);
            setSections(p?.sections || []);
            setOptions(p?.options || { star: true, instantCheck: false });
        }).catch(setLoadErr);
    }, [cls.id, cls.materialId, cls.subject, cls.title]);

    const byId = useMemo(() => Object.fromEntries(materials.map(m => [m.id, m])), [materials]);
    // 只列這一科的考卷（上國文課就不用看到其他科、也不用看到課本講義）；已經選的那份一定留著
    const subj = coreSubject(cls.subject);
    const papers = materials.filter(m => (m.kind === 'exam' && (!subj || coreSubject(m.subject) === subj)
        && (m.hasFile || m.source === 'drive' || m.answerKey?.length)) || m.id === examId || m.id === keyId);

    // 自動找題目：有詳解版就讀詳解版（答案在上面），沒有就讀考卷（只找得到題號）
    //   material：剛上傳的檔案還沒進 materials（state 下一次才更新），直接把它傳進來
    const detect = async (srcId = keyId || examId, { auto = false, material = null } = {}) => {
        const m = material || byId[srcId];
        if (!m) { if (!auto) setDetectMsg({ bad: true, text: '先選考卷或詳解版' }); return; }
        if (!auto && sections.length && !window.confirm('自動找題目會換掉現在的答案卡，確定嗎？')) return;
        setDetecting(true); setDetectMsg(null); setBank(null);
        try {
            const pages = await readTextPages(m);
            if (!pages.some(p => p.segs.length)) {
                setDetectMsg({ bad: true, text: '這份檔案讀不到文字（可能是掃描的圖片），請用下面「新增大題」自己建答案卡。' });
                return;
            }
            const from = Math.max(1, Number(range.from) || 1), to = Math.min(pages.length, Number(range.to) || pages.length);
            const found = detectAnswerCard(pages, { from, to });
            if (!found.length) {
                setDetectMsg({ bad: true, text: `第 ${from}–${to} 頁沒找到「1.」「2.」這樣的題號。如果題號在別頁，請改「只看第幾頁到第幾頁」再找一次；不然請用下面「自己新增一個大題」建答案卡。` });
                return;
            }
            // 題庫題本：幾百題、好幾個單元，先讓老師勾要用的（整份放進去會超過一堂課 300 題的上限，也太多了）
            if (isBankLike(found)) {
                setBank({ filename: m.filename, srcId, found, picked: new Set() });
                return;
            }
            setSections(found);
            setPosId(srcId);
            setDetectMsg({
                text: `從「${m.filename}」第 ${from}–${to} 頁找到 ${found.length} 個大題、${countItems(found)} 題：${statsText(found)}` +
                    (pages.length > 3 && to - from + 1 === pages.length ? `（這份有 ${pages.length} 頁，如果是好幾課的卷子印在一起，可以填頁數範圍再找一次）` : ''),
            });
        } catch (e) { setDetectMsg({ bad: true, text: `讀不到這份檔案的文字：${e.message}。可以用下面「新增大題」自己建答案卡。` }); }
        finally { setDetecting(false); }
    };
    // 答案卡還沒東西、或只有題號沒有答案（例如先選了考卷）時，選好教材就直接幫忙找，不用再按一次
    const noAnswersYet = !sections.length || sections.every(s => s.items.every(i => !String(i.answer || '').trim()));
    const pickExam = (id, uploaded = null) => {
        setExamId(id);
        const m = id && (uploaded || byId[id]);
        if (m?.answerKey?.length && noAnswersYet) { // 題庫存的考卷：答案已經有了，直接帶入
            setSections(JSON.parse(JSON.stringify(m.answerKey))); setPosId(null);
            setDetectMsg({ text: `「${m.filename}」是從題庫存的，${countItems(m.answerKey)} 題的答案已經帶入。` });
            return;
        }
        if (id && !keyId && noAnswersYet) detect(id, { auto: true, material: m });
    };
    const pickKey = (id, uploaded = null) => { setKeyId(id); if (id && noAnswersYet) detect(id, { auto: true, material: uploaded }); };

    const addSection = () => {
        const count = Math.max(1, Math.min(100, Number(newSec.count) || 1));
        setSections([...sections, {
            name: newSec.name.trim() || `${'一二三四五六七八九十'[sections.length] || sections.length + 1}、${TYPES[newSec.type]}題`,
            items: Array.from({ length: count }, (_, i) => ({ n: String(i + 1), type: newSec.type, answer: '', pos: null })),
        }]);
        setNewSec({ name: '', count: 10, type: newSec.type });
    };

    const save = async () => {
        setErr(null);
        // 題庫題本勾了單元、還沒按「放進答案卡」：勾的就是這堂課要用的，直接放進去（以前會被丟掉，進教室才發現沒備課）
        let secs = sections, pos = posId;
        if (bank) {
            const chosen = bankChosen(bank);
            if (chosen.length) {
                if (countItems(chosen) > MAX_ITEMS) { setErr(new Error(`勾了 ${countItems(chosen)} 題，一堂課最多 ${MAX_ITEMS} 題：請少勾一些大題再儲存。`)); return; }
                secs = JSON.parse(JSON.stringify(chosen)); pos = bank.srcId;
            } else if (!sections.length) {
                setErr(new Error('題庫題本還沒勾大題：勾這堂課要用的大題再儲存；這堂課不做隨堂練習的話，按題本下面的「不用了」。'));
                return;
            }
        }
        setSaving(true);
        try {
            const r = await callTool('calendar', 'save_class_prep', {
                class_id: cls.id,
                prep: { title, points: points.filter(p => p.text.trim()), examMaterialId: examId, keyMaterialId: keyId, posMaterialId: pos, sections: secs.filter(s => s.items.length), options },
            });
            onSaved?.(r.prep);
            onClose();
        } catch (e) { setErr(e); } finally { setSaving(false); }
    };

    const pickFromBank = (chosen) => {
        setSections(JSON.parse(JSON.stringify(chosen)));
        setPosId(bank.srcId);
        setDetectMsg({ text: `從「${bank.filename}」放進 ${chosen.length} 個大題、${countItems(chosen)} 題：${statsText(chosen)}` });
        setBank(null);
    };
    const total = countItems(sections);

    const results = loaded?.results;
    return (
        <div className="fixed inset-0 z-50 bg-black/30 flex items-center justify-center p-3" onClick={onClose}>
            <div className="morandi-card w-full max-w-3xl max-h-[92vh] flex flex-col shadow-xl" onClick={e => e.stopPropagation()}>
                <div className="flex items-start justify-between px-5 pt-4 pb-3 border-b border-[#E8E6E1]">
                    <div>
                        <div className="font-bold text-[#5D5963]">備課</div>
                        <div className="text-xs font-sans text-[#8299A8] mt-0.5">{[cls.studentName, cls.subject, cls.title && cls.title !== cls.subject && cls.title].filter(Boolean).join('・')}</div>
                    </div>
                    <button onClick={onClose} className="text-[#B3B0A6] hover:text-[#5D5963]"><X className="w-5 h-5" /></button>
                </div>

                {loadErr ? <div className="p-5"><ErrorBox error={loadErr} /></div> : !loaded ? <div className="p-5"><Loading /></div> : (
                    <div className="flex-1 overflow-y-auto px-5 py-4 space-y-5">
                        {results && (
                            <div className="text-sm font-sans rounded-lg px-3 py-2 bg-[#9CB39E]/10 border border-[#9CB39E]/40 text-[#5D5963]">
                                上次隨堂練習：{results.graded} 題批改完，{results.score} 分{results.wrongKeys?.length ? `，錯：${results.wrongKeys.join('、')}` : ''}
                            </div>
                        )}
                        <section className="space-y-2">
                            <div className="flex items-center gap-1.5 font-medium text-[#5D5963]"><ListChecks className="w-4 h-4 text-[#8299A8]" />這堂課要教的重點</div>
                            <div className="text-xs font-sans text-[#8299A8]">上課時在視訊畫面右邊打勾（講了就勾）。下課後用打勾的重點出課後複習、寫家長回報。</div>
                            <PointsEditor points={points} onChange={setPoints} />
                        </section>
                        <section className="space-y-2">
                        <div className="font-medium text-[#5D5963]">這堂課的考卷 <span className="text-xs font-normal text-[#B3B0A6]">（可不選；只列{subj || '這一科'}的考卷）</span></div>
                        <div className="grid md:grid-cols-2 gap-4">
                            <MaterialPick icon={FileText} label="考卷（學生看的）" hint="上課時畫面上顯示這份，學生看著作答" subject={cls.subject}
                                value={examId} onChange={pickExam} options={papers} onUploaded={m => setMaterials(l => [m, ...l])} />
                            <MaterialPick icon={KeyRound} label="詳解版（只有你看得到）" hint="上課點題號會跳到那一題，學生看不到" subject={cls.subject}
                                value={keyId} onChange={pickKey} options={papers} onUploaded={m => setMaterials(l => [m, ...l])} />
                        </div>
                        {!papers.length && (
                            <div className="text-xs font-sans text-[#B3B0A6]">教材庫還沒有{subj || '這一科'}的考卷：按「上傳」，或到「個人題庫」把出好的題目按「存成考卷」。</div>
                        )}
                        {detectMsg && <div className={`text-sm font-sans ${detectMsg.bad ? 'text-[#BA8781]' : 'text-[#5D5963]'}`}>{detectMsg.text}</div>}
                        {bank && <BankPicker bank={bank} onChange={(picked) => setBank(b => ({ ...b, picked }))} onPick={pickFromBank} onCancel={() => setBank(null)} />}
                        </section>

                        {/* 答案卡（隨堂練習用）：選了考卷才出現 */}
                        {(examId || keyId || sections.length > 0) && (<>
                        <div className="rounded-lg border border-dashed border-[#B3B0A6] p-3 space-y-2">
                            <div className="flex flex-wrap items-center gap-2 text-sm font-sans text-[#5D5963]">
                                <Btn className="!py-1.5 text-xs" onClick={() => detect()} disabled={detecting || !(keyId || examId)}>
                                    {detecting ? <Loader className="w-3.5 h-3.5 animate-spin" /> : <Wand2 className="w-3.5 h-3.5" />}自動找題目和答案
                                </Btn>
                                <span>只看第</span>
                                <input className={`${input} w-14`} type="number" min="1" value={range.from} onChange={e => setRange({ ...range, from: e.target.value })} />
                                <span>到</span>
                                <input className={`${input} w-14`} type="number" min="1" placeholder="最後" value={range.to} onChange={e => setRange({ ...range, to: e.target.value })} />
                                <span>頁</span>
                            </div>
                            <div className="text-xs font-sans text-[#8299A8]">用程式讀{keyId ? '詳解版' : '考卷'}上的「一、選擇題」「（ C ）1.」這些字，不用 AI、不花額度；找錯的直接在下面改。</div>
                        </div>

                        <div className="space-y-3">
                            <div className="flex items-center gap-2">
                                <span className="font-medium text-[#5D5963]">隨堂練習的答案卡</span>
                                <span className={`text-xs font-sans ${total > MAX_ITEMS ? 'text-[#BA8781]' : 'text-[#8299A8]'}`}>
                                    {sections.length} 個大題、{total} 題{total > MAX_ITEMS ? `（一堂課最多 ${MAX_ITEMS} 題，請刪掉一些大題才能儲存）` : ''}
                                </span>
                                <span className="flex-1" />
                                {sections.length > 1 && (
                                    <button type="button" className="text-xs font-sans text-[#B3B0A6] hover:text-[#BA8781]"
                                        onClick={() => { if (window.confirm('清空整張答案卡？')) setSections([]); }}>清空</button>
                                )}
                                <label className="flex items-center gap-1.5 text-xs font-sans text-[#8299A8]">練習名稱
                                    <input className={`${input} w-48`} placeholder="例如：第 3 章隨堂練習" value={title} onChange={e => setTitle(e.target.value)} />
                                </label>
                            </div>
                            {sections.map((sec, i) => (
                                <SectionEditor key={i} sec={sec}
                                    onChange={(v) => setSections(sections.map((x, j) => j === i ? v : x))}
                                    onDelete={() => setSections(sections.filter((_, j) => j !== i))} />
                            ))}
                            {!sections.length && !detecting && (
                                <div className="text-xs font-sans text-[#B3B0A6]">還沒有答案卡：選好上面的考卷或詳解版會自動找；找不到的話，用下面自己建。</div>
                            )}
                            <div className="flex flex-wrap items-center gap-2 text-sm font-sans text-[#5D5963] rounded-lg bg-[#F9F9F7] px-3 py-2">
                                <span className="text-xs text-[#8299A8]">自己新增一個大題：</span>
                                <input className={`${input} w-16`} type="number" min="1" max="100" aria-label="題數" value={newSec.count} onChange={e => setNewSec({ ...newSec, count: e.target.value })} />
                                <span>題</span>
                                <select className={input} aria-label="題型" value={newSec.type} onChange={e => setNewSec({ ...newSec, type: e.target.value })}>
                                    {Object.entries(TYPES).map(([k, v]) => <option key={k} value={k}>{v}題</option>)}
                                </select>
                                <input className={`${input} w-36`} placeholder="名稱（可不填）" value={newSec.name} onChange={e => setNewSec({ ...newSec, name: e.target.value })} />
                                <Btn variant="ghost" className="!py-1 text-xs" onClick={addSection}><Plus className="w-3.5 h-3.5" />新增</Btn>
                            </div>
                        </div>

                        <div className="space-y-1.5">
                            <div className="font-medium text-[#5D5963]">上課時</div>
                            <label className="flex items-center gap-2 text-sm font-sans text-[#5D5963]">
                                <input type="checkbox" checked={options.star} onChange={e => setOptions({ ...options, star: e.target.checked })} />
                                <Star className="w-4 h-4 text-[#E0B85C]" />星星助教陪學生作答（加油、答對會開心）
                            </label>
                            <label className="flex items-center gap-2 text-sm font-sans text-[#5D5963]">
                                <input type="checkbox" checked={options.instantCheck} onChange={e => setOptions({ ...options, instantCheck: e.target.checked })} />
                                學生交出答案後馬上知道對不對（不勾：等你按「公布答案」）
                            </label>
                        </div>
                        </>)}
                    </div>
                )}

                <div className="flex items-center gap-2 px-5 py-3 border-t border-[#E8E6E1]">
                    <ToolBadge server="calendar" tool="save_class_prep" />
                    <span className="flex-1"><ErrorBox error={err} /></span>
                    <Btn variant="ghost" onClick={onClose}>取消</Btn>
                    <Btn onClick={save} disabled={saving || !loaded || total > MAX_ITEMS}>{saving ? '儲存中…' : '儲存備課'}</Btn>
                </div>
            </div>
        </div>
    );
}
