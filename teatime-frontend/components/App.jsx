import React, { useState } from 'react';
import { Settings } from 'lucide-react';

// 引入拆分好的子元件
import Sidebar from './components/Sidebar';
import UploadView from './components/UploadView';
// import DashboardView from './components/DashboardView';
// import GenerateView from './components/GenerateView';
// import EditorView from './components/EditorView';
// import PreviewView from './components/PreviewView';

function App() {
    const [currentView, setCurrentView] = useState('upload');

    return (
        <div className="flex h-screen overflow-hidden font-serif">
            {/* 側邊欄元件 */}
            <Sidebar currentView={currentView} setCurrentView={setCurrentView} />

            <div className="flex-1 flex flex-col h-full bg-[#F4F4F1]">
                {/* 頂部導覽 */}
                <header className="h-16 border-b border-[#B3B0A6] bg-white flex items-center justify-between px-6">
                    <h1 className="text-xl font-bold text-[#5D5963] tracking-widest">
                        TeaTime 智慧化教育測驗系統
                    </h1>
                    <div className="flex items-center space-x-4">
            <span className="text-sm text-[#8299A8] border border-[#8299A8] px-3 py-1 rounded-full font-sans">
              李老師 (國文/數學)
            </span>
                        <Settings className="w-5 h-5 text-[#B3B0A6] cursor-pointer hover:text-[#5D5963] transition-colors" />
                    </div>
                </header>

                {/* 主要內容區：依據狀態切換顯示的元件 */}
                <main className="flex-1 overflow-auto p-6">
                    {currentView === 'upload' && <UploadView setCurrentView={setCurrentView} />}
                    {/* {currentView === 'dashboard' && <DashboardView setCurrentView={setCurrentView} />}
            {currentView === 'editor' && <EditorView />}
            ... 依此類推
          */}
                </main>
            </div>
        </div>
    );
}

export default App;
