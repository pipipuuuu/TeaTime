import React, { useState } from 'react';
import { Menu, X } from 'lucide-react';
import Sidebar from '../components/Sidebar';
import UploadView from '../components/UploadView';
import DashboardView from '../components/DashboardView';
import TemplateEditorView from '../components/TemplateEditorView';
import MaterialsView from '../components/MaterialsView';
import EditorView from './views/EditorView';
import AiTutorView from './views/AiTutorView';

function App() {
    const [currentView, setCurrentView] = useState('upload');
    const [editorExamIds, setEditorExamIds] = useState([]);
    const [mobileSidebarOpen, setMobileSidebarOpen] = useState(false);

    const openEditor = (examIds = []) => {
        setEditorExamIds(examIds);
        setCurrentView('editor');
    };

    const handleNavigation = (view) => {
        if (view === 'editor') setEditorExamIds([]);
        setCurrentView(view);
        setMobileSidebarOpen(false);
    };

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
                <Sidebar currentView={currentView} setCurrentView={handleNavigation} />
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
                        <span className="hidden sm:inline">TeaTime 智慧化教育測驗系統</span>
                        <span className="sm:hidden">TeaTime.</span>
                    </h1>

                    <div className="w-8 md:hidden" />
                </header>

                {/* Main Content */}
                <main className={`flex-1 min-h-0 ${
                    currentView === 'editor' || currentView === 'template' || currentView === 'ai-tutor'
                        ? 'overflow-hidden'
                        : 'overflow-auto p-4 sm:p-6'
                }`} key={currentView}>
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
                    {currentView === 'ai-tutor' && (
                        <AiTutorView />
                    )}
                </main>
            </div>
        </div>
    );
}

export default App;
