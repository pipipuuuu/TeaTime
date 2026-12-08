// ======================================================================
// 檔案：teatime-frontend/src/views/teacher/ClassPrepDialog.jsx
// 這是什麼：上課前「備課」：放考卷（學生看的）和自己的詳解版／教室版（只有老師看），
// 程式自動找出大題、題號、答案做成答案卡（不用 AI），老師再改一改就好。上課時按「隨堂練習」就能發題。
// ======================================================================
import { useEffect, useMemo, useState } from 'react';
import { X, Upload, Wand2, Plus, Trash2, Loader, Star, FileText, KeyRound } from 'lucide-react';
import { callTool } from '../../mcp/client.js';
import { MaterialService } from '../../../services/api.js';
import { openDoc, canShowAsPages } from '../../classroom/doc.js';
import { detectAnswerCard } from '../../classroom/answerKey.js';
import { Btn, ErrorBox, Loading, ToolBadge } from './ui.jsx';

const TYPES = { choice: '選擇', fill: '填充', manual: '老師批改' };
const input = 'border border-[#E8E6E1] rounded-md px-2 py-1 text-sm font-sans text-[#5D5963] bg-white focus:outline-none focus:border-[#8299A8]';
const countItems = (secs) => secs.reduce((n, s) => n + s.items.length, 0);

// 讀教材檔案的文字（PDF 才有）
async function readTextPages(material) {
    const f = await MaterialService.getMaterialFile(material.id, material);
    if (!f) throw new Error(`「${material.filename}」沒有原始檔，請重新上傳 PDF`);
    const doc = await openDoc(f.blob, f.mimeType, f.filename || material.filename);
    if (!doc) throw new Error('這個檔案不是 PDF 或圖片');
    try { return await doc.textPages(); } finally { doc.close(); }
}

// 選一份教材（從教材庫選，或從電腦上傳）
function MaterialPick({ icon: Icon, label, hint, value, onChange, materials, onUploaded, subject }) {
    const [busy, setBusy] = useState(false);
    const [err, setErr] = useState(null);
    // 只列有原始檔的（PDF／圖片才能一頁頁顯示、自動找題目）；這堂課科目的排前面
    const usable = materials.filter(m => m.hasFile || m.source === 'drive' || m.id === value)
        .map((m, i) => ({ m, i, same: subject && m.subject === subject ? 0 : 1 }))
        .sort((a, b) => a.same - b.same || a.i - b.i).map(x => x.m);
    const upload = async (file) => {
        if (!file) return;
        if (!canShowAsPages(file.type, file.name)) { setErr(new Error('請選 PDF 或圖片檔')); return; }
        setBusy(true); setErr(null);
        try { const m = await MaterialService.uploadMaterial(file, subject || ''); onUploaded(m); onChange(m.id); }
        catch (e) { setErr(e); } finally { setBusy(false); }
    };
    return (
        <div className="space-y-1">
            <div className="flex items-center gap-1.5 text-sm font-medium text-[#5D5963]"><Icon className="w-4 h-4 text-[#8299A8]" />{label}</div>
            <div className="text-xs font-sans text-[#8299A8]">{hint}</div>
            <div className="flex gap-2">
                <select className={`${input} flex-1 min-w-0`} value={value || ''} onChange={e => onChange(e.target.value || null)}>
                    <option value="">（不用）</option>
                    {usable.map(m => <option key={m.id} value={m.id}>{m.filename}{m.subject ? `（${m.subject}）` : ''}</option>)}
                </select>
                <label title="從電腦上傳" className={`flex-shrink-0 whitespace-nowrap inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-[#B3B0A6] text-xs font-sans text-[#5D5963] bg-white cursor-pointer hover:bg-[#F4F4F1] ${busy ? 'opacity-50 pointer-events-none' : ''}`}>
                    {busy ? <Loader className="w-3.5 h-3.5 animate-spin" /> : <Upload className="w-3.5 h-3.5" />}上傳
                    <input type="file" className="hidden" accept=".pdf,image/*" onChange={e => { upload(e.target.files?.[0]); e.target.value = ''; }} />
                </label>
            </div>
            <ErrorBox error={err} />
        </div>
    );
}

// 一題：題號＋答案（選擇題點 A～E；填充題打字，可以用「/」寫好幾個可以的答案；老師批改的題目答案只是給老師參考）
function ItemCell({ it, onChange, onDelete }) {
    return (
        <div className="flex items-center gap-1 rounded-md border border-[#E8E6E1] bg-white pl-1.5 pr-1 py-1">
            <span className="text-xs font-mono text-[#8299A8] w-6 text-right flex-shrink-0">{it.n}.</span>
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
        const n = String((Math.max(0, ...sec.items.map(i => Number(i.n) || 0)) || 0) + 1);
        setItems([...sec.items, { n, type, answer: '', pos: null }]);
    };
    return (
        <div className="rounded-lg border border-[#E8E6E1] bg-[#F9F9F7] p-3 space-y-2">
            <div className="flex flex-wrap items-center gap-2">
                <input className={`${input} w-40 font-medium`} value={sec.name} onChange={e => onChange({ ...sec, name: e.target.value })} />
                <select className={input} value={type} title="這一大題的題型"
                    onChange={e => setItems(sec.items.map(i => ({ ...i, type: e.target.value, answer: e.target.value === 'choice' && !/^[A-E]$/.test(i.answer) ? '' : i.answer })))}>
                    {Object.entries(TYPES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                </select>
                <span className="text-xs font-sans text-[#8299A8]">{sec.items.length} 題{missing ? `・${missing} 題還沒有答案` : ''}</span>
                <span className="flex-1" />
                <button type="button" onClick={addOne} className="inline-flex items-center gap-1 text-xs font-sans text-[#8299A8] hover:text-[#5D5963]"><Plus className="w-3.5 h-3.5" />加一題</button>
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
    const [saving, setSaving] = useState(false);
    const [err, setErr] = useState(null);
    const [newSec, setNewSec] = useState({ name: '', count: 10, type: 'choice' });

    useEffect(() => {
        MaterialService.listMaterials().then(setMaterials).catch(() => setMaterials([]));
        callTool('calendar', 'get_class_prep', { class_id: cls.id }).then(r => {
            setLoaded(r);
            const p = r.prep;
            setTitle(p?.title || cls.title || cls.subject || '');
            setExamId(p?.examMaterialId || cls.materialId || null);
            setKeyId(p?.keyMaterialId || null);
            setPosId(p?.posMaterialId || null);
            setSections(p?.sections || []);
            setOptions(p?.options || { star: true, instantCheck: false });
        }).catch(setLoadErr);
    }, [cls.id, cls.materialId, cls.subject, cls.title]);

    const byId = useMemo(() => Object.fromEntries(materials.map(m => [m.id, m])), [materials]);

    // 自動找題目：有詳解版就讀詳解版（答案在上面），沒有就讀考卷（只找得到題號）
    const detect = async (srcId = keyId || examId, { auto = false } = {}) => {
        const m = byId[srcId];
        if (!m) { if (!auto) setDetectMsg({ bad: true, text: '先選考卷或詳解版' }); return; }
        if (!auto && sections.length && !window.confirm('自動找題目會換掉現在的答案卡，確定嗎？')) return;
        setDetecting(true); setDetectMsg(null);
        try {
            const pages = await readTextPages(m);
            if (!pages.some(p => p.segs.length)) {
                setDetectMsg({ bad: true, text: '這份檔案讀不到文字（可能是掃描的圖片），請用下面「新增大題」自己建答案卡。' });
                return;
            }
            const from = Math.max(1, Number(range.from) || 1), to = Math.min(pages.length, Number(range.to) || pages.length);
            const found = detectAnswerCard(pages, { from, to });
            if (!found.length) { setDetectMsg({ bad: true, text: `第 ${from}–${to} 頁沒找到「1.」「2.」這樣的題號，請自己新增大題。` }); return; }
            setSections(found);
            setPosId(srcId);
            const n = countItems(found), noAns = found.reduce((k, s) => k + s.items.filter(i => i.type !== 'manual' && !i.answer).length, 0);
            setDetectMsg({
                text: `從「${m.filename}」第 ${from}–${to} 頁找到 ${found.length} 個大題、${n} 題。` +
                    (noAns ? `有 ${noAns} 題沒找到答案，請補上或改成「老師批改」。` : '答案都找到了，請快速看一下有沒有錯。') +
                    (pages.length > 3 && to - from + 1 === pages.length ? `（這份有 ${pages.length} 頁，如果是好幾課的卷子印在一起，請填頁數範圍再找一次）` : ''),
            });
        } catch (e) { setDetectMsg({ bad: true, text: `讀不到這份檔案的文字：${e.message}。可以用下面「新增大題」自己建答案卡。` }); }
        finally { setDetecting(false); }
    };
    // 答案卡還沒東西、或只有題號沒有答案（例如先選了考卷）時，選好教材就直接幫忙找，不用再按一次
    const noAnswersYet = !sections.length || sections.every(s => s.items.every(i => !String(i.answer || '').trim()));
    const pickExam = (id) => { setExamId(id); if (id && !keyId && noAnswersYet) detect(id, { auto: true }); };
    const pickKey = (id) => { setKeyId(id); if (id && noAnswersYet) detect(id, { auto: true }); };

    const addSection = () => {
        const count = Math.max(1, Math.min(100, Number(newSec.count) || 1));
        setSections([...sections, {
            name: newSec.name.trim() || `${'一二三四五六七八九十'[sections.length] || sections.length + 1}、${TYPES[newSec.type]}題`,
            items: Array.from({ length: count }, (_, i) => ({ n: String(i + 1), type: newSec.type, answer: '', pos: null })),
        }]);
        setNewSec({ name: '', count: 10, type: newSec.type });
    };

    const save = async () => {
        setSaving(true); setErr(null);
        try {
            const r = await callTool('calendar', 'save_class_prep', {
                class_id: cls.id,
                prep: { title, examMaterialId: examId, keyMaterialId: keyId, posMaterialId: posId, sections: sections.filter(s => s.items.length), options },
            });
            onSaved?.(r.prep);
            onClose();
        } catch (e) { setErr(e); } finally { setSaving(false); }
    };

    const results = loaded?.results;
    return (
        <div className="fixed inset-0 z-50 bg-black/30 flex items-center justify-center p-3" onClick={onClose}>
            <div className="morandi-card w-full max-w-4xl max-h-[92vh] flex flex-col shadow-xl" onClick={e => e.stopPropagation()}>
                <div className="flex items-start justify-between px-5 pt-4 pb-3 border-b border-[#E8E6E1]">
                    <div>
                        <div className="font-bold text-[#5D5963]">備課：隨堂練習</div>
                        <div className="text-xs font-sans text-[#8299A8] mt-0.5">{cls.studentName ? `${cls.studentName}・` : ''}{cls.subject}・{cls.title}</div>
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
                        <div className="grid md:grid-cols-2 gap-4">
                            <MaterialPick icon={FileText} label="考卷（學生看的）" hint="上課時畫面上顯示這份，學生看著作答" subject={cls.subject}
                                value={examId} onChange={pickExam} materials={materials} onUploaded={m => setMaterials(l => [m, ...l])} />
                            <MaterialPick icon={KeyRound} label="詳解版／教室版（只有你看得到）" hint="你自己的詳解，上課點題號會跳到那一題，學生看不到" subject={cls.subject}
                                value={keyId} onChange={pickKey} materials={materials} onUploaded={m => setMaterials(l => [m, ...l])} />
                        </div>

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
                            {detectMsg && <div className={`text-sm font-sans ${detectMsg.bad ? 'text-[#BA8781]' : 'text-[#5D5963]'}`}>{detectMsg.text}</div>}
                        </div>

                        <div className="space-y-3">
                            <div className="flex items-center gap-2">
                                <span className="font-medium text-[#5D5963]">答案卡</span>
                                <span className="text-xs font-sans text-[#8299A8]">{sections.length} 個大題、{countItems(sections)} 題</span>
                                <span className="flex-1" />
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
                    </div>
                )}

                <div className="flex items-center gap-2 px-5 py-3 border-t border-[#E8E6E1]">
                    <ToolBadge server="calendar" tool="save_class_prep" />
                    <span className="flex-1"><ErrorBox error={err} /></span>
                    <Btn variant="ghost" onClick={onClose}>取消</Btn>
                    <Btn onClick={save} disabled={saving || !loaded}>{saving ? '儲存中…' : '儲存備課'}</Btn>
                </div>
            </div>
        </div>
    );
}
