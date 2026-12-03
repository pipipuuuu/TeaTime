import React, { useEffect, useRef, useState } from 'react';
import { Loader } from 'lucide-react';
import { googleClientId, renderGoogleButton, signInWithGoogle } from './google.js';

// 「用 Google 登入」：選好 Gmail 帳號就登入；第一次用就自動建帳號，不用另外想帳號密碼。
export default function GoogleSignInButton({ onLogin, role = 'teacher' }) {
    const box = useRef(null);
    const [state, setState] = useState('loading'); // loading | ready | off | busy
    const [message, setMessage] = useState('');

    useEffect(() => {
        let alive = true;
        (async () => {
            try {
                const clientId = await googleClientId();
                if (!alive) return;
                if (!clientId) { setState('off'); setMessage('Google 登入還沒設定：請在 backend-py/.env 填入 GOOGLE_CLIENT_ID'); return; }
                setState('ready');
                await renderGoogleButton(box.current, clientId, async (credential) => {
                    setState('busy'); setMessage('');
                    try {
                        const { user, session } = await signInWithGoogle(credential, role);
                        onLogin({ ...user, session });
                    } catch (e) {
                        setState('ready'); setMessage(e.message);
                    }
                });
            } catch (e) {
                if (alive) { setState('off'); setMessage(e.message); }
            }
        })();
        return () => { alive = false; };
    }, [onLogin, role]);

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
