// ======================================================================
// 檔案：teatime-frontend/src/AiFirstPicker.jsx
// 這是什麼：出題畫面上「先用哪個 AI」的選擇鈕（智能出題、課後作業共用，選一次兩邊都套用）。
//          「自動」底下會寫後端現在實際先用哪個 AI、付費 AI 今天用了多少（/api/ai/status，不呼叫 AI、不花錢）。
//          後端沒有設定付費 AI 就不顯示「付費 AI」這個按鈕。
// ======================================================================
import { useEffect, useState } from 'react';
import { AI_FIRST_OPTIONS, autoHint, getAiFirst, setAiFirst } from './aiFirst.js';
import { safeFetch } from './errors.js';

export default function AiFirstPicker({ disabled = false }) {
    const [value, setValue] = useState(getAiFirst);
    const [status, setStatus] = useState(null);
    const pick = (v) => { setValue(v); setAiFirst(v); };

    useEffect(() => {
        let alive = true;
        safeFetch('/api/ai/status')
            .then(r => (r.ok ? r.json() : null))
            .then(d => { if (alive) setStatus(d); })
            .catch(() => { /* 查不到就只寫「照後端設定」 */ });
        return () => { alive = false; };
    }, []);

    const paidOn = !!status?.paid?.configured;
    const options = AI_FIRST_OPTIONS.filter(o => !o.paid || paidOn);
    const shown = options.some(o => o.value === value) ? value : 'auto';   // 選過付費 AI、後端後來沒設定：當成自動
    const hint = shown === 'auto' ? autoHint(status) : AI_FIRST_OPTIONS.find(o => o.value === shown)?.hint;

    return (
        <div>
            <div className="flex flex-wrap items-center gap-2" role="radiogroup" aria-label="先用哪個 AI 出題">
                <span className="text-sm text-[#5D5963] font-sans">先用哪個 AI</span>
                {options.map(o => (
                    <button key={o.value} type="button" role="radio" aria-checked={shown === o.value}
                        disabled={disabled} onClick={() => pick(o.value)}
                        className={`text-xs px-3 py-1 rounded-full font-sans border transition-colors disabled:opacity-50 ${
                            shown === o.value
                                ? 'bg-[#8299A8] text-white border-[#8299A8]'
                                : 'bg-white text-[#5D5963] border-[#B3B0A6] hover:border-[#8299A8]'
                        }`}>
                        {o.label}
                    </button>
                ))}
            </div>
            <p className="text-xs text-[#8299A8] font-sans mt-1">{hint}</p>
        </div>
    );
}
