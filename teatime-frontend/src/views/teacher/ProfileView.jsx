// ======================================================================
// 檔案：teatime-frontend/src/views/teacher/ProfileView.jsx
// 這是什麼：老師的個人檔案：登入狀態、Google 日曆連接、排課交通設定（住家地址、怎麼移動）、上課提醒設定、登出。
// ======================================================================
import { useEffect, useState } from 'react';
import { Mail, Bell, LogOut, CheckCircle2, BellRing, RotateCcw, MapPin } from 'lucide-react';
import { callTool } from '../../mcp/client.js';
import { friendlyError } from '../../errors.js';
import GoogleSignInButton from '../../auth/GoogleSignInButton.jsx';
import { isDemoTeacher, resetDemo } from '../../demoReset.js';
import { FIXED_LEAD, EXTRA_CHOICES } from '../../reminders.js';
import { PageHeader, Btn } from './ui.jsx';

// 個人檔案：Gmail 綁定、上課提醒、登出
export default function ProfileView({ user, reminder, onReminderChange, onLogin, onLogout }) {
    const [note, setNote] = useState('');
    const notifySupported = 'Notification' in window;
    const [permission, setPermission] = useState(notifySupported ? Notification.permission : 'unsupported');

    const askPermission = async () => {
        if (!notifySupported || Notification.permission !== 'default') return;
        setPermission(await Notification.requestPermission());
    };
    const toggle = async () => {
        const enabled = !reminder.enabled;
        onReminderChange({ ...reminder, enabled });
        if (enabled) await askPermission();
        setNote(enabled ? `已開啟：開課前 ${FIXED_LEAD} 分鐘一定會提醒你。` : '已關閉上課提醒。');
    };
    const setExtra = (e) => {
        const v = e.target.value ? Number(e.target.value) : null;
        onReminderChange({ ...reminder, extraMinutes: v });
        setNote(v ? `除了 ${FIXED_LEAD} 分鐘前，開課前 ${v >= 60 ? `${v / 60} 小時` : `${v} 分鐘`}也會提醒你。` : `只在開課前 ${FIXED_LEAD} 分鐘提醒。`);
    };

    const card = 'morandi-card p-5';
    const row = 'flex items-start gap-3';
    return (
        <div className="max-w-2xl mx-auto space-y-4">
            <PageHeader title="個人檔案" desc="帳號綁定、上課提醒" />

            {/* Gmail 綁定 */}
            <div className={card}>
                <div className={row}>
                    <span className="w-10 h-10 rounded-full bg-[#8299A8]/10 text-[#8299A8] flex items-center justify-center flex-shrink-0"><Mail className="w-5 h-5" /></span>
                    <div className="flex-1 min-w-0">
                        <div className="font-bold text-[#5D5963]">Gmail 綁定</div>
                        {user.email ? (
                            <>
                                <div className="flex items-center gap-1.5 mt-1 text-sm font-sans text-[#5D5963]">
                                    <CheckCircle2 className="w-4 h-4 text-[#5E8A62]" />已綁定 <span className="font-medium truncate">{user.email}</span>
                                </div>
                                <p className="text-xs font-sans text-[#B3B0A6] mt-1">用這個 Google 帳號登入 TeaTime；Google 日曆和雲端教材也只能連接這個帳號。</p>
                            </>
                        ) : (
                            <>
                                <p className="text-sm font-sans text-[#8299A8] mt-1">你現在是訪客，還沒有綁定 Gmail。綁定後才能連接 Google 日曆、從雲端匯入教材，資料也會記在你自己的帳號。</p>
                                <div className="mt-3 max-w-xs"><GoogleSignInButton role="teacher" onLogin={onLogin} /></div>
                            </>
                        )}
                    </div>
                </div>
            </div>

            {/* 排課交通設定：AI 助理排新學生時算交通時間用 */}
            <TravelSettingsCard card={card} row={row} />

            {/* 上課提醒 */}
            <div className={card}>
                <div className={row}>
                    <span className="w-10 h-10 rounded-full bg-[#E5D298]/30 text-[#9A8540] flex items-center justify-center flex-shrink-0"><Bell className="w-5 h-5" /></span>
                    <div className="flex-1 min-w-0">
                        <div className="flex items-center justify-between gap-3">
                            <div className="font-bold text-[#5D5963]">上課提醒</div>
                            <button role="switch" aria-checked={reminder.enabled} aria-label="開啟上課提醒" onClick={toggle}
                                    className={`relative w-11 h-6 rounded-full transition-colors flex-shrink-0 ${reminder.enabled ? 'bg-[#9CB39E]' : 'bg-[#D9D6CF]'}`}>
                                <span className={`absolute top-0.5 w-5 h-5 rounded-full bg-white shadow transition-all ${reminder.enabled ? 'left-[22px]' : 'left-0.5'}`} />
                            </button>
                        </div>
                        <p className="text-sm font-sans text-[#8299A8] mt-1">開啟後，開課前 {FIXED_LEAD} 分鐘一定會提醒你（這時候也剛好可以按「上課」）。</p>

                        {reminder.enabled && (
                            <div className="mt-3 space-y-2">
                                <label className="flex flex-wrap items-center gap-2 text-sm font-sans text-[#5D5963]">
                                    另外再提醒一次：
                                    <select value={reminder.extraMinutes || ''} onChange={setExtra}
                                            className="border border-[#B3B0A6] rounded-lg px-2.5 py-1.5 text-sm font-sans focus:outline-none focus:border-[#8299A8] bg-white">
                                        <option value="">不用</option>
                                        {EXTRA_CHOICES.map(m => <option key={m} value={m}>開課前 {m >= 60 ? `${m / 60} 小時` : `${m} 分鐘`}</option>)}
                                    </select>
                                </label>
                                <div className="flex items-start gap-1.5 text-xs font-sans text-[#B3B0A6]">
                                    <BellRing className="w-3.5 h-3.5 flex-shrink-0 mt-px" />
                                    {permission === 'granted' ? 'TeaTime 開著的時候，會在畫面右上角和電腦的通知跳出提醒。'
                                        : permission === 'denied' ? '瀏覽器擋掉了通知，只會在 TeaTime 畫面右上角提醒；要電腦通知，請到瀏覽器的網站設定允許通知。'
                                        : permission === 'unsupported' ? '這個瀏覽器不支援通知，只會在 TeaTime 畫面右上角提醒。'
                                        : <span>TeaTime 開著的時候會在畫面右上角提醒。<button onClick={askPermission} className="underline text-[#8299A8]">也要電腦通知</button></span>}
                                </div>
                            </div>
                        )}
                        {note && <p className="text-xs font-sans text-[#5E8A62] mt-2">{note}</p>}
                    </div>
                </div>
            </div>

            {/* 訪客王老師：把示範資料重設成 demo 劇本的樣子 */}
            {isDemoTeacher(user) && <DemoResetCard card={card} />}

            {/* 登出 */}
            <div className={card}>
                <div className="flex items-center justify-between gap-3">
                    <div>
                        <div className="font-bold text-[#5D5963]">登出</div>
                        <p className="text-sm font-sans text-[#8299A8] mt-1">登出後要重新用 Google 登入；已連接的 Google 日曆會保留。</p>
                    </div>
                    <Btn variant="ghost" onClick={onLogout}><LogOut className="w-4 h-4" />登出</Btn>
                </div>
            </div>
        </div>
    );
}

// 排課交通設定（calendar/get_travel_settings、save_travel_settings）：
//   住家地址：線上課在家上、那天前面沒有行程時從家裡出發；怎麼移動：Google 地圖用哪一種方式算時間
function TravelSettingsCard({ card, row }) {
    const [s, setS] = useState(null);
    const [home, setHome] = useState('');
    const [mode, setMode] = useState('transit');
    const [msg, setMsg] = useState(null);
    const [busy, setBusy] = useState(false);
    useEffect(() => {
        callTool('calendar', 'get_travel_settings', {})
            .then(r => { setS(r); setHome(r.homeAddress || ''); setMode(r.travelMode); })
            .catch(e => setMsg({ ok: false, text: friendlyError(e) }));
    }, []);
    const save = async () => {
        setBusy(true); setMsg(null);
        try {
            const r = await callTool('calendar', 'save_travel_settings', { home_address: home.trim(), travel_mode: mode });
            setS(x => ({ ...x, ...r }));
            setMsg({ ok: true, text: `已儲存。AI 助理排新學生時會用「${r.travelModeLabel}」算交通時間${r.homeAddress ? '，線上課當作在家上' : ''}。` });
        } catch (e) { setMsg({ ok: false, text: friendlyError(e) }); }
        finally { setBusy(false); }
    };
    const input = 'border border-[#B3B0A6] rounded-lg px-2.5 py-1.5 text-sm font-sans focus:outline-none focus:border-[#8299A8] bg-white';
    const changed = s && (home.trim() !== (s.homeAddress || '') || mode !== s.travelMode);
    return (
        <div className={card}>
            <div className={row}>
                <span className="w-10 h-10 rounded-full bg-[#9CB39E]/15 text-[#5E8A62] flex items-center justify-center flex-shrink-0"><MapPin className="w-5 h-5" /></span>
                <div className="flex-1 min-w-0">
                    <div className="font-bold text-[#5D5963]">排課交通設定</div>
                    <p className="text-sm font-sans text-[#8299A8] mt-1">
                        在 AI 助理問「我要接新學生，在○○上課，哪幾天可以？」時，會看你前後的行程在哪，用 Google 地圖算過去要多久。
                    </p>
                    {!s && !msg && <p className="text-xs font-sans text-[#B3B0A6] mt-2">讀取中…</p>}
                    {s && (
                        <div className="mt-3 space-y-2">
                            <label className="block text-sm font-sans text-[#5D5963]">
                                <span className="block text-xs text-[#8299A8] mb-1">住家地址（線上課在家上、那天前面沒有行程時從家裡出發）</span>
                                <input className={`${input} w-full`} value={home} maxLength={200} onChange={e => setHome(e.target.value)} placeholder="例如：新北市新莊區中正路 510 號（寫到路名或附近地標也可以）" />
                            </label>
                            <label className="flex flex-wrap items-center gap-2 text-sm font-sans text-[#5D5963]">
                                平常怎麼過去：
                                <select className={input} value={mode} onChange={e => setMode(e.target.value)}>
                                    {s.modes.map(m => <option key={m.id} value={m.id}>{m.label}</option>)}
                                </select>
                                <span className="flex-1" />
                                <Btn className="!py-1.5 text-xs" disabled={busy || !changed} onClick={save}>{busy ? '儲存中…' : '儲存'}</Btn>
                            </label>
                            <p className="text-xs font-sans text-[#B3B0A6]">
                                Google 日曆：{!s.googleCalendar.connected ? '還沒連接（到「行事曆」連接，學校課表等行程才會算進來）'
                                    : s.googleCalendar.events ? '已連接，讀得到行程地點' : '已連接，但只看得到忙碌時段（到「行事曆」按「讓 TeaTime 讀行程地點」，交通時間才會準）'}
                                {!s.mapsReady && '。Google 地圖還沒設定好，交通時間會先抓 30 分鐘（請組員看系統健康檢查頁）'}
                            </p>
                            <p className="text-xs font-sans text-[#B3B0A6]">住家地址只有你自己看得到，只用來問 Google 地圖交通時間。</p>
                        </div>
                    )}
                    {msg && <p className={`text-xs font-sans mt-2 ${msg.ok ? 'text-[#5E8A62]' : 'text-[#BA8781]'}`}>{msg.text}</p>}
                </div>
            </div>
        </div>
    );
}

// 重設示範資料：課表、上課紀錄、作業、學生提問、家長訊息、段考成績全部回到劇本（時間對齊今天）。題庫和教材庫不動。
function DemoResetCard({ card }) {
    const [busy, setBusy] = useState(false);
    const [msg, setMsg] = useState(null);
    const run = async () => {
        if (!window.confirm('要把王老師的示範資料重設回 demo 劇本嗎？\n剛剛在 demo 中新增或修改的作業、交卷、課程、訊息都會清掉（題庫和教材庫不會動）。')) return;
        setBusy(true); setMsg(null);
        try {
            const r = await resetDemo(true);
            setMsg({ ok: true, text: r.message + (r.reset ? '頁面會重新整理。' : '') });
            if (r.reset) setTimeout(() => window.location.reload(), 1200); // 登入狀態會保留，重新讀一次最新資料
        } catch (e) { setMsg({ ok: false, text: e.message }); }
        finally { setBusy(false); }
    };
    return (
        <div className={card}>
            <div className="flex items-center justify-between gap-3">
                <div>
                    <div className="font-bold text-[#5D5963]">重設示範資料</div>
                    <p className="text-sm font-sans text-[#8299A8] mt-1">
                        把課表、上課紀錄、作業、學生提問、家長訊息恢復成 demo 劇本，日期對齊今天。訪客老師登入時也會自動重設（10 分鐘內重設過就跳過）。
                    </p>
                </div>
                <Btn variant="ghost" className="flex-shrink-0 whitespace-nowrap" onClick={run} disabled={busy}><RotateCcw className="w-4 h-4" />{busy ? '重設中…' : '重設'}</Btn>
            </div>
            {msg && <p className={`text-xs font-sans mt-2 ${msg.ok ? 'text-[#5E8A62]' : 'text-[#BA8781]'}`}>{msg.text}</p>}
        </div>
    );
}
