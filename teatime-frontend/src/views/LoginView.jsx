// ======================================================================
// 檔案：teatime-frontend/src/views/LoginView.jsx
// 這是什麼：登入頁。用 Google 登入，或用訪客身分體驗（王老師、陳老師、家長）。也有連到星星助教 APP 的入口。
// ======================================================================

import { BookOpen, UserRound, Users, Smartphone } from 'lucide-react';

// 星星助教 APP 的網址（PWA，見 ai-tutor/）。
// 預設和 TeaTime 同一個網址，學生才讀得到老師在「課後作業」發布的內容（資料存在同一個瀏覽器的 localStorage）。
export const STAR_TUTOR_URL = import.meta.env.VITE_STAR_TUTOR_URL || '/ai-tutor/index.html';
import GoogleSignInButton from '../auth/GoogleSignInButton.jsx';

// 登入只用 Google：選好 Gmail 帳號就登入，第一次登入自動建帳號，不用另外註冊或設密碼
export default function LoginView({ onLogin, onGuest }) {
    return (
        <div className="min-h-screen bg-[#F4F4F1] flex items-center justify-center p-4">
            <div className="w-full max-w-md">
                {/* Brand */}
                <div className="text-center mb-8">
                    <div className="inline-flex items-center justify-center w-16 h-16 bg-[#8299A8] rounded-2xl mb-4 shadow-lg">
                        <BookOpen className="w-8 h-8 text-white" />
                    </div>
                    <h1 className="text-3xl font-bold text-[#5D5963] tracking-wider">TeaTime</h1>
                    <p className="text-[#8299A8] font-sans text-sm mt-1">智慧化教育測驗系統</p>
                </div>

                {/* Card */}
                <div className="morandi-card p-8">
                    <h2 className="text-xl font-bold text-[#5D5963] mb-2">登入帳號</h2>
                    <p className="text-xs font-sans text-[#8299A8] mb-4">用 Google 帳號登入就好，第一次登入會自動建立帳號。</p>

                    <GoogleSignInButton onLogin={onLogin} role="teacher" />

                    {/* 訪客登入：正式帳號系統做好前先用這個進入各端 */}
                    {onGuest && (
                        <div className="mt-6 border-t border-[#E8E6E1] pt-4">
                            <p className="text-xs font-sans text-[#8299A8] text-center mb-3">或先用訪客身分體驗</p>
                            <div className="grid grid-cols-3 gap-2">
                                <button type="button" onClick={() => onGuest('teacher')}
                                        className="flex flex-col items-center gap-1 py-3 rounded-lg border border-[#8299A8] text-[#5D5963] hover:bg-[#8299A8] hover:text-white transition-colors">
                                    <UserRound className="w-5 h-5" /><span className="text-xs font-sans">老師</span>
                                </button>
                                <a href={STAR_TUTOR_URL} target="_blank" rel="noreferrer"
                                   className="flex flex-col items-center gap-1 py-3 rounded-lg border border-[#E5D298] text-[#5D5963] hover:bg-[#E5D298] transition-colors">
                                    <Smartphone className="w-5 h-5" /><span className="text-xs font-sans">學生</span>
                                </a>
                                <button type="button" onClick={() => onGuest('parent')}
                                        className="flex flex-col items-center gap-1 py-3 rounded-lg border border-[#9CB39E] text-[#5D5963] hover:bg-[#9CB39E] hover:text-white transition-colors">
                                    <Users className="w-5 h-5" /><span className="text-xs font-sans">家長</span>
                                </button>
                            </div>
                            <p className="text-[11px] font-sans text-[#B3B0A6] text-center mt-2">
                                老師訪客是王老師；也可以
                                <button type="button" onClick={() => onGuest('teacher2')} className="text-[#8299A8] underline mx-0.5">用陳老師（只教英文）登入</button>
                                比較看看。學生請用「星星助教 APP」，家長之後改用 LINE 接收
                            </p>
                        </div>
                    )}

                </div>
            </div>
        </div>
    );
}
