// ======================================================================
// 檔案：teatime-frontend/src/views/editor/LayoutPanel.jsx
// 這是什麼：考卷排版左邊的「版面」設定。以前分散在三個地方（側欄的「匯出設定」、「版型設定」頁、排版頁），
//   現在全部集中在這裡：最上面是版型（快選＋我的範本），下面依序是紙張、頁首、題目樣式、分數、教師版與頁尾。
// ======================================================================
import { useState } from 'react';
import { Maximize2, Type, Layout, Award, FileText, Bookmark, Trash2, Save, Check, Calculator } from 'lucide-react';
import {
    DEFAULT_SETTINGS, PRESETS, presetMatches,
    PAPER_SIZES, FONTS, FONT_SIZES, LINE_SPACINGS,
    NUMBERING_STYLES, OPTION_STYLES, OPTION_COLUMNS, QUESTION_SPACINGS, OPEN_QUESTION_LINES,
    TYPE_ORDER, TYPE_SECTION_NAMES, extractContent, pointsOf,
    Section, FieldLabel, Select, TextInput, Segmented, NumberInput, MarginInputs, CheckRow,
} from '../../../components/examLayoutShared.jsx';

// ── 版型：快選＋我的範本 ──────────────────────────────────────────────────
function TemplateCard({ settings, applyPreset, templates, activeTemplate, onSave, onApply, onDelete }) {
    const [name, setName] = useState('');
    const active = templates.find(t => t.name === activeTemplate);
    // 套用範本之後又改了設定：提示可以「更新」範本
    const modified = active && JSON.stringify({ ...DEFAULT_SETTINGS, ...active.settings }) !== JSON.stringify(settings);
    const save = () => { const n = name.trim(); if (n) { onSave(n); setName(''); } };
    return (
        <div className="border border-[#E8E6E1] rounded-xl p-3 space-y-3 bg-[#F9F8F6]">
            <div>
                <div className="text-xs font-sans font-medium text-[#5D5963] mb-1.5">版型快選</div>
                <div className="grid grid-cols-2 gap-1.5">
                    {PRESETS.map(p => {
                        const on = presetMatches(settings, p);
                        return (
                            <button key={p.id} onClick={() => applyPreset(p)} title={p.desc}
                                className={`text-left rounded-lg border px-2 py-1.5 transition-colors ${on
                                    ? 'border-[#8299A8] bg-[#8299A8]/10' : 'border-[#E8E6E1] bg-white hover:border-[#8299A8]'}`}>
                                <div className="flex items-center gap-1 text-xs font-sans font-medium text-[#5D5963]">
                                    {on && <Check className="w-3 h-3 text-[#8299A8]" />}{p.name}
                                </div>
                                <div className="text-[12px] font-sans text-[#8A8790] leading-snug">{p.desc}</div>
                            </button>
                        );
                    })}
                </div>
                <p className="text-[12px] text-[#B3B0A6] font-sans mt-1">只改紙張、欄數、字級這些版面設定，學校名稱和標題不會動。</p>
            </div>

            <div className="border-t border-[#E8E6E1] pt-2.5">
                <div className="flex items-center gap-1 text-xs font-sans font-medium text-[#5D5963] mb-1.5">
                    <Bookmark className="w-3.5 h-3.5 text-[#8299A8]" />我的範本
                    <span className="font-normal text-[#B3B0A6]">（存在這台電腦的瀏覽器）</span>
                </div>
                {templates.length > 0 ? (
                    <div className="space-y-1 mb-2">
                        {templates.map(t => (
                            <div key={t.name} className="flex items-center gap-1">
                                <button onClick={() => onApply(t.name)}
                                    className={`flex-1 min-w-0 text-left text-xs font-sans px-2 py-1.5 rounded-lg border transition-colors truncate ${
                                        t.name === activeTemplate ? 'border-[#8299A8] bg-[#8299A8]/10 text-[#5D5963]'
                                            : 'bg-white border-[#E8E6E1] text-[#5D5963] hover:border-[#8299A8]'}`}>
                                    {t.name}{t.name === activeTemplate && (modified ? '（已修改）' : '（使用中）')}
                                </button>
                                <button onClick={() => onDelete(t.name)} title={`刪除「${t.name}」`}
                                    className="p-1 text-[#C8C5BE] hover:text-[#BA8781] transition-colors flex-shrink-0">
                                    <Trash2 className="w-3.5 h-3.5" />
                                </button>
                            </div>
                        ))}
                    </div>
                ) : <p className="text-[12.5px] text-[#B3B0A6] font-sans mb-2">還沒有範本。調好版面後取個名字存起來，下次一鍵套用。</p>}
                {modified && (
                    <button onClick={() => onSave(active.name)}
                        className="w-full mb-1.5 py-1.5 rounded-lg text-xs font-sans font-medium bg-[#8299A8] text-white hover:bg-[#6B85A0] transition-colors">
                        把目前設定更新到「{active.name}」
                    </button>
                )}
                <div className="flex gap-1.5">
                    <input className="flex-1 min-w-0 border border-[#B3B0A6] rounded-lg px-2 py-1 text-xs font-sans focus:outline-none focus:border-[#8299A8] bg-white"
                        placeholder="範本名稱，例如：段考 B4" value={name}
                        onChange={e => setName(e.target.value)} onKeyDown={e => e.key === 'Enter' && save()} />
                    <button onClick={save} disabled={!name.trim()}
                        className="flex items-center gap-1 px-2.5 py-1 text-xs font-sans rounded-lg border border-[#8299A8] text-[#8299A8] hover:bg-[#8299A8] hover:text-white transition-colors disabled:opacity-40 flex-shrink-0">
                        <Save className="w-3 h-3" />{templates.some(t => t.name === name.trim()) ? '覆蓋' : '存成範本'}
                    </button>
                </div>
            </div>
        </div>
    );
}

// ── 分數：每種題型一題幾分、總分 ─────────────────────────────────────────
function ScoreBox({ settings, set, selectedExams }) {
    const pts = settings.pointsPerType || DEFAULT_SETTINGS.pointsPerType;
    const rows = TYPE_ORDER.map(type => {
        const count = selectedExams.filter(e => (e.questionType ?? extractContent(e).type ?? 'single') === type).length;
        return count ? { type, count, points: pointsOf(settings, type) } : null;
    }).filter(Boolean);
    if (!rows.length) return <p className="text-[12.5px] text-[#B3B0A6] font-sans">選了題目之後，這裡會算總分。</p>;
    const total = rows.reduce((s, r) => s + r.count * r.points, 0);
    return (
        <div className="bg-[#F9F8F6] rounded-xl p-3 space-y-2">
            <div className="flex items-center gap-1.5 text-xs font-sans font-medium text-[#8299A8]"><Calculator className="w-3.5 h-3.5" />總分計算</div>
            {rows.map(r => (
                <div key={r.type} className="flex items-center gap-1.5 text-xs font-sans">
                    <span className="text-[#5D5963] w-11 flex-shrink-0">{TYPE_SECTION_NAMES[r.type]}</span>
                    <span className="text-[#B3B0A6] flex-shrink-0">{r.count} 題 ×</span>
                    <input type="number" min={0} max={100} aria-label={`${TYPE_SECTION_NAMES[r.type]}每題分數`}
                        className="w-11 border border-[#B3B0A6] rounded px-1 py-0.5 text-xs text-center focus:outline-none focus:border-[#8299A8] bg-white"
                        value={r.points} onChange={e => set('pointsPerType', { ...pts, [r.type]: Number(e.target.value) || 0 })} />
                    <span className="text-[#B3B0A6]">分</span>
                    <span className="ml-auto text-[#8299A8] font-medium">{r.count * r.points}</span>
                </div>
            ))}
            <div className="border-t border-[#E8E6E1] pt-1.5 flex justify-between text-xs font-sans">
                <span className="text-[#B3B0A6]">合計</span>
                <span className={`font-bold ${total === 100 ? 'text-[#5E8A62]' : 'text-[#5D5963]'}`}>{total} 分{total === 100 && ' ✓'}</span>
            </div>
        </div>
    );
}

export default function LayoutPanel({ settings, set, applyPreset, selectedExams, templateProps }) {
    return (
        <div className="space-y-3">
            <TemplateCard settings={settings} applyPreset={applyPreset} {...templateProps} />

            <Section title="紙張與版面" icon={Maximize2}>
                <div>
                    <FieldLabel>紙張</FieldLabel>
                    <Select value={settings.paper} onChange={v => set('paper', v)}>
                        {PAPER_SIZES.map(p => <option key={p.value} value={p.value}>{p.label}</option>)}
                    </Select>
                </div>
                <div className="grid grid-cols-2 gap-2">
                    <div>
                        <FieldLabel>方向</FieldLabel>
                        <Segmented value={settings.orientation} onChange={v => set('orientation', v)}
                            options={[{ value: 'portrait', label: '直向' }, { value: 'landscape', label: '橫向' }]} />
                    </div>
                    <div>
                        <FieldLabel>題目欄數</FieldLabel>
                        <Segmented value={!!settings.twoColumnLayout} onChange={v => set('twoColumnLayout', v)}
                            options={[{ value: false, label: '單欄' }, { value: true, label: '雙欄', title: '題目分左右兩欄（段考卷常用，省紙）' }]} />
                    </div>
                </div>
                <MarginInputs settings={settings} set={set} />
            </Section>

            <Section title="頁首（學校、標題、作答欄）" icon={Layout}>
                <div><FieldLabel>學校名稱</FieldLabel><TextInput value={settings.schoolName} onChange={v => set('schoolName', v)} placeholder="例如：臺北市立○○國中" /></div>
                <div><FieldLabel>試卷標題</FieldLabel><TextInput value={settings.examTitle} onChange={v => set('examTitle', v)} placeholder="例如：第一次段考" /></div>
                <div className="grid grid-cols-2 gap-2">
                    <div className="min-w-0"><FieldLabel>科目</FieldLabel><TextInput value={settings.subject} onChange={v => set('subject', v)} placeholder="國文" /></div>
                    <div className="min-w-0"><FieldLabel>年級</FieldLabel><TextInput value={settings.grade} onChange={v => set('grade', v)} placeholder="國二" /></div>
                </div>
                <div><FieldLabel>日期</FieldLabel><TextInput type="date" value={settings.date} onChange={v => set('date', v)} /></div>
                <div>
                    <FieldLabel>學生填寫欄（學生版才印）</FieldLabel>
                    <div className="grid grid-cols-2 gap-1.5">
                        <CheckRow checked={settings.showClassName}   onChange={v => set('showClassName', v)}   label="班級" />
                        <CheckRow checked={settings.showSeatNo}      onChange={v => set('showSeatNo', v)}      label="座號" />
                        <CheckRow checked={settings.showStudentName} onChange={v => set('showStudentName', v)} label="姓名" />
                        <CheckRow checked={settings.showTotalScore}  onChange={v => set('showTotalScore', v)}  label="總分" />
                    </div>
                </div>
                <CheckRow checked={settings.headerLine} onChange={v => set('headerLine', v)} label="標題下面畫分隔線" />
            </Section>

            <Section title="字型與題目樣式" icon={Type}>
                <div>
                    <FieldLabel>字型</FieldLabel>
                    <Select value={settings.font} onChange={v => set('font', v)}>
                        {FONTS.map(f => <option key={f.value} value={f.value}>{f.label}</option>)}
                    </Select>
                </div>
                <div className="grid grid-cols-2 gap-2">
                    <div className="min-w-0">
                        <FieldLabel>字級</FieldLabel>
                        <Select value={settings.fontSize} onChange={v => set('fontSize', v)}>
                            {FONT_SIZES.map(s => <option key={s} value={s}>{s}</option>)}
                        </Select>
                    </div>
                    <div className="min-w-0">
                        <FieldLabel>行距</FieldLabel>
                        <Select value={settings.lineSpacing} onChange={v => set('lineSpacing', v)}>
                            {LINE_SPACINGS.map(l => <option key={l.value} value={l.value}>{l.label}</option>)}
                        </Select>
                    </div>
                </div>
                <div className="grid grid-cols-[1fr_auto] gap-2">
                    <div className="min-w-0">
                        <FieldLabel>題號</FieldLabel>
                        <Select value={settings.numberingStyle} onChange={v => set('numberingStyle', v)}>
                            {NUMBERING_STYLES.map(n => <option key={n.value} value={n.value}>{n.label}</option>)}
                        </Select>
                    </div>
                    <div>
                        <FieldLabel>從第幾題</FieldLabel>
                        <NumberInput value={settings.questionStartNumber} onChange={v => set('questionStartNumber', v)} min={1} max={200} unit="" className="w-14" />
                    </div>
                </div>
                <div className="grid grid-cols-2 gap-2">
                    <div className="min-w-0">
                        <FieldLabel>選項樣式</FieldLabel>
                        <Select value={settings.optionStyle} onChange={v => set('optionStyle', v)}>
                            {OPTION_STYLES.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
                        </Select>
                    </div>
                    <div className="min-w-0">
                        <FieldLabel>題目間距</FieldLabel>
                        <Select value={settings.questionSpacingPt} onChange={v => set('questionSpacingPt', Number(v))}>
                            {QUESTION_SPACINGS.map(q => <option key={q.value} value={q.value}>{q.label}</option>)}
                        </Select>
                    </div>
                </div>
                <div>
                    <FieldLabel>選項一行排幾個</FieldLabel>
                    <Segmented value={Number(settings.optionColumns) || 0} onChange={v => set('optionColumns', v)}
                        options={OPTION_COLUMNS.map(c => ({ value: c.value, label: c.label,
                            title: c.value === 0 ? '短的選項一行四個、中等兩個、長的一個' : undefined }))} />
                </div>
                <div className="grid grid-cols-2 gap-2">
                    <div className="min-w-0">
                        <FieldLabel>選項縮排</FieldLabel>
                        <NumberInput value={settings.optionIndentMm} onChange={v => set('optionIndentMm', v)} min={0} max={30} className="w-14" />
                    </div>
                    <div className="min-w-0">
                        <FieldLabel>計算／簡答作答區</FieldLabel>
                        <Select value={settings.openQuestionLines} onChange={v => set('openQuestionLines', Number(v))}>
                            {OPEN_QUESTION_LINES.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
                        </Select>
                    </div>
                </div>
                <CheckRow checked={settings.autoSections} onChange={v => set('autoSections', v)} label="依題型自動分大題（一、單選題…）" />
                {!settings.autoSections && (
                    <div><FieldLabel>大題標題（不填就不印）</FieldLabel>
                        <TextInput value={settings.sectionTitle} onChange={v => set('sectionTitle', v)} placeholder="例如：一、綜合測驗" /></div>
                )}
            </Section>

            <Section title="分數" icon={Award} defaultOpen={false} hint={settings.showPoints ? '印分數' : '不印'}>
                <CheckRow checked={settings.showPoints} onChange={v => set('showPoints', v)} label="大題標題印出每題分數" />
                <ScoreBox settings={settings} set={set} selectedExams={selectedExams} />
            </Section>

            <Section title="教師版與頁尾" icon={FileText} defaultOpen={false}>
                <div>
                    <FieldLabel>教師版的答案放在</FieldLabel>
                    <Segmented value={settings.answerKeyPosition || 'inline'} onChange={v => set('answerKeyPosition', v)}
                        options={[{ value: 'inline', label: '每題下面' }, { value: 'end', label: '最後附答案表', title: '題目照學生版排，最後一頁是答案和解析' }]} />
                </div>
                <div><FieldLabel>頁底備註</FieldLabel>
                    <TextInput value={settings.footerNote} onChange={v => set('footerNote', v)} placeholder="例如：本卷共 2 頁，作答時間 45 分鐘" /></div>
                <CheckRow checked={settings.showPageNumber} onChange={v => set('showPageNumber', v)} label="印頁碼（第 1 頁／共 2 頁）" />
                {settings.showPageNumber && (
                    <Segmented value={settings.pageNumberAlign || 'center'} onChange={v => set('pageNumberAlign', v)}
                        options={[{ value: 'left', label: '靠左' }, { value: 'center', label: '置中' }, { value: 'right', label: '靠右' }]} />
                )}
            </Section>
        </div>
    );
}
