import React, { useState } from 'react';
import { BookOpen, Eye, EyeOff, Loader } from 'lucide-react';
import { AuthService } from '../../services/api.js';

export default function LoginView({ onLogin, onGoRegister }) {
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
                    <h2 className="text-xl font-bold text-[#5D5963] mb-6">登入帳號</h2>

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
