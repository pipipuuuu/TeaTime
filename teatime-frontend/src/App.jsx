import React, { useState } from 'react';
import { Menu, X } from 'lucide-react';
import Sidebar from '../components/Sidebar';
import UploadView from '../components/UploadView';
import DashboardView from '../components/DashboardView';
import TemplateEditorView from '../components/TemplateEditorView';
import MaterialsView from '../components/MaterialsView';
import EditorView from './views/EditorView';
import LoginView from './views/LoginView';
import RegisterView from './views/RegisterView';
import CalendarView from './views/teacher/CalendarView';
import StudentsView from './views/teacher/StudentsView';
import ClassroomView from './views/teacher/ClassroomView';
import AssistantView from './views/teacher/AssistantView';
import ParentNotifyView from './views/teacher/ParentNotifyView';
import ParentView from './views/parent/ParentView';
import AiTutorView from './views/AiTutorView';
import { setRole } from './mcp/client.js';

// 三端架構：
//   老師端 = 這個 TeaTime 網頁
//   學生端 = 星星助教 APP（獨立的 PWA，在 ai-tutor/ 資料夾）
//   家長端 = 之後用 LINE；現在先有一頁示範畫面
// 三端都透過同一組 MCP Server 拿資料（見 src/mcp/catalog.js）。

const SESSION_KEY = 'teatime_user';
const GUESTS = {
    teacher: { name: '訪客老師', role: 'teacher', guest: true },
    parent: { name: '訪客家長', role: 'parent', guest: true },
};

function loadUser() {
    try {
        const u = JSON.parse(sessionStorage.getItem(SESSION_KEY));
        if (u) setRole(u.role);
        return u;
    } catch { return null; }
}

// 不需要內距、要佔滿整個畫面的頁面
const FULL_BLEED = ['editor', 'template', 'classroom', 'assistant', 'homework'];

function App() {
    const [user, setUser] = useState(loadUser);
    const [authView, setAuthView] = useState('login');
    const [currentView, setCurrentView] = useState('calendar');
    const [editorExamIds, setEditorExamIds] = useState([]);
    const [mobileSidebarOpen, setMobileSidebarOpen] = useState(false);
    const [classroom, setClassroom] = useState(null);
    const [reportStudent, setReportStudent] = useState(null);

    const login = (u) => {
        const normalized = { name: u.name || u.username || '老師', role: u.role || 'teacher', guest: !!u.guest };
        setRole(normalized.role);
        try { sessionStorage.setItem(SESSION_KEY, JSON.stringify(normalized)); } catch { /* 無痕模式 */ }
        setUser(normalized);
        setCurrentView('calendar');
    };
    const logout = () => {
        try { sessionStorage.removeItem(SESSION_KEY); } catch { /* 無痕模式 */ }
        setUser(null);
        setAuthView('login');
    };

    if (!user) {
        return authView === 'register'
            ? <RegisterView onLogin={login} onGoLogin={() => setAuthView('login')} />
            : <LoginView onLogin={login} onGoRegister={() => setAuthView('register')} onGuest={(role) => login(GUESTS[role])} />;
    }

    if (user.role === 'parent') return <ParentView onLogout={logout} />;

    const openEditor = (examIds = []) => {
        setEditorExamIds(examIds);
        setCurrentView('editor');
    };

    const startClass = (info) => {
        setClassroom(info);
        setCurrentView('classroom');
    };

    const draftReport = (studentId) => {
        setReportStudent(studentId);
        setCurrentView('parents');
    };

    const handleNavigation = (view) => {
        if (view === 'editor') setEditorExamIds([]);
        if (view === 'parents') setReportStudent(null);
        setCurrentView(view);
        setMobileSidebarOpen(false);
    };

    // 上課頁全螢幕，不顯示側欄
    if (currentView === 'classroom' && classroom) {
        return (
            <div className="h-screen">
                <ClassroomView {...classroom} onExit={() => { setClassroom(null); setCurrentView('students'); }} />
            </div>
        );
    }

    return (
        <div className="flex h-screen overflow-hidden font-serif">
            {/* 行動版遮罩 */}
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
                <Sidebar currentView={currentView} setCurrentView={handleNavigation} user={user} onLogout={logout} />
            </div>

            <div className="flex-1 flex flex-col h-full bg-[#F4F4F1] min-w-0">
                {/* Header */}
                <header className="h-16 border-b border-[#B3B0A6] bg-white flex items-center justify-between px-4 sm:px-6 flex-shrink-0 gap-3">
                    {/* 行動版漢堡按鈕 */}
                    <button
                        onClick={() => setMobileSidebarOpen(v => !v)}
                        className="md:hidden p-2 rounded-lg text-[#8299A8] hover:bg-[#F4F4F1] transition-colors flex-shrink-0"
                    >
                        {mobileSidebarOpen ? <X className="w-5 h-5" /> : <Menu className="w-5 h-5" />}
                    </button>

                    <h1 className="text-base sm:text-xl font-bold text-[#5D5963] tracking-widest truncate">
                        <span className="hidden sm:inline">TeaTime 智慧化教育系統・老師端</span>
                        <span className="sm:hidden">TeaTime.</span>
                    </h1>

                    <span className="text-xs sm:text-sm text-[#8299A8] border border-[#8299A8] px-3 py-1 rounded-full font-sans flex-shrink-0">
                        {user.name}
                    </span>
                </header>

                {/* Main Content */}
                <main className={`flex-1 min-h-0 ${
                    FULL_BLEED.includes(currentView) && currentView !== 'assistant'
                        ? 'overflow-hidden'
                        : currentView === 'assistant' ? 'overflow-hidden p-4 sm:p-6' : 'overflow-auto p-4 sm:p-6'
                }`} key={currentView}>
                    {currentView === 'calendar' && <CalendarView onStartClass={startClass} />}
                    {currentView === 'students' && <StudentsView onStartClass={startClass} onDraftReport={draftReport} />}
                    {currentView === 'assistant' && <AssistantView />}
                    {currentView === 'parents' && <ParentNotifyView initialStudentId={reportStudent} />}
                    {currentView === 'homework' && <AiTutorView />}
                    {currentView === 'materials' && (
                        <MaterialsView />
                    )}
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
