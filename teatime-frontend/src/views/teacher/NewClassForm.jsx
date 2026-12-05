// ======================================================================
// 檔案：teatime-frontend/src/views/teacher/NewClassForm.jsx
// 這是什麼：「新增課程」表單（科目、日期時間、長度、上課方式、教材）。送出後由 StudentsView 呼叫 calendar/create_class。
// ======================================================================
import { useEffect, useState } from 'react';
import { AlertTriangle, BookOpen, Upload, Loader } from 'lucide-react';
import { Btn, fmtTime } from './ui.jsx';
import { fetchBusy, freeBusyConnected, loadCalendarStatus } from '../../auth/google.js';
import { MaterialService } from '../../../services/api.js';
import { coreSubject } from '../../subjects.js';

const toDateInput = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

// 幫某一位學生排一堂課（在「管理學生」的學生資料裡用）
export default function NewClassForm({ student, onCancel, onSubmit }) {
    const subjects = student.subjects?.length ? student.subjects : ['數學', '國文', '社會', '英文'];
    const [f, setF] = useState({ subject: subjects[0], title: '', date: toDateInput(new Date()), time: '19:00', minutes: 90, mode: 'online' });
    const set = (k) => (e) => setF({ ...f, [k]: e.target.value });

    // 這堂課要用的教材：從教材庫選，或直接上傳一份新的（上傳後也會放進教材庫）
    const [materials, setMaterials] = useState([]);
    const [materialId, setMaterialId] = useState('');
    const [upload, setUpload] = useState({ busy: false, error: '' });
    useEffect(() => { MaterialService.listMaterials().then(setMaterials).catch(() => setMaterials([])); }, []);
    const uploadFile = async (e) => {
        const file = e.target.files?.[0];
        e.target.value = '';
        if (!file) return;
        setUpload({ busy: true, error: '' });
        try {
            const m = await MaterialService.uploadMaterial(file, f.subject, student.grade || '');
            setMaterials(list => [m, ...list]);
            setMaterialId(String(m.id));
            setUpload({ busy: false, error: '' });
        } catch (err) {
            setUpload({ busy: false, error: err.message || '上傳失敗，請再試一次' });
        }
    };
    // 只先列這堂課科目的教材（教材的科目從檔名自動判斷）；其他科目的放在下面
    const sameSubject = materials.filter(m => coreSubject(m.subject) === f.subject);
    const otherSubject = materials.filter(m => coreSubject(m.subject) !== f.subject);

    const startOf = () => new Date(`${f.date}T${f.time}`);
    const endOf = () => new Date(startOf().getTime() + Number(f.minutes) * 60000);

    // 有連接 Google 日曆（只看忙碌時段）時，檢查這段時間老師是不是有別的事
    const [clash, setClash] = useState([]);
    const [calReady, setCalReady] = useState(freeBusyConnected);
    useEffect(() => { loadCalendarStatus().then(setCalReady); }, []);
    useEffect(() => {
        if (!freeBusyConnected() || Number.isNaN(startOf().getTime())) { setClash([]); return; }
        let alive = true;
        fetchBusy(startOf(), endOf()).then(b => { if (alive) setClash(b || []); }).catch(() => { if (alive) setClash([]); });
        return () => { alive = false; };
    }, [f.date, f.time, f.minutes, calReady]); // eslint-disable-line react-hooks/exhaustive-deps

    const submit = (e) => {
        e.preventDefault();
        const start = startOf();
        const end = endOf();
        onSubmit({ student_id: student.id, subject: f.subject, title: f.title || f.subject, start: start.toISOString(), end: end.toISOString(), mode: f.mode,
                   ...(materialId && { material_id: materialId }) }, materials.find(m => String(m.id) === materialId));
    };
    const input = 'w-full border border-[#B3B0A6] rounded-lg px-3 py-2 font-sans text-sm focus:outline-none focus:border-[#8299A8]';
    return (
        <div className="fixed inset-0 z-40 bg-black/30 flex items-center justify-center p-4" onClick={onCancel}>
            <form className="morandi-card w-full max-w-md p-5 space-y-3" onClick={e => e.stopPropagation()} onSubmit={submit}>
                <div className="font-bold text-[#5D5963]">幫 {student.name} 新增課程</div>
                <div className="grid grid-cols-2 gap-2">
                    <label className="block text-xs font-sans text-[#8299A8]">科目
                        <select className={input} value={f.subject} onChange={set('subject')}>
                            {subjects.map(s => <option key={s}>{s}</option>)}
                        </select>
                    </label>
                    <label className="block text-xs font-sans text-[#8299A8]">方式
                        <select className={input} value={f.mode} onChange={set('mode')}>
                            <option value="online">線上</option><option value="offline">實體</option>
                        </select>
                    </label>
                </div>
                <label className="block text-xs font-sans text-[#8299A8]">主題
                    <input className={input} value={f.title} onChange={set('title')} placeholder="例如：一元一次方程式" />
                </label>
                <div className="grid grid-cols-3 gap-2">
                    <label className="block text-xs font-sans text-[#8299A8]">日期<input type="date" className={input} value={f.date} onChange={set('date')} /></label>
                    <label className="block text-xs font-sans text-[#8299A8]">時間<input type="time" className={input} value={f.time} onChange={set('time')} /></label>
                    <label className="block text-xs font-sans text-[#8299A8]">分鐘<input type="number" min="30" step="15" className={input} value={f.minutes} onChange={set('minutes')} /></label>
                </div>
                <div className="text-xs font-sans text-[#8299A8]">教材（上課時會直接打開）
                    <div className="flex gap-2 mt-1">
                        <select className={`${input} flex-1 min-w-0`} value={materialId} onChange={e => setMaterialId(e.target.value)}>
                            <option value="">— 先不指定 —</option>
                            <optgroup label={`${f.subject}的教材`}>
                                {sameSubject.map(m => <option key={m.id} value={String(m.id)}>{m.filename}{m.grade ? `［${m.grade}］` : ''}</option>)}
                            </optgroup>
                            {otherSubject.length > 0 && (
                                <optgroup label="其他科目">
                                    {otherSubject.map(m => <option key={m.id} value={String(m.id)}>{m.filename}［{m.subject || '未分類'}］</option>)}
                                </optgroup>
                            )}
                        </select>
                        <label className={`flex items-center gap-1 px-3 rounded-lg border border-[#B3B0A6] text-[#5D5963] text-xs whitespace-nowrap cursor-pointer hover:bg-[#F4F4F1] ${upload.busy ? 'opacity-50 pointer-events-none' : ''}`}>
                            {upload.busy ? <Loader className="w-3.5 h-3.5 animate-spin" /> : <Upload className="w-3.5 h-3.5" />}
                            {upload.busy ? '上傳中…' : '上傳新教材'}
                            <input type="file" accept=".pdf,.docx,.doc,.txt,.md" className="hidden" onChange={uploadFile} />
                        </label>
                    </div>
                    {upload.error && <div className="text-[#BA8781] mt-1">{upload.error}</div>}
                    {sameSubject.length === 0 && !upload.error && <div className="text-[#B3B0A6] mt-1 flex items-center gap-1"><BookOpen className="w-3 h-3" />教材庫還沒有{f.subject}的教材，可以到教材庫匯入，或直接上傳一份</div>}
                </div>
                {clash.length > 0 ? (
                    <div className="flex items-start gap-1.5 text-xs font-sans text-[#9A6B2F] bg-[#E5D298]/30 rounded-lg px-3 py-2">
                        <AlertTriangle className="w-3.5 h-3.5 flex-shrink-0 mt-px" />
                        這段時間你的 Google 日曆是「忙碌」（{clash.map(b => `${fmtTime(b.start)}–${fmtTime(b.end)}`).join('、')}），確定還要排嗎？
                    </div>
                ) : !calReady && (
                    <p className="text-[11px] font-sans text-[#B3B0A6]">到「行事曆」連接 Google 日曆，排課時就會提醒你和私人行程撞時間。</p>
                )}
                <div className="flex justify-end gap-2 pt-1">
                    <Btn type="button" variant="ghost" onClick={onCancel}>取消</Btn>
                    <Btn type="submit">下一步</Btn>
                </div>
            </form>
        </div>
    );
}
