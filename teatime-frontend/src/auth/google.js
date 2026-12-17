// ======================================================================
// 檔案：teatime-frontend/src/auth/google.js
// 這是什麼：所有和 Google 有關的瀏覽器端程式：
//   1. 用 Google 登入（Sign in with Google）→ 交給後端 /api/auth/google 換 TeaTime 的登入憑證
//   2. 連接 Google 日曆（一定要「忙碌時段」；老師同意的話也讀行程地點）→ 排課時避開老師有事的時間、排新學生算交通時間
//   3. Google 雲端硬碟：用 Google Picker 選教材、下載教材內容
// 對應課程（PPT）：
//   【第 9 週 P10】身分驗證；【第 11 週 P58–P59】OAuth 授權與信任
//   【第 9 週 P33】最小權限：日曆平常只用 freebusy（行程地點老師可以不勾）、雲端只要 drive.file（只看得到老師自己選的檔案）
// ======================================================================
import { callTool, getActor } from '../mcp/client.js';

// 用 Google 登入（Sign in with Google）。
// 按鈕由 Google 的 GIS 畫，按下去選 Gmail 帳號，Google 回傳一張 ID token（credential），
// 再交給後端 /api/auth/google 驗證：第一次登入會自動建帳號，回傳使用者資料和登入憑證（session）。

let gisPromise = null;
function loadGis() {
    if (window.google?.accounts?.id) return Promise.resolve();
    if (!gisPromise) {
        gisPromise = new Promise((resolve, reject) => {
            const s = document.createElement('script');
            s.src = 'https://accounts.google.com/gsi/client';
            s.async = true;
            s.onload = resolve;
            s.onerror = () => { gisPromise = null; reject(new Error('載入 Google 登入失敗，請確認網路連線')); };
            document.head.append(s);
        });
    }
    return gisPromise;
}

// 用戶端 ID 放在後端 .env 的 GOOGLE_CLIENT_ID，老師端和星星助教共用
export async function googleClientId() {
    const res = await fetch('/api/auth/config').catch(() => null);
    if (!res?.ok) throw new Error('連不到後端，Google 登入暫時不能用');
    return (await res.json()).googleClientId || '';
}

/** 在 el 裡畫出「用 Google 登入」按鈕；選好帳號後呼叫 onCredential(ID token) */
// ---- 1. Google 登入按鈕 ----
export async function renderGoogleButton(el, clientId, onCredential) {
    await loadGis();
    window.google.accounts.id.initialize({
        client_id: clientId,
        callback: (r) => onCredential(r.credential),
        ux_mode: 'popup',
        auto_select: false,
    });
    window.google.accounts.id.renderButton(el, {
        type: 'standard', theme: 'outline', size: 'large', shape: 'pill',
        text: 'continue_with', locale: 'zh-TW', width: Math.min(el.clientWidth || 320, 400),
    });
}

// ---- 連接 Google 日曆、雲端：只能連接登入 TeaTime 的那個 Google 帳號 ----
// 授權視窗會預先選好登入的帳號；老師如果換選別的帳號，拿到 token 後比對 email，不一樣就撤銷、不讓它連。
// 訪客沒有 Google 帳號，不能連接。
function signedInEmail() {
    try { return (JSON.parse(sessionStorage.getItem('teatime_user'))?.email || '').toLowerCase(); } catch { return ''; }
}

// scope → { value, exp, email }。存在這個分頁的 sessionStorage：重新整理、進出上課頁不用再授權一次，
// 關掉分頁就沒了；token 本身一小時就失效，也只在瀏覽器裡，不會傳到 TeaTime 後端。
const TOKENS_KEY = 'teatime_google_tokens';
const tokens = (() => { try { return JSON.parse(sessionStorage.getItem(TOKENS_KEY)) || {}; } catch { return {}; } })();
const saveTokens = () => { try { sessionStorage.setItem(TOKENS_KEY, JSON.stringify(tokens)); } catch { /* 無痕模式存不了，就只記在記憶體 */ } };
const tokenValid = (scope) => {
    const t = tokens[scope];
    return !!t && t.exp > Date.now() && t.email === signedInEmail();
};

/** 登出時呼叫：把這個分頁記住的 Google 授權全部撤銷 */
export function forgetGoogleTokens() {
    calendar = { connected: false, email: null, owner: '', events: false };
    for (const k of Object.keys(tokens)) {
        try { window.google?.accounts?.oauth2?.revoke(tokens[k].value); } catch { /* 撤銷失敗也沒關係，一小時後自己會失效 */ }
        delete tokens[k];
    }
    saveTokens();
}

async function requestToken(scope, what) {
    if (tokenValid(scope)) return tokens[scope].value;
    const email = signedInEmail();
    if (!email) throw new Error(`要先用 Google 登入 TeaTime，才能連接你的${what}（訪客模式不能連接）`);
    const clientId = await googleClientId();
    if (!clientId) throw new Error('Google 登入還沒開放，請聯絡系統管理員。');
    await loadGis();
    const r = await new Promise((resolve, reject) => {
        const client = window.google.accounts.oauth2.initTokenClient({
            client_id: clientId,
            // email：只是為了確認授權的是哪個帳號，不會拿來做別的事
            scope: `${scope} email`,
            hint: email,
            callback: (res) => res.error
                ? reject(new Error(res.error === 'access_denied' ? `你沒有同意讓 TeaTime 讀取${what}` : `Google 授權失敗：${res.error}`))
                : resolve(res),
            error_callback: (e) => reject(new Error(e.type === 'popup_closed' ? '授權視窗被關掉了，請再按一次' : e.type === 'popup_failed_to_open' ? '授權視窗被瀏覽器擋住了，請允許這個網站開啟彈出式視窗' : 'Google 授權失敗')),
        });
        client.requestAccessToken();
    });
    // 問 Google 這張 token 是哪個帳號、有哪些權限
    const info = await fetch(`https://oauth2.googleapis.com/tokeninfo?access_token=${encodeURIComponent(r.access_token)}`)
        .then(x => (x.ok ? x.json() : null)).catch(() => null);
    const tokenEmail = (info?.email || '').toLowerCase();
    if (tokenEmail !== email) {
        try { window.google.accounts.oauth2.revoke(r.access_token); } catch { /* 撤銷失敗也沒關係 */ }
        throw new Error(tokenEmail
            ? `你選的是 ${tokenEmail}，只能連接登入 TeaTime 的帳號 ${email}，請再按一次並選這個帳號`
            : '沒辦法確認授權的是哪個 Google 帳號，請再按一次');
    }
    if (!(info.scope || '').split(' ').includes(scope)) {
        throw new Error(`授權時沒有勾選讀取${what}的權限，請再按一次並勾選`);
    }
    tokens[scope] = { value: r.access_token, exp: Date.now() + (Number(r.expires_in) - 60) * 1000, email };
    saveTokens();
    return r.access_token;
}

// ---- Google 日曆 ----
// 一定要的：「有空／忙碌」（calendar.freebusy）——看得到某段時間老師忙不忙，排課時避開。
// 老師可以不勾的：「讀行程」（calendar.events.readonly＋calendar.calendarlist.readonly）——AI 助理排新學生時，
//   才知道老師前一個行程在哪（例如學校上課到 17:00），用 Google 地圖算交通時間；只在那次計算用，後端不存。
// 兩種都不能改老師的日曆。連接一次就好：Google 給的一次性授權碼交給後端，後端換成長期授權、加密保存，之後登入就不用再連。
// 只能連接登入 TeaTime 的那個 Google 帳號（後端會比對 email）。
// 訪客示範老師（王老師）沒有 Google 登入、不能自己連接；資料庫裡有幫他接好的日曆時（demo 用），
// 改從 MCP 問：get_travel_settings 看有沒有連接、list_classes 的 googleBusy 拿忙碌時段（後端一樣只給時間）。
const FREEBUSY_SCOPE = 'https://www.googleapis.com/auth/calendar.freebusy';
const EVENTS_SCOPES = 'https://www.googleapis.com/auth/calendar.events.readonly https://www.googleapis.com/auth/calendar.calendarlist.readonly';
let calendar = { connected: false, email: null, owner: '', events: false, demo: false };
const isGuestTeacher = () => !signedInEmail() && getActor().role === 'teacher';

function sessionHeader() {
    try { return { 'X-TeaTime-Session': JSON.parse(sessionStorage.getItem('teatime_user'))?.session || '' }; } catch { return {}; }
}

async function calendarApi(path, body) {
    const res = await fetch(`/api/google/calendar/${path}`, {
        method: body === undefined ? 'GET' : 'POST',
        headers: { 'Content-Type': 'application/json', ...sessionHeader() },
        body: body === undefined ? undefined : JSON.stringify(body),
    }).catch(() => null);
    if (!res) throw new Error('連不到伺服器，請稍後再試。');
    const data = await res.json().catch(() => null);
    if (res.status === 409 && path !== 'connect') calendar = { connected: false, email: null, owner: signedInEmail(), events: false }; // 授權被取消或失效
    if (!res.ok) throw new Error(data?.detail || 'Google 日曆暫時不能用，請稍後再試。');
    return data;
}

export const freeBusyConnected = () => calendar.connected && calendar.owner === signedInEmail();
/** 老師有沒有讓 TeaTime 讀行程的時間和地點（排新學生算交通時間用） */
export const calendarEventsAllowed = () => freeBusyConnected() && calendar.events;
/** 訪客示範老師用的是事先接好的日曆：畫面不顯示「取消連接」（訪客不能改） */
export const calendarIsDemo = () => freeBusyConnected() && calendar.demo;

/** 問後端這位老師之前有沒有連接過 Google 日曆（登入後、打開行事曆時呼叫） */
export async function loadCalendarStatus() {
    const owner = signedInEmail();
    if (!owner && isGuestTeacher()) {
        const g = await callTool('calendar', 'get_travel_settings', {}).then(r => r.googleCalendar).catch(() => null);
        calendar = { connected: !!g?.connected, email: null, owner, events: !!g?.events, demo: true };
        return calendar.connected;
    }
    if (!owner) { calendar = { connected: false, email: null, owner, events: false }; return false; }
    const s = await calendarApi('status').catch(() => ({ connected: false }));
    calendar = { connected: !!s.connected, email: s.email || null, owner, events: !!s.events };
    return calendar.connected;
}

/** 跳出 Google 授權視窗，請老師同意讀取「有空／忙碌」（和「讀行程地點」，老師可以不勾）；同意後交給後端保存。
 *  回傳 { events }：老師有沒有同意讀行程地點 */
// ---- 2. Google 日曆：老師按「連接」時跳授權視窗，授權碼交給後端保存 ----
export async function connectFreeBusy() {
    const email = signedInEmail();
    if (!email) throw new Error('要先用 Google 登入 TeaTime，才能連接你的 Google 日曆（訪客模式不能連接）');
    const clientId = await googleClientId();
    if (!clientId) throw new Error('Google 登入還沒開放，請聯絡系統管理員。');
    await loadGis();
    const code = await new Promise((resolve, reject) => {
        window.google.accounts.oauth2.initCodeClient({
            client_id: clientId,
            scope: `${FREEBUSY_SCOPE} ${EVENTS_SCOPES} email`, // email 只用來確認授權的是哪個帳號
            ux_mode: 'popup',
            // 每次都請 Google 重新給長期授權：之前只給過忙碌時段的老師，加勾「讀行程」後後端才拿得到新的權限
            prompt: 'consent',
            login_hint: email,
            callback: (r) => r.error
                ? reject(new Error(r.error === 'access_denied' ? '你沒有同意讀取 Google 日曆的忙碌時段' : `Google 授權失敗：${r.error}`))
                : resolve(r.code),
            error_callback: (e) => reject(new Error(e.type === 'popup_closed' ? '授權視窗被關掉了，請再按一次' : e.type === 'popup_failed_to_open' ? '授權視窗被瀏覽器擋住了，請允許這個網站開啟彈出式視窗' : 'Google 授權失敗')),
        }).requestCode();
    });
    const r = await calendarApi('connect', { code });
    calendar = { connected: true, email: r.email, owner: email, events: !!r.events };
    return { events: !!r.events };
}

/** 取消連接：後端向 Google 撤銷授權並刪除 */
export async function disconnectFreeBusy() {
    await calendarApi('disconnect', {});
    calendar = { connected: false, email: null, owner: signedInEmail(), events: false };
}

// 把 Google API 的錯誤翻成看得懂的話：最常見的是專案沒開那支 API，或授權時沒勾到權限
async function googleErrorText(res, prefix, apiName) {
    const body = await res.json().catch(() => null);
    const err = body?.error || {};
    const reasons = [err.status, ...(err.details || []).map(d => d.reason), ...(err.errors || []).map(e => e.reason)].filter(Boolean).join(' ');
    if (/SERVICE_DISABLED|accessNotConfigured/.test(reasons)) console.warn('[TeaTime] Google API 還沒啟用：', apiName); return `${prefix}：這個功能還沒開放，請聯絡系統管理員`;
    if (/insufficientPermissions|ACCESS_TOKEN_SCOPE_INSUFFICIENT/.test(reasons)) return `${prefix}：授權時沒有勾選需要的權限，請重新連接並勾選`;
    console.warn('[TeaTime] Google 錯誤：', res.status, err); return `${prefix}，請稍後再試`;
}

/** 讀老師在這段時間的忙碌時段：[{ start, end }]；還沒連接時回傳 null */
export async function fetchBusy(timeMin, timeMax) {
    if (!freeBusyConnected()) return null;
    if (calendar.demo) {
        const r = await callTool('calendar', 'list_classes', {
            date_from: new Date(timeMin).toISOString(), date_to: new Date(timeMax).toISOString(), include_google_busy: true });
        const gb = r.googleBusy;
        if (gb && !Array.isArray(gb)) throw new Error(gb.error || 'Google 日曆暫時讀不到，請稍後再試。');
        return (gb || []).map(b => ({ start: b.start, end: b.end }));
    }
    const r = await calendarApi('busy', { timeMin: new Date(timeMin).toISOString(), timeMax: new Date(timeMax).toISOString() });
    return r.busy || [];
}

/** 把 Google 的 ID token 交給後端驗證，回傳 { user, session } */
// 把 Google 的 ID token 交給後端驗證，換回 TeaTime 的登入憑證（session）
export async function signInWithGoogle(credential, role = 'teacher') {
    const res = await fetch('/api/auth/google', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ credential, role }),
    }).catch(() => null);
    if (!res) throw new Error('連不到伺服器，請稍後再試。');
    const body = await res.json().catch(() => null);
    if (!res.ok) throw new Error(body?.detail || 'Google 登入失敗，請稍後再試。');
    return body;
}

// ---- Google 雲端硬碟：老師從自己的雲端選教材（Google Picker）----
// 權限只用 drive.file：TeaTime 只能讀老師在選擇器裡親手選的檔案，看不到雲端硬碟裡的其他東西。
// 檔案留在老師的雲端，後端只記檔名和檔案 ID；要用時瀏覽器用老師的授權下載，轉成文字後就丟掉。
// token 和行事曆一樣只放在這個分頁的記憶體裡。
const DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive.file';

async function googleConfig() {
    const res = await fetch('/api/auth/config').catch(() => null);
    if (!res?.ok) throw new Error('連不到伺服器，請稍後再試。');
    return res.json();
}

const driveAccessToken = () => requestToken(DRIVE_SCOPE, '選取的 Google 雲端檔案');
/** 這個分頁已經有雲端的授權了嗎？沒有的話要等老師按按鈕才能跳授權視窗（不是按出來的彈出視窗會被瀏覽器擋掉） */
export const driveReady = () => tokenValid(DRIVE_SCOPE);

let pickerPromise = null;
function loadPicker() {
    if (window.google?.picker) return Promise.resolve();
    if (!pickerPromise) {
        pickerPromise = new Promise((resolve, reject) => {
            const done = () => window.gapi.load('picker', { callback: resolve, onerror: () => reject(new Error('載入 Google 檔案選擇器失敗')) });
            if (window.gapi) return done();
            const s = document.createElement('script');
            s.src = 'https://apis.google.com/js/api.js';
            s.async = true;
            s.onload = done;
            s.onerror = () => { pickerPromise = null; reject(new Error('載入 Google 檔案選擇器失敗，請確認網路連線')); };
            document.head.append(s);
        });
    }
    return pickerPromise;
}

// 教材可以是 PDF、Word、純文字，或 Google 文件（會轉成 Word 再讀）
const GOOGLE_DOC = 'application/vnd.google-apps.document';
const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const PICKABLE = ['application/pdf', DOCX, 'text/plain', 'text/markdown', GOOGLE_DOC];

/** 打開 Google 的檔案選擇器，回傳老師選的檔案 [{ id, name, mimeType, sizeBytes }]；按取消回傳 [] */
// ---- 3. Google 雲端：打開檔案選擇器 ----
export async function pickDriveFiles() {
    const { googleClientId: clientId, googleApiKey: apiKey, googleAppId: appId } = await googleConfig();
    if (!clientId) throw new Error('Google 登入還沒開放，請聯絡系統管理員。');
    if (!apiKey || !appId) throw new Error('Google 雲端功能還沒開放，請聯絡系統管理員。');
    const token = await driveAccessToken();
    await loadPicker();
    const { picker } = window.google;
    return new Promise((resolve) => {
        const view = new picker.DocsView(picker.ViewId.DOCS).setMimeTypes(PICKABLE.join(',')).setIncludeFolders(true).setSelectFolderEnabled(false);
        new picker.PickerBuilder()
            .addView(view)
            .enableFeature(picker.Feature.MULTISELECT_ENABLED)
            .setOAuthToken(token)
            .setDeveloperKey(apiKey)
            .setAppId(appId)
            .setLocale('zh-TW')
            .setTitle('選擇要匯入教材庫的檔案')
            .setCallback((data) => {
                if (data.action === picker.Action.PICKED) {
                    resolve(data.docs.map(d => ({ id: d.id, name: d.name, mimeType: d.mimeType, sizeBytes: d.sizeBytes ? Number(d.sizeBytes) : null })));
                } else if (data.action === picker.Action.CANCEL) resolve([]);
            })
            .build()
            .setVisible(true);
    });
}

/** 從老師的 Google 雲端下載一個檔案，回傳 { blob, filename }（Google 文件會轉成 Word） */
export async function downloadDriveFile({ driveFileId, mimeType, filename }) {
    const token = await driveAccessToken();
    const isDoc = mimeType === GOOGLE_DOC;
    const url = isDoc
        ? `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(driveFileId)}/export?mimeType=${encodeURIComponent(DOCX)}`
        : `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(driveFileId)}?alt=media`;
    const res = await fetch(url, { headers: { Authorization: `Bearer ${token}` } }).catch(() => null);
    if (!res) throw new Error('連不到 Google 雲端，請確認網路連線');
    if (res.status === 401) { delete tokens[DRIVE_SCOPE]; saveTokens(); throw new Error('Google 授權過期了，請再試一次'); }
    if (res.status === 404) throw new Error(`讀不到「${filename}」：檔案可能被刪除、移走，或不是用這個 Google 帳號匯入的`);
    if (!res.ok) throw new Error(await googleErrorText(res, `從 Google 雲端讀取「${filename}」失敗`, 'Google Drive API'));
    // 後端用副檔名判斷格式，Google 文件和沒有副檔名的檔案補上
    const ext = isDoc ? '.docx' : mimeType === 'application/pdf' ? '.pdf' : mimeType === DOCX ? '.docx' : '.txt';
    const name = /\.(pdf|docx|txt|md)$/i.test(filename) && !isDoc ? filename : filename + ext;
    return { blob: await res.blob(), filename: name };
}
