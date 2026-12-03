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

/** 把 Google 的 ID token 交給後端驗證，回傳 { user, session } */
export async function signInWithGoogle(credential, role = 'teacher') {
    const res = await fetch('/api/auth/google', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ credential, role }),
    }).catch(() => null);
    if (!res) throw new Error('連不到後端，請確認 backend-py 有在執行');
    const body = await res.json().catch(() => null);
    if (!res.ok) throw new Error(body?.detail || `Google 登入失敗（${res.status}）`);
    return body;
}
