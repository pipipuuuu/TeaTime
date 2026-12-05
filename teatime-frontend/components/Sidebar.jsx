// ======================================================================
// 檔案：teatime-frontend/components/Sidebar.jsx
// 這是什麼：老師端左邊的選單（可以收合）。
// ======================================================================
import { useState, useEffect } from 'react';
import { Database, UploadCloud, Layout, Settings, ChevronDown, Sliders, BookOpen, CalendarDays, Users, Bot, Smartphone, ExternalLink, PanelLeftClose, PanelLeftOpen, FileDown } from 'lucide-react';
import { STAR_TUTOR_URL } from '../src/views/LoginView.jsx';

const LS_KEY = 'teatime_export_settings';

// 讀取 localStorage 中與匯出相關的欄位
function loadExportFields() {
    try {
        const raw = localStorage.getItem(LS_KEY);
        if (!raw) return {};
        const full = JSON.parse(raw);
        return {
            schoolName: full.schoolName || '',
            examTitle:  full.examTitle  || '',
            subject:    full.subject    || '',
            grade:      full.grade      || '',
        };
    } catch { return {}; }
}

// 只更新 localStorage 中的指定欄位，不覆蓋其餘設定
function patchExportField(key, value) {
    try {
        const raw  = localStorage.getItem(LS_KEY);
        const full = raw ? JSON.parse(raw) : {};
        localStorage.setItem(LS_KEY, JSON.stringify({ ...full, [key]: value }));
    } catch {}
}

// collapsed：收起來時只剩圖示（桌機用；手機的側欄是滑出來的，一律展開）
export default function Sidebar({ currentView, setCurrentView, collapsed = false, onToggleCollapse }) {
    // 老師端：上面是新的「教學管理」，下面是原本的「出題工具」
    const navGroups = [
        { title: '教學管理', items: [
            { id: 'calendar',  icon: CalendarDays,  label: '行事曆',     desc: '排課・Google 日曆' },
            { id: 'students',  icon: Users,         label: '管理學生',   desc: '成效・開始上課' },
            { id: 'materials', icon: BookOpen,      label: '教材庫',     desc: '管理課本講義' },
            { id: 'assistant', icon: Bot,           label: 'AI 助理',    desc: 'MCP 工具・稽核' },
        ]},
        { title: '出題工具', collapsible: true, items: [
            { id: 'upload',    icon: UploadCloud,   label: '智能出題',   desc: 'AI 命題' },
            { id: 'dashboard', icon: Database,      label: '個人題庫',   desc: '瀏覽與管理' },
            { id: 'editor',    icon: Layout,        label: 'Typst 排版', desc: '美化出卷' },
            { id: 'template',  icon: Sliders,       label: '版型設定',   desc: '預覽與儲存範本' },
        ]},
    ];

    const [showExport, setShowExport] = useState(false);
    // 「出題工具」可以收起來，記住老師上次的選擇
    const [toolsOpen, setToolsOpen] = useState(() => { try { return localStorage.getItem('teatime_tools_open') !== '0'; } catch { return true; } });
    const toggleTools = () => setToolsOpen(v => {
        try { localStorage.setItem('teatime_tools_open', v ? '0' : '1'); } catch { /* 無痕模式 */ }
        return !v;
    });
    // 側欄收成圖示時按「匯出設定」：先把側欄展開，才有地方填
    const toggleExport = () => {
        if (collapsed && onToggleCollapse) { onToggleCollapse(); setShowExport(true); return; }
        setShowExport(v => !v);
    };
    const [fields, setFields]         = useState({ schoolName: '', examTitle: '', subject: '', grade: '' });

    // 初始化時從 localStorage 讀取
    useEffect(() => {
        setFields(prev => ({ ...prev, ...loadExportFields() }));
    }, []);

    const update = (key, value) => {
        setFields(prev => ({ ...prev, [key]: value }));
        patchExportField(key, value);
    };

    const EXPORT_FORM = (
                    <div className="mx-2 mt-1 mb-2 p-3 rounded-lg bg-[#F4F4F1]/60 space-y-2.5">
                        <p className="text-xs text-[#B3B0A6] font-sans leading-relaxed">
                            這裡設定後，前往「排版」頁面會自動帶入。
                        </p>

                        <div>
                            <label className="block text-xs text-[#8299A8] font-sans mb-1">學校名稱</label>
                            <input
                                className="w-full border border-[#B3B0A6] rounded-lg px-2.5 py-1.5 text-xs font-sans focus:outline-none focus:border-[#8299A8] bg-white"
                                placeholder="例如：國立第一高中"
                                value={fields.schoolName}
                                onChange={e => update('schoolName', e.target.value)}
                            />
                        </div>

                        <div>
                            <label className="block text-xs text-[#8299A8] font-sans mb-1">試卷標題</label>
                            <input
                                className="w-full border border-[#B3B0A6] rounded-lg px-2.5 py-1.5 text-xs font-sans focus:outline-none focus:border-[#8299A8] bg-white"
                                placeholder="例如：第一次段考"
                                value={fields.examTitle}
                                onChange={e => update('examTitle', e.target.value)}
                            />
                        </div>

                        <div className="grid grid-cols-2 gap-2">
                            <div>
                                <label className="block text-xs text-[#8299A8] font-sans mb-1">科目</label>
                                <input
                                    className="w-full border border-[#B3B0A6] rounded-lg px-2 py-1.5 text-xs font-sans focus:outline-none focus:border-[#8299A8] bg-white"
                                    placeholder="國文"
                                    value={fields.subject}
                                    onChange={e => update('subject', e.target.value)}
                                />
                            </div>
                            <div>
                                <label className="block text-xs text-[#8299A8] font-sans mb-1">年級</label>
                                <input
                                    className="w-full border border-[#B3B0A6] rounded-lg px-2 py-1.5 text-xs font-sans focus:outline-none focus:border-[#8299A8] bg-white"
                                    placeholder="國二"
                                    value={fields.grade}
                                    onChange={e => update('grade', e.target.value)}
                                />
                            </div>
                        </div>

                        <button
                            onClick={() => {
                                window.dispatchEvent(new CustomEvent('teatime:syncSettings'));
                                setCurrentView('editor');
                            }}
                            className="w-full mt-1 py-2 rounded-lg text-xs font-sans font-medium border border-[#8299A8] text-[#8299A8] hover:bg-[#8299A8] hover:text-white transition-colors"
                        >
                            前往排版 →
                        </button>
                    </div>
    );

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

            {/* 導覽選項和匯出設定放在同一個捲動區塊：螢幕不夠高時一起捲，匯出設定不會被擠到最下面 */}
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
                                        className="w-full flex items-center justify-between px-2 mb-1.5 text-[11px] font-sans tracking-widest text-[#B3B0A6] hover:text-[#8299A8]">
                                    {group.title}
                                    <ChevronDown className={`w-3.5 h-3.5 transition-transform duration-200 ${toolsOpen ? '' : '-rotate-90'}`} />
                                </button>
                            ) : <div className="px-2 mb-1.5 text-[11px] font-sans tracking-widest text-[#B3B0A6]">{group.title}</div>}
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
                            {group.collapsible && (
                                <>
                                    <button onClick={toggleExport} title={collapsed ? '匯出設定' : undefined} aria-label={collapsed ? '匯出設定' : undefined}
                                            aria-expanded={showExport}
                                            className={`w-full flex items-center rounded-lg transition-all duration-300 text-left ${collapsed ? 'justify-center py-2.5' : 'space-x-3 px-4 py-2.5'} ${
                                                showExport && !collapsed ? 'bg-[#F4F4F1] text-[#5D5963]' : 'text-[#5D5963] hover:bg-[#F4F4F1]'}`}>
                                        <FileDown className="w-5 h-5 flex-shrink-0" />
                                        {!collapsed && (
                                            <div className="flex-1">
                                                <div className="font-sans font-medium tracking-wide text-sm">匯出設定</div>
                                                <div className="font-sans text-xs mt-0.5 text-[#B3B0A6]">學校・試卷標題預設值</div>
                                            </div>
                                        )}
                                        {!collapsed && <ChevronDown className={`w-4 h-4 text-[#B3B0A6] transition-transform duration-200 ${showExport ? 'rotate-180' : ''}`} />}
                                    </button>
                                    {showExport && !collapsed && EXPORT_FORM}
                                </>
                            )}
                        </div>}
                    </div>
                    );
                })}
            </nav>
            </div>

            {/* 星星助教固定在最下面，不跟著收合 */}
            <div className={`flex-shrink-0 border-t border-[#E8E6E1] py-3 ${collapsed ? 'px-2' : 'px-4'}`}>
                <a href={STAR_TUTOR_URL} target="_blank" rel="noreferrer" title={collapsed ? '開啟星星助教 APP（學生端）' : undefined}
                   className={`flex items-center gap-2 py-2 rounded-lg text-xs font-sans text-[#8299A8] border border-dashed border-[#B3B0A6] hover:bg-[#F4F4F1] ${collapsed ? 'justify-center' : 'px-4'}`}>
                    <Smartphone className="w-4 h-4" />
                    {!collapsed && <>開啟星星助教 APP（學生端）<ExternalLink className="w-3 h-3 ml-auto" /></>}
                </a>
                <button onClick={() => setCurrentView('profile')} title={collapsed ? '個人檔案' : undefined} aria-label={collapsed ? '個人檔案' : undefined}
                        className={`mt-2 w-full flex items-center rounded-lg transition-all duration-300 text-left ${collapsed ? 'justify-center py-2.5' : 'space-x-3 px-4 py-2.5'} ${
                            currentView === 'profile' ? 'bg-[#8299A8] text-white shadow-[0_0_10px_rgba(130,153,168,0.4)]' : 'text-[#5D5963] hover:bg-[#F4F4F1]'}`}>
                    <Settings className="w-5 h-5 flex-shrink-0" />
                    {!collapsed && <span className="font-sans font-medium tracking-wide text-sm">個人檔案</span>}
                </button>
            </div>
        </div>
    );
}
