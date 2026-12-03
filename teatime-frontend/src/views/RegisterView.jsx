import React, { useState } from 'react';
import { BookOpen, Eye, EyeOff, Loader, ChevronLeft } from 'lucide-react';
import { AuthService } from '../../services/api.js';
import GoogleSignInButton from '../auth/GoogleSignInButton.jsx';

export default function RegisterView({ onLogin, onGoLogin }) {
    const [form, setForm] = useState({
        username: '',
        password: '',
        confirmPassword: '',
        displayName: '',
        email: '',
    });
    const [showPw, setShowPw] = useState(false);
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState('');

    const handleChange = (e) => setForm({ ...form, [e.target.name]: e.target.value });

    const validate = () => {
        if (!form.username.trim()) return '請填寫帳號';
        if (form.username.length < 3) return '帳號至少需 3 個字元';
        if (!form.password) return '請填寫密碼';
        if (form.password.length < 6) return '密碼至少需 6 個字元';
        if (form.password !== form.confirmPassword) return '兩次密碼不一致';
        if (!form.displayName.trim()) return '請填寫顯示名稱（老師姓名）';
        return null;
    };

    const handleSubmit = async (e) => {
        e.preventDefault();
        const err = validate();
        if (err) { setError(err); return; }
        setLoading(true);
        setError('');
        try {
            const data = await AuthService.register({
                username: form.username,
                password: form.password,
                displayName: form.displayName,
                email: form.email,
            });
            onLogin(data);
        } catch (err) {
            setError(err.message || '註冊失敗，請稍後再試');
        } finally {
            setLoading(false);
        }
    };

    return (
        <div className="min-h-screen bg-[#F4F4F1] flex items-center justify-center p-4">
            <div className="w-full max-w-md">
                <div className="text-center mb-6">
                    <div className="inline-flex items-center justify-center w-14 h-14 bg-[#8299A8] rounded-2xl mb-3 shadow-lg">
                        <BookOpen className="w-7 h-7 text-white" />
                    </div>
                    <h1 className="text-2xl font-bold text-[#5D5963] tracking-wider">TeaTime</h1>
                    <p className="text-[#8299A8] font-sans text-sm mt-1">建立教師帳號</p>
                </div>

                <div className="morandi-card p-8">
                    <div className="flex items-center mb-5">
                        <button onClick={onGoLogin} className="text-[#8299A8] hover:text-[#5D5963] mr-2">
                            <ChevronLeft className="w-5 h-5" />
                        </button>
                        <h2 className="text-lg font-bold text-[#5D5963]">建立帳號</h2>
                    </div>

                    <p className="text-xs font-sans text-[#8299A8] mb-3">用 Google 帳號就能直接建立，不用另外想帳號密碼。</p>
                    <GoogleSignInButton onLogin={onLogin} role="teacher" />

                    <div className="flex items-center gap-3 my-5 text-xs font-sans text-[#B3B0A6]">
                        <span className="flex-1 border-t border-[#E8E6E1]" />或自己設定帳號密碼<span className="flex-1 border-t border-[#E8E6E1]" />
                    </div>

                    <form onSubmit={handleSubmit} className="space-y-4">
                        <div className="grid grid-cols-2 gap-3">
                            <div>
                                <label className="block text-xs text-[#5D5963] font-sans mb-1">帳號 *</label>
                                <input
                                    name="username"
                                    placeholder="3~20 字元"
                                    className="w-full border border-[#B3B0A6] rounded-lg px-3 py-2 font-sans text-sm focus:outline-none focus:border-[#8299A8] bg-white"
                                    value={form.username}
                                    onChange={handleChange}
                                />
                            </div>
                            <div>
                                <label className="block text-xs text-[#5D5963] font-sans mb-1">老師姓名 *</label>
                                <input
                                    name="displayName"
                                    placeholder="例如：王小明老師"
                                    className="w-full border border-[#B3B0A6] rounded-lg px-3 py-2 font-sans text-sm focus:outline-none focus:border-[#8299A8] bg-white"
                                    value={form.displayName}
                                    onChange={handleChange}
                                />
                            </div>
                        </div>

                        <div>
                            <label className="block text-xs text-[#5D5963] font-sans mb-1">Email（選填）</label>
                            <input
                                name="email"
                                type="email"
                                placeholder="example@school.edu.tw"
                                className="w-full border border-[#B3B0A6] rounded-lg px-3 py-2 font-sans text-sm focus:outline-none focus:border-[#8299A8] bg-white"
                                value={form.email}
                                onChange={handleChange}
                            />
                        </div>

                        <div>
                            <label className="block text-xs text-[#5D5963] font-sans mb-1">密碼 * （至少 6 字元）</label>
                            <div className="relative">
                                <input
                                    name="password"
                                    type={showPw ? 'text' : 'password'}
                                    placeholder="請設定密碼"
                                    className="w-full border border-[#B3B0A6] rounded-lg px-3 py-2 pr-10 font-sans text-sm focus:outline-none focus:border-[#8299A8] bg-white"
                                    value={form.password}
                                    onChange={handleChange}
                                />
                                <button type="button" onClick={() => setShowPw(!showPw)}
                                    className="absolute right-3 top-1/2 -translate-y-1/2 text-[#B3B0A6]">
                                    {showPw ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                                </button>
                            </div>
                        </div>

                        <div>
                            <label className="block text-xs text-[#5D5963] font-sans mb-1">確認密碼 *</label>
                            <input
                                name="confirmPassword"
                                type="password"
                                placeholder="再次輸入密碼"
                                className="w-full border border-[#B3B0A6] rounded-lg px-3 py-2 font-sans text-sm focus:outline-none focus:border-[#8299A8] bg-white"
                                value={form.confirmPassword}
                                onChange={handleChange}
                            />
                        </div>

                        {error && (
                            <div className="bg-red-50 border border-red-200 rounded-lg px-3 py-2">
                                <p className="text-red-600 text-sm font-sans">{error}</p>
                            </div>
                        )}

                        <button
                            type="submit"
                            disabled={loading}
                            className="glow-btn-green w-full py-2.5 rounded-lg font-sans font-medium flex items-center justify-center space-x-2 disabled:opacity-60"
                        >
                            {loading ? (
                                <><Loader className="w-4 h-4 animate-spin" /><span>建立帳號中...</span></>
                            ) : (
                                <span>建立帳號並登入</span>
                            )}
                        </button>
                    </form>

                    <div className="mt-4 text-center">
                        <p className="text-sm font-sans text-[#8299A8]">
                            已有帳號？
                            <button onClick={onGoLogin} className="text-[#5D5963] font-medium ml-1 hover:underline">
                                前往登入
                            </button>
                        </p>
                    </div>
                </div>
            </div>
        </div>
    );
}
