// ======================================================================
// 檔案：teatime-frontend/src/auth/GoogleSignInButton.jsx
// 這是什麼：「用 Google 登入」按鈕（React 元件）。登入成功後回傳使用者資料和登入憑證給 onLogin。
//          後端還沒設定 GOOGLE_CLIENT_ID 時，會顯示提示而不是壞掉的按鈕。
// ======================================================================
import { useEffect, useRef, useState } from 'react';
import { Loader } from 'lucide-react';
import { googleClientId, renderGoogleButton, signInWithGoogle } from './google.js';
import { friendlyError } from '../errors.js';

// 「用 Google 登入」：選好 Gmail 帳號就登入；第一次用就自動建帳號，不用另外想帳號密碼。
export default function GoogleSignInButton({ onLogin, role = 'teacher' }) {
    const box = useRef(null);
    const [state, setState] = useState('loading'); // loading | ready | off | busy
    const [message, setMessage] = useState('');
    // App 每次重畫都會給新的 onLogin；用 ref 接住，按鈕才不會一直重畫
    const onLoginRef = useRef(onLogin);
    onLoginRef.current = onLogin;

    useEffect(() => {
        let alive = true, timer = null;
        const start = async () => {
            let clientId;
            try {
                clientId = await googleClientId();
            } catch (e) {
                // 後端還沒開或正在重開（--reload）：3 秒後自動再試，不用重新整理頁面
                if (alive) { setState('off'); setMessage(`${friendlyError(e)}，3 秒後自動重試…`); timer = setTimeout(start, 3000); }
                return;
            }
            try {
                if (!alive) return;
                if (!clientId) { setState('off'); setMessage('Google 登入還沒開放，請聯絡系統管理員。'); return; }
                setState('ready'); setMessage('');
                await renderGoogleButton(box.current, clientId, async (credential) => {
                    setState('busy'); setMessage('');
                    try {
                        const { user, session } = await signInWithGoogle(credential, role);
                        onLoginRef.current({ ...user, session });
                    } catch (e) {
                        setState('ready'); setMessage(friendlyError(e));
                    }
                });
            } catch (e) {
                if (alive) { setState('off'); setMessage(friendlyError(e)); }
            }
        };
        start();
        return () => { alive = false; clearTimeout(timer); };
    }, [role]);

    return (
        <div>
            {state === 'loading' && <div className="flex justify-center py-2"><Loader className="w-4 h-4 animate-spin text-[#8299A8]" /></div>}
            {state === 'busy' && <div className="flex items-center justify-center gap-2 py-2 text-sm font-sans text-[#8299A8]"><Loader className="w-4 h-4 animate-spin" />登入中…</div>}
            {state === 'off' && (
                <button type="button" disabled
                        className="w-full py-2.5 rounded-full border border-[#E8E6E1] text-sm font-sans text-[#B3B0A6] cursor-not-allowed">
                    用 Google 登入
                </button>
            )}
            <div ref={box} className={`flex justify-center min-h-[44px] ${state === 'ready' ? '' : 'hidden'}`} />
            {message && <p className={`text-xs font-sans mt-2 text-center ${state === 'off' ? 'text-[#B3B0A6]' : 'text-red-600'}`}>{message}</p>}
        </div>
    );
}
