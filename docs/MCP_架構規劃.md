# TeaTime 三端架構與 MCP 規劃

> 2026-12-03 更新：5 個 MCP server 都做好了（Python MCP SDK v2 的 `MCPServer`），三端和 AI 助理都改成呼叫真的 server，前端不再有假資料。

## 1. 三端

| 端 | 給誰 | 做成什麼 | 程式位置 |
|---|---|---|---|
| 老師端 | 家教老師 | TeaTime 網頁（React + Vite） | `teatime-frontend/` |
| 學生端 | 國中生 | 星星助教 APP（PWA，可加到手機桌面） | `ai-tutor/` |
| 家長端 | 家長 | LINE 官方帳號（之後做）；現在先有一頁示範畫面 | `teatime-frontend/src/views/parent/` |

三端**不直接互相呼叫**，都透過同一組 MCP Server 拿資料。這就是第 11 週講的「共享的資源與情境層」：一組 server，多個 client。

```
 老師端網頁 ──────┐  Streamable HTTP                ┌─ Calendar Server ──── Google 日曆（之後）
 家長頁 ──────────┤  /api/mcp/<id>/mcp              ├─ Learning Records Server
 星星助教 APP ────┼─────────────────────────────────┼─ Textbook Library Server ─ Google Drive（之後）
 AI 助理（後端）──┘  stdio（每個 server 一個子程序）    ├─ Question Bank Server
   LLM＋攔截＋驗證                                    └─ Notify Server ─────── LINE Messaging API（之後）
                         每個 server 裡：ToolGuard（角色、資料歸屬、核准、限流、稽核）
```

每次呼叫都在請求的 `_meta` 帶「我是誰」（第 5 週 P31），server 依身分決定看得到什麼：

```json
{"teatime/actor": {"role": "teacher", "id": "t01"}, "teatime/approved": true, "teatime/intent": "老師問：王大同最近表現如何"}
```

| 身分 | 看得到什麼 |
|---|---|
| 老師（王老師 t01、陳老師 t02） | 只有自己教的學生，而且只有自己教的科目（陳老師只看得到林小明的英文） |
| 學生（星星助教帳號或 Email） | 只有自己的資料；所有老師的課都在同一個行事曆 |
| 家長（林媽媽，孩子 s01） | 只有自己孩子的成效、課表、老師傳來的訊息 |

示範版的身分是 client 自己帶的（還沒做登入驗證）。正式版改成 Google 登入（OAuth 2.1），由 `MCPServer` 的 `token_verifier` 驗證後產生同樣的 actor，`security.py` 的檢查不用改。

## 2. 功能和 MCP 工具的對應

| 功能（szu 的需求） | 頁面 | MCP Server | 工具 |
|---|---|---|---|
| 行事曆、連 Google 日曆 | 老師端：行事曆 | Calendar ✅ | `list_classes`、`create_class`、`sync_google_calendar`（規劃中） |
| 管理學生（資料、成效） | 老師端：管理學生 | Learning Records ✅ | `list_students`、`get_student_profile`、`get_student_performance`、`list_attempts` |
| 新增學生（寄邀請） | 老師端 → 星星助教信箱 | Learning Records ✅ | `invite_student` → 學生 `list_my_invites`、`answer_invite`；學生看 `list_my_teachers` |
| 開始上課 → 視訊頁 | 老師端：上課頁 | Learning Records ✅ | `start_class_session`、`end_class_session` |
| 上課畫面呈現教材 | 老師端：上課頁 | Textbook Library ✅ | `search_materials`、`list_lessons`、`get_material`、`list_drive_files`（規劃中） |
| 課本單元（康軒 115 學年，國英數自社、國一～國三上下冊） | 老師端：智能出題 → 課本單元 | Textbook Library ✅ | `list_curriculum`（科目→冊別→單元）、`get_unit`（課本內容，附原檔來源）、`get_exam_examples`（出版社試卷題目，只當命題範例） |
| 出題 | 老師端：智能出題 | Question Bank ✅ | `generate_exam`（整份考卷：課本單元或上傳教材，進度用 progress notification、斷線就取消）、`generate_questions`、`validate_question`、`recommend_practice`（依錯題從題庫找題） |
| 學生做題、看成效 | 星星助教 APP | Records ✅ + Question Bank ✅ | `record_attempt`、`get_student_performance`、`recommend_practice` |
| 提醒上課 | 星星助教 APP、家長頁 | Calendar ✅ | `list_classes`、`get_upcoming_reminders` |
| 家長收到成效 | 老師端：家長通知 → LINE | Notify ✅ | `draft_parent_report`、`send_line_message` |
| 繳費**提醒**（不收款） | 老師端：家長通知 → LINE | Notify ✅ | `list_payment_status`、`send_payment_reminder` |
| 用說的請 AI 幫忙 | 老師端：AI 助理 | 全部 | 後端 `agent/` 用 `tools/list` 把工具給 LLM，LLM 決定呼叫哪些 |

**視訊本身不是 MCP server。** 視訊連線之後用 Jitsi 或 WebRTC 做；MCP 只負責記錄上課（誰、什麼時候、多久、備註），讓 AI 之後可以查。現在的上課頁已經可以「分享畫面」和開鏡頭（瀏覽器內建功能），學生那一格先顯示「等待加入」。

工具清單（含 JSON Schema、誰能用、要不要核准）由 server 的 `tools/list` 提供，老師端「AI 助理 → 工具清單」每次打開都即時查。`catalog.js` 只剩畫面上的 server 介紹。

## 3. 用到的課堂觀念

| 課堂 | 觀念 | 在 TeaTime 哪裡 |
|---|---|---|
| 第 5 週 P2–P18 | Tools / Resources / Prompts 三種能力 | tools 每個 server 都有；resources：`calendar://week/{teacher_id}`、`library://material/{id}`；prompts：`weekly_progress_report`、`parent_message_tone` |
| 第 5 週 P10 | 好工具：原子、清楚 schema、驗證輸入、冪等 | 每個工具一件事；schema 由型別註記自動產生；`start_class_session`、`answer_invite` 重複呼叫結果一樣 |
| 第 5 週 P22–P23、P31 | Elicitation；用 `_meta` 傳身分 | 排課、傳 LINE、繳費提醒要核准；server 沒看到 `teatime/approved` 就回 `-32003`；AI 助理的寫入動作一律停下來問老師 |
| 第 6 週 P4 | 可發現性：`tools/list` + JSON Schema | 誰能用、要不要核准放在工具的 `_meta`（`teatime/roles`、`teatime/requiresApproval`）；前端和 AI 助理都從這裡讀，不再寫死 |
| 第 6 週 P7 | 標準錯誤碼 | 全部在 `mcp_servers/common.py`：`-32602` 參數錯誤、`-32002` 沒權限、`-32003` 需要核准、`-32004` 找不到、`-32005` 太頻繁、`-32010` 時間衝突、`-32011` 已繳費、`-32012` 家長沒綁 LINE、`-32013` 重複邀請 |
| 第 6 週 P6、P25 | 韌性：錯誤要附建議、處理不確定性 | 錯誤附 `hint`（例如「先用 list_classes 查空檔」）；成效附可信度（紀錄少時較低） |
| 第 6 週 P18–P20 | `_meta`：資料時間、可信度、隱私等級 | 每個結果都有 `_meta.last_updated`；學生資料標 `privacy_level: restricted_pii` |
| 第 6 週 P23–P24 | 高階工具 vs 低階工具 | `get_student_performance`（高階摘要）vs `list_attempts`（原始紀錄） |
| 第 9 週 P18–P21 | RBAC＋情境式授權 | `security.py` 的 `ToolGuard`：先看角色，再看「這筆資料是不是你的」（`visible_subjects`）。家長頁「權限測試」兩種都示範得到；用陳老師登入可以看到科目被限制 |
| 第 9 週 P33 | 資料最小化 | 家長報告只帶自己孩子的數字，不帶全班排名 |
| 第 9 週 P36–P37、P40–P54 | 稽核日誌、攔截器 | server 每次呼叫都寫進 `audit_logs` 表（誰、何時、工具、核准、結果、耗時、意圖），三端的呼叫都在「AI 助理 → 稽核紀錄」；AI 助理另有 `agent/interceptor.py` 擋掉老師沒要求的寫入（防提示注入） |
| 第 10 週 | 快取、限流、平行 | 唯讀工具快取 30 秒（瀏覽器 `client.js` 和 AI 助理 `mcp_host.py` 都有），寫入後清掉同一個 server 的快取；每人每分鐘 60 次；AI 同一步的多個工具用 `asyncio.gather` 一起跑 |
| 第 11 週 P35、P41 | 共享情境層、協調者模式 | 三端共用 server；`agent/mcp_host.py` 是共用的 client 層（stdio 連 5 個 server）；`agent/orchestrator.py` 是協調者 |

## 4. 程式在哪裡

```
backend-py/
  mcp_servers/
    common.py         錯誤碼、_meta、時間格式
    security.py       ToolGuard：角色、資料歸屬、核准、限流、稽核（每個工具都經過）
    seed.py           建表、舊資料庫補欄位、示範資料（王老師、陳老師、林小明…）
    performance.py    成效計算（records 和 notify 共用，數字才會一致）
    calendar_server.py  records_server.py  library.py  questions.py  notify_server.py
  agent/
    mcp_host.py       用 stdio 連 5 個 server（開不了子程序時改 in-process），tools/list、快取
    llm.py            LLM：有 Cloudflare API Token 就用原生 function calling，沒有就用現在的 Worker（JSON 模式）
    interceptor.py    AI 要呼叫工具前的檢查（工具範圍、意圖、寫入要核准）
    verifier.py       System 2：回答裡的數字、學生、動作要對得上工具結果
    orchestrator.py   協調者迴圈
  routers/agent.py    /api/agent/chat、/approve、/audit、/status
teatime-frontend/src/mcp/client.js   瀏覽器的 MCP client（tools/list、tools/call、_meta 帶身分、快取、稽核）
ai-tutor/home.js                     星星助教的 MCP client（課表、成效、信箱、我的老師、交卷寫回成績）
```

**怎麼跑：** `pip install -r requirements.txt`（mcp 升到 2.3.0），用 `uvicorn main:app --port 8000` 啟動後端，再啟動前端。第一次啟動會自動建表、補欄位、放示範資料。`/api/agent/status` 看得到 LLM 和每個 server 用什麼方式連線。

**Claude Desktop、MCP Inspector（stdio）：** 在 `backend-py/` 執行 `python -m mcp_servers.records_server`（其他 server 一樣）。沒有 `_meta` 時用環境變數指定身分，例如 `TEATIME_ACTOR=teacher:t01`。

## 5. AI 助理和 System 2 驗證

1. 後端把老師能用的工具（`tools/list`，依 `_meta` 的角色篩選）給 LLM
2. LLM 回傳要呼叫的工具 → `interceptor.py` 檢查：工具存在嗎？老師的話裡有要求這個寫入動作嗎？寫入一律先停下來
3. 前端跳核准視窗，老師按核准後才帶 `teatime/approved` 呼叫
4. LLM 回答後，`verifier.py` 用程式檢查：數字有沒有出現在工具結果裡、提到的學生有沒有查過、說「已傳送」有沒有真的成功傳送。沒過就請 LLM 依工具結果改一次，還是沒過就在回答下面顯示警告

這些檢查結果在對話裡看得到（每一步的工具呼叫、被攔截的動作、驗證結果），可以直接當 Verification Log 的案例。

## 6. 下一步

1. 真正的登入：老師、學生用 Google 登入，server 用 `token_verifier` 驗證身分（現在的身分是 client 自己帶的）
2. Google 日曆（`sync_google_calendar`）、Google Drive（`list_drive_files`），都需要 OAuth 2.1
3. LINE Messaging API：只要改 `notify_server.py` 的 `_deliver()`
4. 真正的視訊（Jitsi／WebRTC）
