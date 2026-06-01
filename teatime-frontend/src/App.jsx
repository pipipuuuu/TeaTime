import React, { useState, useEffect } from 'react';
import { LogOut, Settings, User, Menu, X } from 'lucide-react';
import Sidebar from '../components/Sidebar';
import UploadView from '../components/UploadView';
import DashboardView from '../components/DashboardView';
import TemplateEditorView from '../components/TemplateEditorView';
import LoginView from './views/LoginView';
import RegisterView from './views/RegisterView';
import EditorView from './views/EditorView';

function App() {
    const [token, setToken] = useState(() => localStorage.getItem('teatime_token'));
    const [user, setUser] = useState(() => {
        const raw = localStorage.getItem('teatime_user');
        try { return raw ? JSON.parse(raw) : null; } catch { return null; }
    });
    const [authView, setAuthView] = useState('login'); // 'login' | 'register'
    const [currentView, setCurrentView] = useState('upload'); // 'upload' | 'dashboard' | 'editor'
    const [editorExamIds, setEditorExamIds] = useState([]);

    // Listen for auth expiry events
    useEffect(() => {
        const onExpired = () => handleLogout();
        window.addEventListener('auth:expired', onExpired);
        return () => window.removeEventListener('auth:expired', onExpired);
    }, []);

    const handleLogin = (data) => {
        localStorage.setItem('teatime_token', data.token);
        localStorage.setItem('teatime_user', JSON.stringify(data));
        setToken(data.token);
        setUser(data);
    };

    const handleLogout = () => {
        localStorage.removeItem('teatime_token');
        localStorage.removeItem('teatime_user');
        setToken(null);
        setUser(null);
        setCurrentView('upload');
    };

    const openEditor = (examIds = []) => {
        setEditorExamIds(examIds);
        setCurrentView('editor');
    };

    const handleNavigation = (view) => {
        if (view === 'editor') setEditorExamIds([]);
        setCurrentView(view);
    };

    // Not logged in
    if (!token || !user) {
        if (authView === 'register') {
            return (
                <RegisterView
                    onLogin={handleLogin}
                    onGoLogin={() => setAuthView('login')}
                />
            );
        }
        return (
            <LoginView
                onLogin={handleLogin}
                onGoRegister={() => setAuthView('register')}
            />
        );
    }

    const displayName = user.displayName || user.username || '老師';
    // #18 行動版側欄開關
    const [mobileSidebarOpen, setMobileSidebarOpen] = useState(false);

    const handleNavWithClose = (view) => {
        handleNavigation(view);
        setMobileSidebarOpen(false);
    };

    return (
        <div className="flex h-screen overflow-hidden font-serif">
            {/* #18 行動版遮罩 */}
            {mobileSidebarOpen && (
                <div
                    className="fixed inset-0 z-30 bg-black/30 md:hidden"
                    onClick={() => setMobileSidebarOpen(false)}
                />
            )}

            {/* 側欄：桌機固定、行動版為 slide-over */}
            <div className={`
                fixed md:static z-40 h-full transition-transform duration-300
                ${mobileSidebarOpen ? 'translate-x-0' : '-translate-x-full md:translate-x-0'}
            `}>
                <Sidebar currentView={currentView} setCurrentView={handleNavWithClose} />
            </div>

            <div className="flex-1 flex flex-col h-full bg-[#F4F4F1] min-w-0">
                {/* Header */}
                <header className="h-16 border-b border-[#B3B0A6] bg-white flex items-center justify-between px-4 sm:px-6 flex-shrink-0 gap-3">
                    {/* #18 行動版漢堡按鈕 */}
                    <button
                        onClick={() => setMobileSidebarOpen(v => !v)}
                        className="md:hidden p-2 rounded-lg text-[#8299A8] hover:bg-[#F4F4F1] transition-colors flex-shrink-0"
                    >
                        {mobileSidebarOpen ? <X className="w-5 h-5" /> : <Menu className="w-5 h-5" />}
                    </button>

                    <h1 className="text-base sm:text-xl font-bold text-[#5D5963] tracking-widest truncate">
                        <span className="hidden sm:inline">TeaTime 智慧化教育測驗系統</span>
                        <span className="sm:hidden">TeaTime.</span>
                    </h1>

                    <div className="flex items-center gap-2">
                        <div className="hidden sm:flex items-center gap-2 text-sm text-[#8299A8] border border-[#8299A8] px-3 py-1 rounded-full font-sans">
                            <User className="w-3.5 h-3.5" />
                            <span>{displayName}</span>
                            {user.subjects && (
                                <span className="text-[#B3B0A6] text-xs">
                                    ({user.subjects.split(',').slice(0, 2).join('/')})
                                </span>
                            )}
                        </div>
                        <button
                            onClick={handleLogout}
                            title="登出"
                            className="flex items-center gap-1 text-sm text-[#B3B0A6] hover:text-[#BA8781] transition-colors font-sans px-2 py-1 rounded hover:bg-red-50"
                        >
                            <LogOut className="w-4 h-4" />
                            <span className="hidden sm:inline">登出</span>
                        </button>
                    </div>
                </header>

                {/* Main Content */}
                <main className={`flex-1 min-h-0 ${
                    currentView === 'editor' || currentView === 'template'
                        ? 'overflow-hidden'
                        : 'overflow-auto p-4 sm:p-6'
                }`}>
                    {currentView === 'upload' && (
                        <UploadView setCurrentView={setCurrentView} />
                    )}
                    {currentView === 'dashboard' && (
                        <DashboardView
                            setCurrentView={setCurrentView}
                            openEditor={openEditor}
                        />
                    )}
                    {currentView === 'editor' && (
                        <EditorView initialExamIds={editorExamIds} />
                    )}
                    {currentView === 'template' && (
                        <TemplateEditorView />
                    )}
                </main>
            </div>
        </div>
    );
}

export default App;
