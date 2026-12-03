// TeaTime 的 MCP Server 規劃（前端先用這份清單當「規格」）。
//
// 每個 server 都照 MCP 的三種能力來列：tools / resources / prompts（第 5 週 P2–P18）。
// 每個 tool 都附 JSON Schema（第 6 週 P4「可發現性」），
// annotations 用 MCP 規範的 readOnlyHint / destructiveHint / idempotentHint，
// 另外自己加 requiresApproval：AI 要呼叫前必須先問老師（第 4 週 P22 Elicitation、第 6 週 P9 使用者同意）。
// allowedRoles 是誰可以呼叫（第 9 週 P18 RBAC／情境式授權）。
//
// 之後把每個 server 用 Python FastMCP 實作時，tool 名稱和 schema 直接照抄這份。
// live: true 的 server 已經在後端實作（backend-py/mcp_servers/），client.js 會真的連過去；其他還是假資料。

const str = (description) => ({ type: 'string', description });
const int = (description) => ({ type: 'integer', description });

export const MCP_SERVERS = [
    {
        id: 'calendar',
        name: 'Calendar Server',
        zh: '行事曆',
        color: '#8299A8',
        clients: ['TeaTime 老師端', '星星助教 APP'],
        purpose: '排課、上課提醒；之後同步 Google 日曆',
        live: true,
        tools: [
            { name: 'list_classes', description: '列出一段時間內的課程（可用學生篩選）',
              inputSchema: { type: 'object', properties: { date_from: str('開始時間 ISO 8601'), date_to: str('結束時間 ISO 8601'), student_id: str('學生 ID，可省略') }, required: ['date_from', 'date_to'] },
              annotations: { readOnlyHint: true, idempotentHint: true }, allowedRoles: ['teacher', 'student'] },
            { name: 'create_class', description: '新增一堂課（和其他課時間重疊會失敗，錯誤碼 -32010）',
              inputSchema: { type: 'object', properties: { student_id: str('學生 ID'), subject: str('科目'), title: str('課程主題'), start: str('開始時間 ISO 8601'), end: str('結束時間 ISO 8601'), mode: { type: 'string', enum: ['online', 'offline'] } }, required: ['student_id', 'subject', 'start', 'end'] },
              annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false }, requiresApproval: true, allowedRoles: ['teacher'] },
            { name: 'get_upcoming_reminders', description: '取得某位學生接下來 N 小時內要上的課，給星星助教 APP 做上課提醒',
              inputSchema: { type: 'object', properties: { student_id: str('學生 ID'), within_hours: int('幾小時內，預設 24') }, required: ['student_id'] },
              annotations: { readOnlyHint: true, idempotentHint: true }, allowedRoles: ['teacher', 'student'] },
            { name: 'sync_google_calendar', description: '把 TeaTime 的課程同步到老師的 Google 日曆（之後做，需要 OAuth 2.1 授權）',
              inputSchema: { type: 'object', properties: { direction: { type: 'string', enum: ['push', 'pull', 'both'] } }, required: ['direction'] },
              annotations: { readOnlyHint: false, idempotentHint: true }, requiresApproval: true, allowedRoles: ['teacher'], planned: true },
        ],
        resources: [
            { uri: 'calendar://week/current', name: '本週課表', mimeType: 'application/json' },
        ],
        prompts: [],
    },
    {
        id: 'records',
        name: 'Learning Records Server',
        zh: '學習紀錄',
        color: '#9CB39E',
        clients: ['TeaTime 老師端', '星星助教 APP', '家長端（LINE）'],
        purpose: '學生資料、作業成績、錯題、上課紀錄',
        tools: [
            { name: 'list_students', description: '列出老師的所有學生（只回基本資料）',
              inputSchema: { type: 'object', properties: {} },
              annotations: { readOnlyHint: true, idempotentHint: true }, allowedRoles: ['teacher'] },
            { name: 'invite_student', description: '新增學生：寄邀請到學生的星星助教信箱，學生按「接受」後才算加入',
              inputSchema: { type: 'object', properties: {
                  name: str('學生姓名'), grade: str('年級'), school: str('學校，可省略'),
                  subjects: { type: 'array', items: { type: 'string' }, description: '上課科目' },
                  parent_name: str('家長稱呼，可省略'), student_account: str('學生的星星助教帳號或 Email'), teacher_name: str('老師的名字，會寫在邀請裡'),
              }, required: ['name', 'student_account'] },
              annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false }, allowedRoles: ['teacher'] },
            { name: 'get_student_profile', description: '取得一位學生的詳細資料',
              inputSchema: { type: 'object', properties: { student_id: str('學生 ID') }, required: ['student_id'] },
              annotations: { readOnlyHint: true, idempotentHint: true }, allowedRoles: ['teacher', 'student'] },
            { name: 'get_student_performance', description: '高階工具：回傳學生的平均分數、趨勢、最常錯的觀念（第 6 週 P23 高階工具）',
              inputSchema: { type: 'object', properties: { student_id: str('學生 ID'), subject: str('科目，可省略') }, required: ['student_id'] },
              annotations: { readOnlyHint: true, idempotentHint: true }, allowedRoles: ['teacher', 'student', 'parent'] },
            { name: 'list_attempts', description: '低階工具：回傳每一次作業的原始紀錄，給需要細節的 Agent 用',
              inputSchema: { type: 'object', properties: { student_id: str('學生 ID'), limit: int('最多幾筆') }, required: ['student_id'] },
              annotations: { readOnlyHint: true, idempotentHint: true }, allowedRoles: ['teacher'] },
            { name: 'record_attempt', description: '星星助教 APP 寫完作業後，把成績與錯題寫回來（分數由程式算，不由 AI 算）',
              inputSchema: { type: 'object', properties: { student_id: str('學生 ID'), unit: str('單元'), score: int('0–100'), wrong_topics: { type: 'array', items: { type: 'string' } } }, required: ['student_id', 'unit', 'score'] },
              annotations: { readOnlyHint: false, destructiveHint: false }, allowedRoles: ['student'] },
            { name: 'start_class_session', description: '按下「開始上課」時記錄上課開始時間',
              inputSchema: { type: 'object', properties: { class_id: str('課程 ID'), student_id: str('學生 ID') }, required: ['student_id'] },
              annotations: { readOnlyHint: false, idempotentHint: true }, allowedRoles: ['teacher'] },
            { name: 'end_class_session', description: '結束上課，記錄上課長度與老師備註',
              inputSchema: { type: 'object', properties: { session_id: str('上課紀錄 ID'), note: str('老師備註') }, required: ['session_id'] },
              annotations: { readOnlyHint: false, idempotentHint: true }, allowedRoles: ['teacher'] },
        ],
        resources: [
            { uri: 'records://student/{id}/summary', name: '學生成效摘要（附 _meta.last_updated、confidence）', mimeType: 'application/json' },
        ],
        prompts: [
            { name: 'weekly_progress_report', description: '把一週的成效整理成給老師看的摘要' },
        ],
    },
    {
        id: 'library',
        name: 'Textbook Library Server',
        zh: '教材庫',
        color: '#E5D298',
        clients: ['TeaTime 老師端', '星星助教 APP'],
        purpose: '教材搜尋、按課讀取（解決 System 1 把教材截成 4000 字的 Context Loss）；之後接 Google Drive',
        live: true,
        tools: [
            { name: 'search_materials', description: '用關鍵字或科目搜尋教材，回傳在哪幾課找到（填 * 列出全部）',
              inputSchema: { type: 'object', properties: { query: str('課名、課次或觀念；* 代表全部'), subject: str('科目，可省略') }, required: ['query'] },
              annotations: { readOnlyHint: true, idempotentHint: true }, allowedRoles: ['teacher', 'student'] },
            { name: 'list_lessons', description: '列出一份教材分成哪幾課（課次、課名、字數）',
              inputSchema: { type: 'object', properties: { material_id: str('教材 ID') }, required: ['material_id'] },
              annotations: { readOnlyHint: true, idempotentHint: true }, allowedRoles: ['teacher', 'student'] },
            { name: 'get_material', description: '讀取教材；range 只取某幾課或某個觀念，太長會分頁（next_offset），不會偷偷截掉',
              inputSchema: { type: 'object', properties: { material_id: str('教材 ID'), range: str('課次、課名或觀念，可省略'), offset: int('從第幾個字開始'), max_chars: int('一次最多幾個字') }, required: ['material_id'] },
              annotations: { readOnlyHint: true, idempotentHint: true }, allowedRoles: ['teacher', 'student'] },
            { name: 'list_drive_files', description: '列出老師 Google Drive 裡的教材資料夾（之後做，需要 OAuth）',
              inputSchema: { type: 'object', properties: { folder: str('資料夾名稱') } },
              annotations: { readOnlyHint: true }, allowedRoles: ['teacher'], planned: true },
        ],
        resources: [
            { uri: 'library://material/{id}', name: '教材全文', mimeType: 'text/plain' },
        ],
        prompts: [],
    },
    {
        id: 'questions',
        name: 'Question Bank Server',
        zh: '題庫與出題',
        color: '#BA8781',
        clients: ['TeaTime 老師端', '星星助教 APP'],
        purpose: '把現在的 AI 出題、題目檢查包成工具（期中的 Question Bank + Guidelines + Subject Checks）',
        live: true,
        tools: [
            { name: 'generate_questions', description: '依教材的某個範圍出單選題，並逐題用程式檢查（含整批重複題）',
              inputSchema: { type: 'object', properties: { material_id: str('教材 ID'), range: str('課次、課名或觀念'), count: int('題數'), difficulty: int('難度 1–3') }, required: ['material_id', 'range'] },
              annotations: { readOnlyHint: false }, allowedRoles: ['teacher'] },
            { name: 'validate_question', description: 'System 2 檢查：選項不重複、答案唯一、解析沒有肯定未標示的選項、內容在教材範圍內（程式檢查）',
              inputSchema: { type: 'object', properties: { stem: str('題幹'), options: { type: 'array', items: { type: 'string' }, description: '選項' }, answer: str('答案字母'), explanation: str('解析'), material_id: str('教材 ID，可省略'), range: str('出題範圍，可省略') }, required: ['stem', 'options', 'answer'] },
              annotations: { readOnlyHint: true, idempotentHint: true }, allowedRoles: ['teacher'] },
            { name: 'recommend_practice', description: '依學生最常錯的觀念推薦練習題',
              inputSchema: { type: 'object', properties: { student_id: str('學生 ID'), count: int('題數') }, required: ['student_id'] },
              annotations: { readOnlyHint: true }, allowedRoles: ['teacher', 'student'] },
        ],
        resources: [],
        prompts: [
            { name: 'question_guideline', description: '出題規範（每科的格式規則）' },
        ],
    },
    {
        id: 'notify',
        name: 'Notify Server',
        zh: '家長通知（LINE）',
        color: '#A89BB0',
        clients: ['TeaTime 老師端', '家長端（LINE）'],
        purpose: '草擬家長報告、繳費提醒；送出前一定要老師核准（只提醒，不經手金流）',
        tools: [
            { name: 'list_parents', description: '列出每位學生的家長、LINE 綁定狀態、最後一則訊息和未繳學費',
              inputSchema: { type: 'object', properties: {}, required: [] },
              annotations: { readOnlyHint: true }, allowedRoles: ['teacher'] },
            { name: 'list_messages', description: '列出老師傳給某位學生家長的訊息紀錄（由舊到新）',
              inputSchema: { type: 'object', properties: { student_id: str('學生 ID') }, required: ['student_id'] },
              annotations: { readOnlyHint: true }, allowedRoles: ['teacher'] },
            { name: 'draft_parent_report', description: '草擬給家長的成效報告，只帶這位學生自己的資料（第 9 週 P33 資料最小化）',
              inputSchema: { type: 'object', properties: { student_id: str('學生 ID'), period: { type: 'string', enum: ['week', 'month'] } }, required: ['student_id'] },
              annotations: { readOnlyHint: true }, allowedRoles: ['teacher'] },
            { name: 'list_payment_status', description: '列出這個月每位學生的繳費狀態',
              inputSchema: { type: 'object', properties: { month: str('YYYY-MM') }, required: ['month'] },
              annotations: { readOnlyHint: true, idempotentHint: true }, allowedRoles: ['teacher'] },
            { name: 'send_payment_reminder', description: '用 LINE 傳繳費提醒給家長（只提醒，不收款）',
              inputSchema: { type: 'object', properties: { payment_id: str('繳費紀錄 ID') }, required: ['payment_id'] },
              annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false }, requiresApproval: true, allowedRoles: ['teacher'] },
            { name: 'send_line_message', description: '把老師核准過的訊息傳給家長（LINE Messaging API，之後接）',
              inputSchema: { type: 'object', properties: { student_id: str('學生 ID'), text: str('訊息內容') }, required: ['student_id', 'text'] },
              annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false }, requiresApproval: true, allowedRoles: ['teacher'] },
        ],
        resources: [],
        prompts: [
            { name: 'parent_message_tone', description: '給家長的訊息語氣（正向、具體、不比較其他學生）' },
        ],
    },
];

export function findTool(serverId, toolName) {
    const server = MCP_SERVERS.find(s => s.id === serverId);
    return server?.tools.find(t => t.name === toolName) || null;
}

// 模擬 tools/list：依角色只回傳可以用的工具（第 9 週 P21 能力式授權）
export function listToolsForRole(role) {
    return MCP_SERVERS.flatMap(s =>
        s.tools.filter(t => t.allowedRoles.includes(role)).map(t => ({ server: s.id, ...t }))
    );
}
