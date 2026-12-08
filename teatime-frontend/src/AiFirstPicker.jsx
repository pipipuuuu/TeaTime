// ======================================================================
// 檔案：teatime-frontend/src/AiFirstPicker.jsx
// 這是什麼：出題畫面上「先用哪個 AI」的選擇鈕（智能出題、課後作業共用，選一次兩邊都套用）。
// ======================================================================
import { useState } from 'react';
import { AI_FIRST_OPTIONS, getAiFirst, setAiFirst } from './aiFirst.js';

export default function AiFirstPicker({ disabled = false }) {
    const [value, setValue] = useState(getAiFirst);
    const pick = (v) => { setValue(v); setAiFirst(v); };
    const hint = AI_FIRST_OPTIONS.find(o => o.value === value)?.hint;

    return (
        <div>
            <div className="flex flex-wrap items-center gap-2" role="radiogroup" aria-label="先用哪個 AI 出題">
                <span className="text-sm text-[#5D5963] font-sans">先用哪個 AI</span>
                {AI_FIRST_OPTIONS.map(o => (
                    <button key={o.value} type="button" role="radio" aria-checked={value === o.value}
                        disabled={disabled} onClick={() => pick(o.value)}
                        className={`text-xs px-3 py-1 rounded-full font-sans border transition-colors disabled:opacity-50 ${
                            value === o.value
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
