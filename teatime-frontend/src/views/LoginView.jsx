// ======================================================================
// 檔案：teatime-frontend/src/views/LoginView.jsx
// 這是什麼：登入頁。用 Google 登入，或用訪客王老師的身分體驗（demo 用）。
// ======================================================================

import { BookOpen, UserRound } from 'lucide-react';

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
                    <p className="text-xs font-sans text-[#8299A8] mb-4">使用 Google 帳號登入，第一次登入會自動建立帳號。</p>

                    <GoogleSignInButton onLogin={onLogin} role="teacher" />

                    {/* 訪客登入：demo 用，進入訪客王老師（示範資料每次登入會重設成 demo 劇本，見 backend-py/services/demo_story.py） */}
                    {onGuest && (
                        <div className="mt-6 border-t border-[#E8E6E1] pt-4">
                            <h3 className="text-sm font-bold text-[#5D5963] mb-3">訪客登入</h3>
                            {/* 和 Google 登入按鈕一樣的形狀：膠囊形、高 44px、寬度和它一樣 */}
                            <button type="button" onClick={() => onGuest('teacher')}
                                    className="w-full max-w-[400px] mx-auto h-[44px] px-3 flex items-center rounded-full border border-[#DADCE0] bg-white text-[#3C4043] text-sm font-sans hover:bg-[#F7F8F8] transition-colors">
                                <span className="w-7 h-7 rounded-full bg-[#8299A8] text-white flex items-center justify-center shrink-0"><UserRound className="w-4 h-4" /></span>
                                <span className="flex-1 text-center pr-7">以訪客王老師的身分繼續使用</span>
                            </button>
                        </div>
                    )}

                </div>
            </div>
        </div>
    );
}
