// ======================================================================
// 檔案：teatime-frontend/src/views/teacher/NewClassForm.jsx
// 這是什麼：「新增課程」表單（科目、日期時間、長度、上課方式、教材）。送出後由 StudentsView 呼叫 calendar/create_class。
// ======================================================================
import { useEffect, useState } from 'react';
import { AlertTriangle, BookOpen, Cloud, Loader, MapPin } from 'lucide-react';
import { Btn, fmtTime } from './ui.jsx';
import { fetchBusy, freeBusyConnected, loadCalendarStatus, pickDriveFiles } from '../../auth/google.js';
import { MaterialService } from '../../../services/api.js';
import { coreSubject } from '../../subjects.js';
import { friendlyError } from '../../errors.js';

const toDateInput = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

// 幫某一位學生排一堂課（在「管理學生」的學生資料裡用）
// 「不用教材」的選項：送出時變成 no_material=true，首頁就不會一直提醒選教材
const NO_MATERIAL = '__none__';

// existing：這位學生接下來的課（排課卡片已經讀好的），用來提醒「這天已經有課」
// error：送出後 server 回的錯誤，顯示在表單裡（不要藏在表單後面）
export default function NewClassForm({ student, onCancel, onSubmit, existing = [], error = null }) {
    const subjects = student.subjects?.length ? student.subjects : ['數學', '國文', '社會', '英文'];
    // 實體課的地點：預設帶上次幫這位學生填的地點
    const placeKey = `teatime_class_location_${student.id}`;
    const [f, setF] = useState(() => ({ subject: subjects[0], title: '', date: toDateInput(new Date()), time: '19:00', minutes: 90, mode: 'online',
                                         location: localStorage.getItem(placeKey) || '' }));
    const set = (k) => (e) => setF({ ...f, [k]: e.target.value });

    // 這堂課要用的教材：從教材庫選，或從 Google 雲端選一份新的（也會放進教材庫）。
    // 不直接上傳檔案：教材內容不存在 TeaTime，只記雲端檔案 ID，用的時候由老師的瀏覽器去雲端讀。
    const [materials, setMaterials] = useState([]);
    const [materialId, setMaterialId] = useState('');
    const [upload, setUpload] = useState({ busy: false, error: '' });
    useEffect(() => { MaterialService.listMaterials().then(setMaterials).catch(() => setMaterials([])); }, []);
    const pickFromDrive = async () => {
        setUpload({ busy: true, error: '' });
        try {
            const [file] = await pickDriveFiles();
            if (file) {
                const m = await MaterialService.addDriveMaterial(file, f.subject, student.grade || '');
                setMaterials(list => [m, ...list.filter(x => x.id !== m.id)]);
                setMaterialId(String(m.id));
            }
            setUpload({ busy: false, error: '' });
        } catch (err) {
            setUpload({ busy: false, error: friendlyError(err, '從雲端選取失敗，請再試一次') });
        }
    };
    // 只列這堂課科目的教材（教材的科目從檔名自動判斷，猜錯在教材庫改）：上國文課就不用看到其他科目的。
    // 分成「教材」和「考卷」兩組，剛從雲端選的那份就算科目不同也留著
    const sameSubject = materials.filter(m => coreSubject(m.subject) === f.subject || String(m.id) === materialId);
    const books = sameSubject.filter(m => m.kind !== 'exam'), papers = sameSubject.filter(m => m.kind === 'exam');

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

    // 這位學生同一天已經有的課（台灣時間同一天）：先在表單上提醒，老師看過還按「下一步」就代表確定要再加一堂
    const sameDay = existing.filter(c => toDateInput(new Date(c.start)) === f.date);
    const isPast = !Number.isNaN(startOf().getTime()) && startOf().getTime() < Date.now() - 5 * 60000;

    const submit = (e) => {
        e.preventDefault();
        const start = startOf();
        const end = endOf();
        if (isPast) return;
        const location = f.mode === 'offline' ? f.location.trim() : '';
        if (location) localStorage.setItem(placeKey, location);
        onSubmit({ student_id: student.id, subject: f.subject, title: f.title || f.subject, start: start.toISOString(), end: end.toISOString(), mode: f.mode,
                   ...(location && { location }), ...(sameDay.length && { allow_same_day: true }),
                   ...(materialId === NO_MATERIAL ? { no_material: true } : materialId && { material_id: materialId }) },
                 materials.find(m => String(m.id) === materialId));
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
                {f.mode === 'offline' && (
                    <label className="block text-xs font-sans text-[#8299A8]">上課地點
                        <div className="relative">
                            <MapPin className="w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 text-[#B3B0A6]" />
                            <input className={`${input} pl-8`} value={f.location} onChange={set('location')} required maxLength={200}
                                   placeholder="例如：學生家（新北市新莊區中正路 510 號）" />
                        </div>
                    </label>
                )}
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
                            <option value="">— 先不指定（今天的課會提醒你選）—</option>
                            <option value={NO_MATERIAL}>這堂不用教材（螢幕分享／口頭講解）</option>
                            {books.length > 0 && (
                                <optgroup label={`${f.subject}的教材`}>
                                    {books.map(m => <option key={m.id} value={String(m.id)}>{m.filename}{m.grade ? `［${m.grade}］` : ''}</option>)}
                                </optgroup>
                            )}
                            {papers.length > 0 && (
                                <optgroup label={`${f.subject}的考卷`}>
                                    {papers.map(m => <option key={m.id} value={String(m.id)}>{m.filename}{m.grade ? `［${m.grade}］` : ''}</option>)}
                                </optgroup>
                            )}
                        </select>
                        <button type="button" onClick={pickFromDrive} disabled={upload.busy} title="從你的 Google 雲端選一份，也會加進教材庫"
                                className="flex items-center gap-1 px-3 rounded-lg border border-[#B3B0A6] text-[#5D5963] text-xs whitespace-nowrap hover:bg-[#F4F4F1] disabled:opacity-50">
                            {upload.busy ? <Loader className="w-3.5 h-3.5 animate-spin" /> : <Cloud className="w-3.5 h-3.5" />}
                            {upload.busy ? '選取中…' : '從雲端選'}
                        </button>
                    </div>
                    {upload.error && <div className="text-[#BA8781] mt-1">{upload.error}</div>}
                    {sameSubject.length === 0 && !upload.error && <div className="text-[#B3B0A6] mt-1 flex items-center gap-1"><BookOpen className="w-3 h-3" />教材庫還沒有{f.subject}的教材，可以按「從雲端選」加一份</div>}
                </div>
                {isPast && (
                    <div className="flex items-start gap-1.5 text-xs font-sans text-[#BA8781] bg-[#BA8781]/10 rounded-lg px-3 py-2">
                        <AlertTriangle className="w-3.5 h-3.5 flex-shrink-0 mt-px" />
                        這個時間已經過了（{f.date} {f.time}），請確認日期和上午／下午有沒有選錯。
                    </div>
                )}
                {sameDay.length > 0 && !isPast && (
                    <div className="flex items-start gap-1.5 text-xs font-sans text-[#9A6B2F] bg-[#E5D298]/30 rounded-lg px-3 py-2">
                        <AlertTriangle className="w-3.5 h-3.5 flex-shrink-0 mt-px" />
                        {student.name} 這天已經有課：{sameDay.map(c => `${fmtTime(c.start)}–${fmtTime(c.end)} ${c.subject}`).join('、')}。按「下一步」就是確定同一天再加一堂。
                    </div>
                )}
                {error && (
                    <div className="text-xs font-sans text-[#BA8781] bg-[#BA8781]/10 rounded-lg px-3 py-2">
                        {friendlyError(error)}{error.data?.hint && <div className="text-[#8299A8] mt-0.5">{error.data.hint}</div>}
                    </div>
                )}
                {clash.length > 0 ? (
                    <div className="flex items-start gap-1.5 text-xs font-sans text-[#9A6B2F] bg-[#E5D298]/30 rounded-lg px-3 py-2">
                        <AlertTriangle className="w-3.5 h-3.5 flex-shrink-0 mt-px" />
                        這段時間你的 Google 日曆是「忙碌」（{clash.map(b => `${fmtTime(b.start)}–${fmtTime(b.end)}`).join('、')}），確定還要排嗎？
                    </div>
                ) : !calReady && (
                    <p className="text-[12.5px] font-sans text-[#B3B0A6]">到「行事曆」連接 Google 日曆，排課時就會提醒你和私人行程撞時間。</p>
                )}
                <div className="flex justify-end gap-2 pt-1">
                    <Btn type="button" variant="ghost" onClick={onCancel}>取消</Btn>
                    <Btn type="submit" disabled={isPast}>新增課程</Btn>
                </div>
            </form>
        </div>
    );
}
