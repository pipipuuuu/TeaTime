// ======================================================================
// 檔案：teatime-frontend/components/CurriculumPicker.jsx
// 這是什麼：智能出題頁的「課本單元」：
//   1. CurriculumPicker：選科目 → 冊別 → 單元（康軒 115 學年，同一冊可以複選）
//   2. CurriculumScope：選好之後，設定畫面最上面那張卡片（每個單元的字數、課本原檔、命題範例、要不要參考試卷風格）
//   資料全部經過 MCP：library 的 list_curriculum、get_unit、get_exam_examples（src/mcp/client.js 的 callTool）
// 對應課程（PPT）：【第 6 週 P16】漸進揭露（先列冊別，選了才列單元）；【第 12 週 P3、P16】Retrieval 與來源追溯
// ======================================================================
import { useEffect, useMemo, useState } from 'react';
import {
    Check, CheckCircle, ChevronDown, ChevronUp, ExternalLink, Library, Loader, Play, Sparkles, XCircle,
} from 'lucide-react';
import { callTool } from '../src/mcp/client.js';
import { friendlyError } from '../src/errors.js';
import { SMART_EXAM_PRESET } from '../src/demoPresets.js';

// 一次最多選幾個單元：選太多，AI 只看得到每課一點點（課本內容合起來最多 8,000 字）
export const MAX_UNITS = 6;
const GRADES = ['國一', '國二', '國三'];
const SEMESTERS = [['上', '上學期'], ['下', '下學期']];

function Chip({ active, onClick, disabled, children }) {
    return (
        <button type="button" onClick={onClick} disabled={disabled}
            className={`text-sm px-3 py-1.5 rounded-full font-sans border transition-colors ${
                active ? 'bg-[#8299A8] text-white border-[#8299A8]'
                       : 'bg-white text-[#5D5963] border-[#B3B0A6] hover:border-[#8299A8]'
            } disabled:opacity-40 disabled:cursor-not-allowed disabled:hover:border-[#B3B0A6]`}>
            {children}
        </button>
    );
}

/** 選科目 → 年級 → 學期，自動列出那一冊的單元。initialUnits：上次選的單元（按「重新選單元」回來時保留）；
 *  第一次進來預設選 src/demoPresets.js 的 SMART_EXAM_PRESET（期末 demo：自然 國一上 第2、3章） */
export function CurriculumPicker({ initialUnits = [], onConfirm }) {
    const first = initialUnits[0];
    const preset = first ? null : SMART_EXAM_PRESET;
    const [catalog, setCatalog] = useState(null);
    const [error, setError] = useState('');
    const [subject, setSubject] = useState(first?.subject || preset?.subject || '數學');
    const [grade, setGrade] = useState(first?.grade || preset?.grade || '國一');
    const [semester, setSemester] = useState(first?.semester || preset?.semester || '上');
    const [unitsByBook, setUnitsByBook] = useState({});   // 「數學|國二|上」→ 單元清單（問過的冊別就不用再問）
    const [picked, setPicked] = useState(() => new Set(first ? initialUnits.map(u => u.unit_id) : (preset?.unitIds || [])));

    // 【漸進揭露】不帶參數：只回有哪些科目、哪幾冊
    useEffect(() => {
        callTool('library', 'list_curriculum', {})
            .then(setCatalog)
            .catch(e => setError(friendlyError(e, '課本目錄載入失敗，請重新整理頁面再試。')));
    }, []);

    const books = useMemo(() => (catalog?.books || []).filter(b => b.subject === subject), [catalog, subject]);
    const bookOf = (g, s) => books.find(b => b.grade === g && b.semester === s);
    // 這一科沒有選的那一冊（例如社會國三下還沒出版）：改用同年級的另一學期，再不行就用第一冊
    const current = bookOf(grade, semester) || books.find(b => b.grade === grade) || books[0] || null;
    const grades = GRADES.filter(g => books.some(b => b.grade === g));

    // 選了冊別才問那一冊的單元
    const bookId = current ? `${subject}|${current.grade}|${current.semester}` : '';
    const units = useMemo(() => unitsByBook[bookId] || [], [unitsByBook, bookId]);
    const loadingUnits = !!bookId && !(bookId in unitsByBook);
    useEffect(() => {
        if (!bookId || bookId in unitsByBook) return;
        const [s, grade, semester] = bookId.split('|');
        callTool('library', 'list_curriculum', { subject: s, grade, semester })
            .then(r => setUnitsByBook(p => ({ ...p, [bookId]: r.units || [] })))
            .catch(e => {
                setUnitsByBook(p => ({ ...p, [bookId]: [] }));
                setError(friendlyError(e, '單元載入失敗，請稍後再試。'));
            });
    }, [bookId, unitsByBook]);

    const groups = useMemo(() => {   // 社會分歷史、地理、公民
        const m = new Map();
        for (const u of units) {
            const k = u.part || '';
            if (!m.has(k)) m.set(k, []);
            m.get(k).push(u);
        }
        return [...m.entries()];
    }, [units]);

    // 換科目／冊別時清掉錯誤，之前載入失敗（空清單）的冊別再問一次
    const retry = () => {
        setError('');
        setUnitsByBook(p => Object.fromEntries(Object.entries(p).filter(([, list]) => list.length)));
    };

    const toggle = (u) => setPicked(prev => {
        const next = new Set(prev);
        if (next.has(u.unit_id)) next.delete(u.unit_id);
        else if (next.size < MAX_UNITS) next.add(u.unit_id);
        return next;
    });
    const chosen = units.filter(u => picked.has(u.unit_id));

    return (
        <div className="morandi-card p-6 space-y-5">
            <div>
                <h3 className="font-bold text-[#5D5963] flex items-center gap-2">
                    <Library className="w-5 h-5 text-[#8299A8]" />從課本單元出題
                </h3>
                <p className="text-xs text-[#B3B0A6] font-sans mt-1">
                    {catalog ? `${catalog.publisher} ${catalog.school_year} 學年國中課本` : '讀取課本目錄…'}
                    。選年級和學期，下面會自動列出單元，勾選要考的（可以複選，最多 {MAX_UNITS} 個）。
                </p>
            </div>

            {error && (
                <div className="bg-red-50 border border-red-200 rounded-lg px-3 py-2">
                    <p className="text-red-600 text-sm font-sans">{error}</p>
                </div>
            )}
            {!catalog && !error && (
                <div className="py-8 text-center text-sm text-[#B3B0A6] font-sans">
                    <Loader className="w-5 h-5 animate-spin inline mr-2" />讀取課本目錄…
                </div>
            )}

            {catalog && (
                <>
                    <div>
                        <label className="block text-sm text-[#5D5963] font-sans mb-2">科目</label>
                        <div className="flex flex-wrap gap-2">
                            {catalog.subjects.map(s => (
                                <Chip key={s} active={s === subject}
                                    onClick={() => { if (s !== subject) { setSubject(s); setPicked(new Set()); retry(); } }}>
                                    {s}
                                </Chip>
                            ))}
                        </div>
                    </div>

                    <div className="grid sm:grid-cols-2 gap-5">
                        <div>
                            <label className="block text-sm text-[#5D5963] font-sans mb-2">年級</label>
                            <div className="flex flex-wrap gap-2">
                                {grades.map(g => (
                                    <Chip key={g} active={current?.grade === g}
                                        onClick={() => { if (current?.grade !== g) { setGrade(g); setSemester(current?.semester || '上'); setPicked(new Set()); retry(); } }}>
                                        {g}
                                    </Chip>
                                ))}
                            </div>
                        </div>
                        <div>
                            <label className="block text-sm text-[#5D5963] font-sans mb-2">學期</label>
                            <div className="flex flex-wrap gap-2">
                                {SEMESTERS.map(([s, name]) => {
                                    const b = current && bookOf(current.grade, s);
                                    return (
                                        <Chip key={s} active={current?.semester === s} disabled={!b}
                                            onClick={() => { if (b && current?.semester !== s) { setGrade(b.grade); setSemester(s); setPicked(new Set()); retry(); } }}>
                                            {name}
                                            <span className="ml-1.5 text-[12.5px] opacity-60">{b ? `${b.units} 單元` : '尚未提供'}</span>
                                        </Chip>
                                    );
                                })}
                            </div>
                        </div>
                    </div>

                    <div>
                        <div className="flex items-center justify-between mb-2">
                            <label className="block text-sm text-[#5D5963] font-sans">
                                單元{current && <span className="text-[#8299A8]">（{subject} {current.grade}{current.semester}學期）</span>}
                                <span className="text-xs text-[#B3B0A6] ml-2">已選 {picked.size}／{MAX_UNITS}</span>
                            </label>
                            {picked.size > 0 && (
                                <button type="button" onClick={() => setPicked(new Set())}
                                    className="text-xs text-[#B3B0A6] hover:text-[#8299A8] font-sans">清除選取</button>
                            )}
                        </div>
                        <div className="border border-[#E8E6E1] rounded-lg overflow-hidden max-h-80 overflow-y-auto">
                            {loadingUnits ? (
                                <div className="py-8 text-center text-sm text-[#B3B0A6] font-sans">
                                    <Loader className="w-4 h-4 animate-spin inline mr-2" />讀取單元…
                                </div>
                            ) : groups.map(([part, list]) => (
                                <div key={part || 'all'}>
                                    {part && (
                                        <div className="px-4 py-1.5 bg-[#F4F4F1] text-xs text-[#8299A8] font-sans font-medium sticky top-0">{part}</div>
                                    )}
                                    {list.map((u, i) => {
                                        const on = picked.has(u.unit_id);
                                        const full = !on && picked.size >= MAX_UNITS;
                                        return (
                                            <button type="button" key={u.unit_id} disabled={full} onClick={() => toggle(u)}
                                                className={`w-full flex items-center gap-3 px-4 py-2.5 text-left font-sans text-sm transition-colors ${
                                                    i > 0 ? 'border-t border-[#F0EEEA]' : ''
                                                } ${on ? 'bg-[#8299A8]/10' : 'bg-white hover:bg-[#FAFAF9]'} disabled:opacity-40 disabled:cursor-not-allowed`}>
                                                <span className={`w-4 h-4 rounded border flex items-center justify-center flex-shrink-0 ${
                                                    on ? 'bg-[#8299A8] border-[#8299A8]' : 'border-[#B3B0A6] bg-white'}`}>
                                                    {on && <Check className="w-3 h-3 text-white" />}
                                                </span>
                                                <span className={`flex-1 text-[#5D5963] ${on ? 'font-medium' : ''}`}>{u.label}</span>
                                                {u.has_examples && (
                                                    <span className="text-[12px] text-[#7A9E7E] border border-[#9CB39E]/60 rounded-full px-1.5 py-0.5 whitespace-nowrap">
                                                        有試卷範例
                                                    </span>
                                                )}
                                            </button>
                                        );
                                    })}
                                </div>
                            ))}
                        </div>
                    </div>

                    <button type="button" disabled={!chosen.length} onClick={() => onConfirm(chosen)}
                        className="w-full glow-btn-blue py-3 rounded-xl font-sans font-medium inline-flex items-center justify-center gap-2 disabled:opacity-40">
                        <Play className="w-5 h-5" />
                        {chosen.length ? `用這 ${chosen.length} 個單元出題` : '先勾選要考的單元'}
                    </button>
                </>
            )}
        </div>
    );
}

/**
 * 設定畫面最上面的卡片：每個單元的課本內容（字數、原檔連結、預覽）和命題範例。
 * 這裡先讀一次課本和試卷，出題時就不用再等下載（server 會存在資料庫）。
 * onChars(n)：課本內容總字數（全部讀完才回報，給「教材太少」的提醒用）
 * 換單元時外面用 key 重建這張卡片，所以這裡不用自己清狀態
 */
export function CurriculumScope({ units, useExamples, onUseExamples, onChars, disabled }) {
    const [info, setInfo] = useState({});          // unit_id → { chars, source, text } 或 { error }
    const [examples, setExamples] = useState([]);  // 出版社試卷的命題範例
    const [exLoading, setExLoading] = useState(() => units.some(u => u.has_examples));
    const [showText, setShowText] = useState(false);
    const [showEx, setShowEx] = useState(false);
    const ids = units.map(u => u.unit_id).join(',');
    const anyExamples = units.some(u => u.has_examples);

    useEffect(() => {
        let alive = true;
        units.forEach(u => {
            callTool('library', 'get_unit', { unit_id: u.unit_id, max_chars: 1500 })
                .then(r => alive && setInfo(p => ({ ...p, [u.unit_id]: { chars: r.total_chars, source: r.source, text: r.text } })))
                .catch(e => alive && setInfo(p => ({ ...p, [u.unit_id]: { error: friendlyError(e, '課本讀取失敗') } })));
        });
        const withEx = units.filter(u => u.has_examples);
        if (withEx.length) {
            const per = Math.max(1, Math.ceil(6 / withEx.length));
            Promise.all(withEx.map(u => callTool('library', 'get_exam_examples', { unit_id: u.unit_id, count: per })
                .then(r => r.examples || []).catch(() => [])))
                .then(lists => alive && setExamples(lists.flat().slice(0, 6)))
                .finally(() => alive && setExLoading(false));
        }
        return () => { alive = false; };
    }, [ids]);   // eslint-disable-line react-hooks/exhaustive-deps

    const loaded = units.filter(u => info[u.unit_id]?.chars != null);
    const totalChars = loaded.reduce((s, u) => s + info[u.unit_id].chars, 0);
    const allLoaded = loaded.length === units.length;
    useEffect(() => { onChars?.(allLoaded ? totalChars : 0); }, [allLoaded, totalChars]);   // eslint-disable-line react-hooks/exhaustive-deps

    const head = units[0];
    return (
        <div className="morandi-card p-5 mb-5 space-y-3">
            <div className="flex items-center justify-between gap-2">
                <h3 className="font-bold text-[#5D5963] text-sm tracking-wider font-sans flex items-center gap-2">
                    <Library className="w-4 h-4 text-[#8299A8]" />課本單元
                    <span className="text-xs font-normal text-[#B3B0A6]">康軒・{head.subject} {head.grade}{head.semester}</span>
                </h3>
                {allLoaded && (
                    <span className="text-xs text-[#B3B0A6] font-sans">
                        共 {totalChars.toLocaleString()} 字{totalChars > 8000 ? '（AI 會看濃縮後的 8,000 字）' : ''}
                    </span>
                )}
            </div>

            <ul className="space-y-1.5">
                {units.map(u => {
                    const i = info[u.unit_id];
                    return (
                        <li key={u.unit_id} className="flex items-center gap-2 text-sm font-sans">
                            {i?.error ? <XCircle className="w-4 h-4 text-red-400 flex-shrink-0" />
                                : i ? <CheckCircle className="w-4 h-4 text-[#9CB39E] flex-shrink-0" />
                                : <Loader className="w-4 h-4 text-[#B3B0A6] animate-spin flex-shrink-0" />}
                            <span className="text-[#5D5963]">{u.label}</span>
                            <span className={`text-xs ${i?.error ? 'text-red-500' : 'text-[#B3B0A6]'}`}>
                                {i?.error || (i ? `${i.chars.toLocaleString()} 字` : u.downloaded ? '讀取中…' : '第一次使用，從雲端下載課本中…')}
                            </span>
                            {i?.source?.url && (
                                <a href={i.source.url} target="_blank" rel="noreferrer" title={i.source.file}
                                    className="ml-auto text-xs text-[#8299A8] hover:underline inline-flex items-center gap-0.5 whitespace-nowrap">
                                    課本原檔<ExternalLink className="w-3 h-3" />
                                </a>
                            )}
                        </li>
                    );
                })}
            </ul>

            {loaded.length > 0 && (
                <div>
                    <button type="button" onClick={() => setShowText(v => !v)}
                        className="text-xs text-[#8299A8] font-sans flex items-center gap-1 hover:text-[#5D5963]">
                        {showText ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
                        {showText ? '收起課文' : '預覽課文'}
                    </button>
                    {showText && (
                        <div className="mt-2 text-xs text-[#8299A8] font-sans bg-[#FAFAF9] border border-[#E8E6E1] rounded-lg p-3 max-h-56 overflow-y-auto whitespace-pre-line leading-relaxed">
                            {loaded.map(u => `【${u.label}】\n${info[u.unit_id].text.replace(/\n{2,}/g, '\n')}…`).join('\n\n')}
                        </div>
                    )}
                </div>
            )}

            <div className="border-t border-[#F0EEEA] pt-3">
                <label className={`flex items-start gap-2 font-sans ${anyExamples && !disabled ? 'cursor-pointer' : 'opacity-60'}`}>
                    <input type="checkbox" className="mt-1 accent-[#8299A8]"
                        checked={useExamples && anyExamples} disabled={!anyExamples || disabled}
                        onChange={e => onUseExamples(e.target.checked)} />
                    <span>
                        <span className="text-sm text-[#5D5963] inline-flex items-center gap-1">
                            <Sparkles className="w-3.5 h-3.5 text-[#C49A5A]" />參考出版社試卷的出題風格
                        </span>
                        <span className="block text-xs text-[#B3B0A6]">
                            {anyExamples
                                ? 'AI 只學題型、難度和命題方式，題目會重新出；和範例太像的題目會被程式擋下重出。'
                                : '這些單元沒有可以參考的試卷。'}
                        </span>
                    </span>
                </label>
                {useExamples && anyExamples && (
                    exLoading ? (
                        <p className="mt-2 ml-6 text-xs text-[#B3B0A6] font-sans inline-flex items-center gap-1">
                            <Loader className="w-3 h-3 animate-spin" />讀取試卷範例…
                        </p>
                    ) : examples.length > 0 && (
                        <div className="mt-2 ml-6">
                            <button type="button" onClick={() => setShowEx(v => !v)}
                                className="text-xs text-[#8299A8] font-sans flex items-center gap-1 hover:text-[#5D5963]">
                                {showEx ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
                                看命題範例（{examples.length} 題）
                            </button>
                            {showEx && (
                                <ul className="mt-2 space-y-2 max-h-64 overflow-y-auto">
                                    {examples.map((ex, i) => (
                                        <li key={i} className="text-xs font-sans bg-[#FAFAF9] border border-[#E8E6E1] rounded-lg px-3 py-2">
                                            <span className="text-[#5D5963] leading-relaxed">
                                                {ex.section && <span className="text-[#8299A8]">（{ex.section}）</span>}{ex.text}
                                            </span>
                                            <span className="block mt-1 text-[12px] text-[#B3B0A6]">{ex.source}</span>
                                        </li>
                                    ))}
                                </ul>
                            )}
                        </div>
                    )
                )}
            </div>
        </div>
    );
}
