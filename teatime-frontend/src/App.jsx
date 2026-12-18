// ======================================================================
// 檔案：teatime-frontend/src/App.jsx
// 這是什麼：老師端網頁的外框。決定現在顯示哪一頁（行事曆、學生管理、上課、AI 助理、家長通知、教材庫、出題…），
//          處理登入／登出，並把「現在登入的是誰」交給 MCP client（setActor）。
// 三端架構：老師端 = 這個網頁；學生端 = 星星助教 APP（ai-tutor/）；家長端 = 示範頁（之後改 LINE）。
// 對應課程（PPT）：
//   【第 5 週 P3】Host：這個網頁就是一個 MCP Host，裡面的 client.js 連 5 個 server
//   【第 9 週 P10、P20】登入的身分決定 server 回給你什麼資料（訪客 → 示範身分；Google 登入 → 有簽名的憑證）
// ======================================================================
import { useEffect, useState } from 'react';
import { forgetGoogleTokens } from './auth/google.js';
import { Menu, X, BellRing, Video } from 'lucide-react';
import ProfileView from './views/teacher/ProfileView.jsx';
import { loadReminderSettings, saveReminderSettings, useClassReminders } from './reminders.js';
import Sidebar from '../components/Sidebar';
import UploadView from '../components/UploadView';
import DashboardView from '../components/DashboardView';
import MaterialsView from '../components/MaterialsView';
import EditorView from './views/EditorView';
import LoginView from './views/LoginView';
import CalendarView from './views/teacher/CalendarView';
import StudentsView from './views/teacher/StudentsView';
import ClassroomView from './views/teacher/ClassroomView';
import AssistantView from './views/teacher/AssistantView';
import ParentNotifyView from './views/teacher/ParentNotifyView';
import ParentView from './views/parent/ParentView';
import { setActor } from './mcp/client.js';
import { isDemoTeacher, resetDemo } from './demoReset.js';

// 三端架構：
//   老師端 = 這個 TeaTime 網頁
//   學生端 = 星星助教 APP（獨立的 PWA，在 ai-tutor/ 資料夾）
//   家長端 = 之後用 LINE；現在先有一頁示範畫面
// 三端都透過同一組 MCP Server 拿資料（見 src/mcp/catalog.js）。

const SESSION_KEY = 'teatime_user';
// 訪客身分對應到後端的示範資料（backend-py/mcp_servers/seed.py）。
// 陳老師只教林小明英文，用來示範「老師只看得到自己教的學生和科目」。
// 訪客身分：demo 用。陳老師（t02）是用來示範「老師只看得到自己教的學生」的
const GUESTS = {
    teacher: { name: '王老師', role: 'teacher', id: 't01', guest: true },
    teacher2: { name: '陳老師', role: 'teacher', id: 't02', guest: true },
    parent: { name: '林媽媽', role: 'parent', id: 'p-s01', studentId: 's01', guest: true },
};

// MCP 請求的 _meta 會帶這個身分；server 依身分決定看得到什麼。
// 用 Google 登入的老師帶後端簽名的登入憑證（session），server 以憑證裡的身分為準；
// 訪客示範身分沒有憑證，只在後端允許示範身分時才能用。
// 【第 5 週 P31】把登入的使用者轉成 MCP _meta 裡的 actor
const actorOf = (u) => u.role === 'parent'
    ? { role: 'parent', id: u.id, student_id: u.studentId }
    : { role: u.role, id: u.id || 't01', ...(u.session && { session: u.session }) };

function loadUser() {
    try {
        const u = JSON.parse(sessionStorage.getItem(SESSION_KEY));
        if (u) setActor(actorOf(u));
        return u;
    } catch { return null; }
}

const greeting = () => { const h = new Date().getHours(); return h >= 5 && h < 11 ? '早安' : h >= 11 && h < 18 ? '午安' : '晚安'; };

// 不需要內距、要佔滿整個畫面的頁面
const FULL_BLEED = ['editor', 'template', 'classroom', 'assistant'];

// ---- 主元件：狀態（現在哪一頁、登入的人、上課中的教室…）＋畫面 ----
function App() {
    const [user, setUser] = useState(loadUser);

    // 首頁是 AI 助理：一打開就由助理告訴老師今天要做什麼
    const [currentView, setCurrentView] = useState('assistant');
    const [editorExamIds, setEditorExamIds] = useState([]);
    const [mobileSidebarOpen, setMobileSidebarOpen] = useState(false);
    // 桌機的側欄可以收起來，記住老師上次的選擇
    const [sidebarCollapsed, setSidebarCollapsed] = useState(() => {
        try { return localStorage.getItem('teatime_sidebar_collapsed') === '1'; } catch { return false; }
    });
    const toggleSidebar = () => setSidebarCollapsed(v => {
        try { localStorage.setItem('teatime_sidebar_collapsed', v ? '0' : '1'); } catch { /* 無痕模式 */ }
        return !v;
    });
    const [classroom, setClassroom] = useState(null);
    const [reportStudent, setReportStudent] = useState(null);
    // 從家長報告返回時，要回到哪一位學生的頁面
    const [studentFocus, setStudentFocus] = useState(null);

    // 上課提醒（個人檔案裡設定）：每位老師各自一份設定
    const [reminder, setReminder] = useState(() => loadReminderSettings(user));
    useEffect(() => { setReminder(loadReminderSettings(user)); }, [user]);
    const changeReminder = (s) => { setReminder(s); saveReminderSettings(user, s); };
    const { alerts, dismiss } = useClassReminders(user, reminder);

    const [preparing, setPreparing] = useState(false);
    const login = async (u) => {
        const normalized = { name: u.name || u.username || '老師', role: u.role || 'teacher', guest: !!u.guest,
            id: u.guest || u.session ? u.id : undefined, studentId: u.studentId,
            email: u.email, session: u.session };
        // 訪客王老師：先把示範資料重設成劇本的樣子（10 分鐘內重設過就跳過）；失敗也照樣進入系統
        if (isDemoTeacher(normalized)) {
            setPreparing(true);
            try { await resetDemo(false); } catch (e) { console.warn(e); }
            setPreparing(false);
        }
        setActor(actorOf(normalized));
        try { sessionStorage.setItem(SESSION_KEY, JSON.stringify(normalized)); } catch { /* 無痕模式 */ }
        setUser(normalized);
        setCurrentView('assistant');
    };
    const logout = () => {
        forgetGoogleTokens(); // 撤銷這個分頁連接過的 Google 日曆、雲端授權，下一位登入的人用不到
        try { sessionStorage.removeItem(SESSION_KEY); } catch { /* 無痕模式 */ }
        setUser(null);
    };

    if (!user && preparing) {
        return <div className="min-h-screen bg-[#F4F4F1] flex items-center justify-center text-sm font-sans text-[#8299A8]">正在準備示範資料…</div>;
    }
    if (!user) {
        return <LoginView onLogin={login} onGuest={(role) => login(GUESTS[role])} />;
    }

    if (user.role === 'parent') return <ParentView user={user} onLogout={logout} />;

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
    const backToStudent = () => {
        setStudentFocus(reportStudent);
        setCurrentView('students');
    };

    // focus：要直接打開哪位學生（例如 AI 助理首頁的「家長傳訊息給你」）
    const handleNavigation = (view, focus = null) => {
        if (view === 'editor') setEditorExamIds([]);
        if (view === 'parents') setReportStudent(null);
        if (view === 'students') setStudentFocus(focus);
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
                <Sidebar currentView={currentView} setCurrentView={handleNavigation}
                         collapsed={sidebarCollapsed && !mobileSidebarOpen} onToggleCollapse={toggleSidebar} />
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

                    <h1 className="flex-1 min-w-0 text-base sm:text-xl font-bold text-[#5D5963] tracking-widest truncate">
                        {greeting()}，{user.name.endsWith('老師') ? user.name : `${user.name}老師`}
                    </h1>

                </header>

                {/* 上課提醒：開課前跳在右上角 */}
                {alerts.length > 0 && (
                    <div className="fixed top-3 right-3 z-50 space-y-2 w-80 max-w-[calc(100vw-1.5rem)]" role="status">
                        {alerts.map(a => (
                            <div key={a.key} className="morandi-card p-4 shadow-lg border-l-4 border-[#E5D298]">
                                <div className="flex items-start gap-2">
                                    <BellRing className="w-4 h-4 text-[#9A8540] flex-shrink-0 mt-0.5" />
                                    <div className="flex-1 min-w-0">
                                        <div className="font-bold text-sm text-[#5D5963]">{a.minutes} 分鐘後上課：{a.cls.studentName}</div>
                                        <div className="text-xs font-sans text-[#8299A8] truncate">{a.cls.subject}・{a.cls.title}・{a.cls.mode === 'offline' ? '實體' : '線上'}</div>
                                    </div>
                                    <button onClick={() => dismiss(a.key)} aria-label="關閉提醒" className="text-[#B3B0A6] hover:text-[#5D5963]"><X className="w-4 h-4" /></button>
                                </div>
                                {a.cls.mode !== 'offline' && a.minutes <= 10 && (
                                    <button onClick={() => { dismiss(a.key); startClass({ studentId: a.cls.studentId, classId: a.cls.id, materialId: a.cls.materialId, noMaterial: a.cls.noMaterial, subject: a.cls.subject }); }}
                                            className="mt-2 w-full flex items-center justify-center gap-1.5 py-1.5 rounded-lg bg-[#9CB39E] text-white text-sm font-sans hover:bg-[#8AA38C]">
                                        <Video className="w-4 h-4" />去上課
                                    </button>
                                )}
                            </div>
                        ))}
                    </div>
                )}

                {/* Main Content */}
                <main className={`flex-1 min-h-0 ${
                    FULL_BLEED.includes(currentView) && currentView !== 'assistant'
                        ? 'overflow-hidden'
                        : currentView === 'assistant' ? 'overflow-hidden p-4 sm:p-6' : 'overflow-auto p-4 sm:p-6'
                }`} key={currentView}>
                    {currentView === 'calendar' && <CalendarView onStartClass={startClass} />}
                    {currentView === 'profile' && <ProfileView user={user} reminder={reminder} onReminderChange={changeReminder} onLogin={login} onLogout={logout} />}
                    {currentView === 'students' && <StudentsView initialSelected={studentFocus} onStartClass={startClass} onDraftReport={draftReport} onOpenExam={openEditor} teacherName={user.name} />}
                    {currentView === 'assistant' && <AssistantView onStartClass={startClass} onNavigate={handleNavigation} />}
                    {currentView === 'parents' && <ParentNotifyView initialStudentId={reportStudent} onBack={backToStudent} />}
                    {currentView === 'materials' && (
                        <MaterialsView />
                    )}
                    {currentView === 'upload' && (
                        <UploadView setCurrentView={setCurrentView} openEditor={openEditor} />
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
                        // 以前的「版型設定」頁已經併進考卷排版（AI 助理或舊連結還可能叫到這一頁）
                        <EditorView initialTab="layout" />
                    )}
                </main>
            </div>
        </div>
    );
}

export default App;
