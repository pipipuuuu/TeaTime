import React, { useState } from 'react';
import { BookOpen, Eye, EyeOff, Loader, UserRound, Users, Smartphone } from 'lucide-react';

// 星星助教 APP 的網址（PWA，見 ai-tutor/）。
// 預設和 TeaTime 同一個網址，學生才讀得到老師在「課後作業」發布的內容（資料存在同一個瀏覽器的 localStorage）。
export const STAR_TUTOR_URL = import.meta.env.VITE_STAR_TUTOR_URL || '/ai-tutor/index.html';
import { AuthService } from '../../services/api.js';
import GoogleSignInButton from '../auth/GoogleSignInButton.jsx';

export default function LoginView({ onLogin, onGoRegister, onGuest }) {
    const [form, setForm] = useState({ username: '', password: '' });
    const [showPw, setShowPw] = useState(false);
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState('');

    const handleChange = (e) => setForm({ ...form, [e.target.name]: e.target.value });

    const handleSubmit = async (e) => {
        e.preventDefault();
        if (!form.username || !form.password) {
            setError('請填寫帳號與密碼');
            return;
        }
        setLoading(true);
        setError('');
        try {
            const data = await AuthService.login(form);
            onLogin(data);
        } catch (err) {
            setError(err.message || '帳號或密碼錯誤，請重試');
        } finally {
            setLoading(false);
        }
    };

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

                    <div className="flex items-center gap-3 my-5 text-xs font-sans text-[#B3B0A6]">
                        <span className="flex-1 border-t border-[#E8E6E1]" />或用帳號密碼<span className="flex-1 border-t border-[#E8E6E1]" />
                    </div>

                    <form onSubmit={handleSubmit} className="space-y-4">
                        <div>
                            <label className="block text-sm text-[#5D5963] font-sans mb-1">帳號</label>
                            <input
                                name="username"
                                type="text"
                                autoComplete="username"
                                placeholder="請輸入帳號"
                                className="w-full border border-[#B3B0A6] rounded-lg px-3 py-2.5 font-sans text-sm focus:outline-none focus:border-[#8299A8] focus:ring-1 focus:ring-[#8299A8] bg-white"
                                value={form.username}
                                onChange={handleChange}
                            />
                        </div>

                        <div>
                            <label className="block text-sm text-[#5D5963] font-sans mb-1">密碼</label>
                            <div className="relative">
                                <input
                                    name="password"
                                    type={showPw ? 'text' : 'password'}
                                    autoComplete="current-password"
                                    placeholder="請輸入密碼"
                                    className="w-full border border-[#B3B0A6] rounded-lg px-3 py-2.5 pr-10 font-sans text-sm focus:outline-none focus:border-[#8299A8] focus:ring-1 focus:ring-[#8299A8] bg-white"
                                    value={form.password}
                                    onChange={handleChange}
                                />
                                <button
                                    type="button"
                                    onClick={() => setShowPw(!showPw)}
                                    className="absolute right-3 top-1/2 -translate-y-1/2 text-[#B3B0A6] hover:text-[#5D5963]"
                                >
                                    {showPw ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                                </button>
                            </div>
                        </div>

                        {error && (
                            <div className="bg-red-50 border border-red-200 rounded-lg px-3 py-2">
                                <p className="text-red-600 text-sm font-sans">{error}</p>
                            </div>
                        )}

                        <button
                            type="submit"
                            disabled={loading}
                            className="glow-btn-blue w-full py-2.5 rounded-lg font-sans font-medium flex items-center justify-center space-x-2 disabled:opacity-60 disabled:cursor-not-allowed"
                        >
                            {loading ? (
                                <><Loader className="w-4 h-4 animate-spin" /><span>登入中...</span></>
                            ) : (
                                <span>登入</span>
                            )}
                        </button>
                    </form>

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

                    <div className="mt-6 text-center border-t border-[#B3B0A6] pt-4">
                        <p className="text-sm font-sans text-[#8299A8]">
                            還沒有帳號？
                            <button
                                onClick={onGoRegister}
                                className="text-[#5D5963] font-medium ml-1 hover:underline"
                            >
                                立即註冊
                            </button>
                        </p>
                    </div>
                </div>
            </div>
        </div>
    );
}
