// ======================================================================
// 檔案：teatime-frontend/components/Sidebar.jsx
// 這是什麼：老師端左邊的選單（可以收合）。
// ======================================================================
import { useState } from 'react';
import { Database, UploadCloud, Layout, Settings, ChevronDown, BookOpen, CalendarDays, Users, Bot, PanelLeftClose, PanelLeftOpen } from 'lucide-react';

// collapsed：收起來時只剩圖示（桌機用；手機的側欄是滑出來的，一律展開）
export default function Sidebar({ currentView, setCurrentView, collapsed = false, onToggleCollapse }) {
    // 老師端：上面是新的「教學管理」，下面是原本的「出題工具」
    const navGroups = [
        { title: '教學管理', items: [
            { id: 'assistant', icon: Bot,           label: 'AI 助理',    desc: '首頁・今天要做的事' },
            { id: 'calendar',  icon: CalendarDays,  label: '行事曆',     desc: '排課・Google 日曆' },
            { id: 'students',  icon: Users,         label: '管理學生',   desc: '成效・開始上課' },
            { id: 'materials', icon: BookOpen,      label: '教材庫',     desc: '管理課本講義' },
        ]},
        { title: '出題工具', collapsible: true, items: [
            { id: 'upload',    icon: UploadCloud,   label: '智能出題',   desc: 'AI 命題' },
            { id: 'dashboard', icon: Database,      label: '個人題庫',   desc: '瀏覽與管理' },
            { id: 'editor',    icon: Layout,        label: '考卷排版',   desc: '選題・版面範本・匯出' },
        ]},
    ];

    // 「出題工具」可以收起來，記住老師上次的選擇
    const [toolsOpen, setToolsOpen] = useState(() => { try { return localStorage.getItem('teatime_tools_open') !== '0'; } catch { return true; } });
    const toggleTools = () => setToolsOpen(v => {
        try { localStorage.setItem('teatime_tools_open', v ? '0' : '1'); } catch { /* 無痕模式 */ }
        return !v;
    });
    return (
        <div className={`${collapsed ? 'w-16' : 'w-64'} bg-white border-r border-[#B3B0A6] flex flex-col h-full transition-[width] duration-200`}>
            {/* Logo + 收合按鈕 */}
            <div className={`h-16 flex items-center border-b border-[#B3B0A6] flex-shrink-0 ${collapsed ? 'justify-center' : 'justify-between pl-6 pr-3'}`}>
                {!collapsed && <div className="text-2xl font-bold text-[#8299A8]">TeaTime.</div>}
                {onToggleCollapse && (
                    <button onClick={onToggleCollapse} title={collapsed ? '展開導覽列' : '收起導覽列'} aria-label={collapsed ? '展開導覽列' : '收起導覽列'}
                            className="hidden md:flex p-2 rounded-lg text-[#8299A8] hover:bg-[#F4F4F1]">
                        {collapsed ? <PanelLeftOpen className="w-5 h-5" /> : <PanelLeftClose className="w-5 h-5" />}
                    </button>
                )}
            </div>

            {/* 導覽選項：螢幕不夠高時可以捲 */}
            <div className="flex-1 min-h-0 overflow-y-auto">
            {/* Nav */}
            <nav className={`py-4 space-y-4 ${collapsed ? 'px-2' : 'px-4'}`}>
                {navGroups.map(group => {
                    const open = collapsed || !group.collapsible || toolsOpen;
                    return (
                    <div key={group.title}>
                        {collapsed
                            ? <div className="mx-2 mb-2 border-t border-[#E8E6E1]" />
                            : group.collapsible ? (
                                <button onClick={toggleTools} aria-expanded={toolsOpen}
                                        className="w-full flex items-center justify-between px-2 mb-1.5 text-[12.5px] font-sans tracking-widest text-[#B3B0A6] hover:text-[#8299A8]">
                                    {group.title}
                                    <ChevronDown className={`w-3.5 h-3.5 transition-transform duration-200 ${toolsOpen ? '' : '-rotate-90'}`} />
                                </button>
                            ) : <div className="px-2 mb-1.5 text-[12.5px] font-sans tracking-widest text-[#B3B0A6]">{group.title}</div>}
                        {open && <div className="space-y-1">
                            {group.items.map(item => (
                                <button
                                    key={item.id}
                                    onClick={() => setCurrentView(item.id)}
                                    title={collapsed ? item.label : undefined}
                                    aria-label={collapsed ? item.label : undefined}
                                    className={`w-full flex items-center rounded-lg transition-all duration-300 text-left ${
                                        collapsed ? 'justify-center py-2.5' : 'space-x-3 px-4 py-2.5'
                                    } ${
                                        currentView === item.id
                                            ? 'bg-[#8299A8] text-white shadow-[0_0_10px_rgba(130,153,168,0.4)]'
                                            : 'text-[#5D5963] hover:bg-[#F4F4F1]'
                                    }`}
                                >
                                    <item.icon className="w-5 h-5 flex-shrink-0" />
                                    {!collapsed && (
                                        <div>
                                            <div className="font-sans font-medium tracking-wide text-sm">{item.label}</div>
                                            <div className={`font-sans text-xs mt-0.5 ${currentView === item.id ? 'text-white/70' : 'text-[#B3B0A6]'}`}>
                                                {item.desc}
                                            </div>
                                        </div>
                                    )}
                                </button>
                            ))}
                        </div>}
                    </div>
                    );
                })}
            </nav>
            </div>

            {/* 個人檔案固定在最下面，不跟著收合 */}
            <div className={`flex-shrink-0 border-t border-[#E8E6E1] py-3 ${collapsed ? 'px-2' : 'px-4'}`}>
                <button onClick={() => setCurrentView('profile')} title={collapsed ? '個人檔案' : undefined} aria-label={collapsed ? '個人檔案' : undefined}
                        className={`w-full flex items-center rounded-lg transition-all duration-300 text-left ${collapsed ? 'justify-center py-2.5' : 'space-x-3 px-4 py-2.5'} ${
                            currentView === 'profile' ? 'bg-[#8299A8] text-white shadow-[0_0_10px_rgba(130,153,168,0.4)]' : 'text-[#5D5963] hover:bg-[#F4F4F1]'}`}>
                    <Settings className="w-5 h-5 flex-shrink-0" />
                    {!collapsed && <span className="font-sans font-medium tracking-wide text-sm">個人檔案</span>}
                </button>
            </div>
        </div>
    );
}
