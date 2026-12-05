// ======================================================================
// 檔案：teatime-frontend/src/mcp/catalog.js
// 這是什麼：5 個 MCP server 在畫面上的介紹文字和顏色。
//          注意：這裡「沒有」工具清單 ── 工具是執行時用 tools/list 問 server 的（第 6 週 P4 可發現性）。
// ======================================================================
// TeaTime 的 5 個 MCP Server（後端 backend-py/mcp_servers/）。
//
// 這裡只放「畫面上怎麼介紹這個 server」。工具清單、JSON Schema、誰能用、要不要核准，
// 都是執行時用 tools/list 跟 server 要的（第 6 週 P4 可發現性），所以 server 改了，前端不用跟著改。

export const MCP_SERVERS = [
    { id: 'calendar', name: 'Calendar Server', zh: '行事曆', color: '#8299A8',
      clients: ['TeaTime 老師端', '星星助教 APP', '家長端'], purpose: '排課、上課提醒；之後同步 Google 日曆' },
    { id: 'records', name: 'Learning Records Server', zh: '學習紀錄', color: '#9CB39E',
      clients: ['TeaTime 老師端', '星星助教 APP', '家長端'], purpose: '學生資料、老師邀請、作業成績、上課紀錄' },
    { id: 'library', name: 'Textbook Library Server', zh: '教材庫', color: '#E5D298',
      clients: ['TeaTime 老師端', '星星助教 APP'], purpose: '教材搜尋、按課讀取（解決 System 1 把教材截成 4000 字的問題）' },
    { id: 'questions', name: 'Question Bank Server', zh: '題庫與出題', color: '#BA8781',
      clients: ['TeaTime 老師端', '星星助教 APP'], purpose: 'AI 出題、程式檢查題目、依錯題推薦練習' },
    { id: 'notify', name: 'Notify Server', zh: '家長通知（LINE）', color: '#A89BB0',
      clients: ['TeaTime 老師端', '家長端'], purpose: '家長報告、繳費提醒；送出前一定要老師核准（只提醒，不經手金流）' },
];

// 還沒做的工具（需要 Google / LINE 的 OAuth），畫面上會標「規劃中」
export const PLANNED_TOOLS = [
    { server: 'calendar', name: 'sync_google_calendar', description: '把課程同步到老師的 Google 日曆（需要 OAuth 2.1）' },
    { server: 'library', name: 'list_drive_files', description: '列出老師 Google Drive 裡的教材資料夾（需要 OAuth 2.1）' },
];
