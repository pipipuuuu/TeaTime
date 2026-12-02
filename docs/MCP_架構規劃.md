# TeaTime 三端架構與 MCP 規劃

> 2026-11-27 草稿。前端已經照這份規劃做好（假資料），下一步是把每個 server 用 Python FastMCP 實作出來。

## 1. 三端

| 端 | 給誰 | 做成什麼 | 程式位置 |
|---|---|---|---|
| 老師端 | 家教老師 | TeaTime 網頁（React + Vite） | `teatime-frontend/` |
| 學生端 | 國中生 | 星星助教 APP（PWA，可加到手機桌面） | `ai-tutor/` |
| 家長端 | 家長 | LINE 官方帳號（之後做）；現在先有一頁示範畫面 | `teatime-frontend/src/views/parent/` |

三端**不直接互相呼叫**，都透過同一組 MCP Server 拿資料。這就是第 11 週講的「共享的資源與情境層」：一組 server，多個 client。

```
 老師端網頁 ─┐                          ┌─ Calendar Server ──── Google 日曆（之後）
 （AI 助理）  │                          ├─ Learning Records Server
 星星助教 APP ┼── MCP Client / Gateway ──┼─ Textbook Library Server ─ Google Drive（之後）
 家長端 LINE ─┘   （角色檢查、核准、稽核）  ├─ Question Bank Server（現在的出題 API）
                                          └─ Notify Server ─────── LINE Messaging API（之後）
```

## 2. 功能和 MCP 工具的對應

| 功能（szu 的需求） | 頁面 | MCP Server | 工具 |
|---|---|---|---|
| 行事曆、連 Google 日曆 | 老師端：行事曆 | Calendar ✅ | `list_classes`、`create_class`、`sync_google_calendar`（規劃中） |
| 管理學生（資料、成效） | 老師端：管理學生 | Learning Records | `list_students`、`get_student_profile`、`get_student_performance`、`list_attempts` |
| 開始上課 → 視訊頁 | 老師端：上課頁 | Learning Records | `start_class_session`、`end_class_session` |
| 上課畫面呈現教材 | 老師端：上課頁 | Textbook Library ✅ | `search_materials`、`list_lessons`、`get_material`、`list_drive_files`（規劃中） |
| 出題 | 老師端：智能出題 | Question Bank ✅ | `generate_questions`、`validate_question`、`recommend_practice`（還是假資料） |
| 學生做題、看成效 | 星星助教 APP | Records + Question Bank | `record_attempt`、`get_student_performance`、`recommend_practice` |
| 提醒上課 | 星星助教 APP | Calendar ✅ | `list_classes`、`get_upcoming_reminders` |
| 家長收到成效 | 老師端：家長通知 → LINE | Notify | `draft_parent_report`、`send_line_message` |
| 繳費**提醒**（不收款） | 老師端：家長通知 → LINE | Notify | `list_payment_status`、`send_payment_reminder` |
| 用說的請 AI 幫忙 | 老師端：AI 助理 | 全部 | 由 AI 自己用 `tools/list` 找工具 |

**視訊本身不是 MCP server。** 視訊連線之後用 Jitsi 或 WebRTC 做；MCP 只負責記錄上課（誰、什麼時候、多久、備註），讓 AI 之後可以查。現在的上課頁已經可以「分享畫面」和開鏡頭（瀏覽器內建功能），學生那一格先顯示「等待加入」。

完整的工具清單（含 JSON Schema）在 `teatime-frontend/src/mcp/catalog.js`，老師端「AI 助理 → 工具清單」也看得到。

## 3. 用到的課堂觀念

| 課堂 | 觀念 | 在 TeaTime 哪裡 |
|---|---|---|
| 第 5 週 P2–P18 | Tools / Resources / Prompts 三種能力 | `catalog.js` 每個 server 都分成 tools、resources、prompts |
| 第 5 週 P10 | 好工具：原子、清楚 schema、驗證輸入、冪等 | 每個工具一件事；`client.js` 檢查必填參數；`start_class_session` 重複呼叫不會多一筆 |
| 第 5 週 P22–P23 | Elicitation：向使用者要求確認 | 排課、傳 LINE、繳費提醒都會跳「需要你的核准」視窗 |
| 第 6 週 P4 | 可發現性：`tools/list` + JSON Schema | AI 助理第一步就是 `tools/list`，依角色只列出能用的工具 |
| 第 6 週 P7 | 標準錯誤碼 | `-32602` 參數錯誤、`-32002` 沒權限、`-32003` 需要核准、`-32010` 時間衝突 |
| 第 6 週 P6、P25 | 韌性：錯誤要附建議、處理不確定性 | 錯誤附 `hint`（例如「先用 list_classes 查空檔」）；成效附可信度（紀錄少時較低） |
| 第 6 週 P18–P20 | `_meta`：資料時間、可信度、隱私等級 | 每個結果都有 `_meta.last_updated`；學生資料標 `privacy_level: restricted_pii` |
| 第 6 週 P23–P24 | 高階工具 vs 低階工具 | `get_student_performance`（高階摘要）vs `list_attempts`（原始紀錄） |
| 第 9 週 P18–P21 | RBAC／能力式授權 | 每個工具有 `allowedRoles`；家長呼叫 `list_students` 會被拒（家長頁有「權限測試」） |
| 第 9 週 P33 | 資料最小化 | 家長報告只帶自己孩子的數字，不帶全班排名 |
| 第 9 週 P36–P37 | 稽核日誌 | 每次呼叫都記錄（誰、何時、哪個工具、有沒有核准、耗時），在「AI 助理 → 稽核紀錄」 |
| 第 10 週 P31 | 快取 | 唯讀工具快取 30 秒；寫入後清掉同一個 server 的快取；稽核紀錄會標 cache hit |
| 第 11 週 P35、P41 | 共享情境層、協調者模式 | 三端共用 server；AI 助理是協調者，依問題串起多個工具 |

## 4. 已經做好的 server

✅ = 已經用 Python FastMCP 實作在 `backend-py/mcp_servers/`，前端 `client.js` 會真的連過去；其他 server 還是瀏覽器裡的假資料。

| Server | 檔案 | 解決 Verification Log 的哪個問題 |
|---|---|---|
| Calendar | `calendar_server.py` | 老師端行事曆和星星助教 APP 讀同一份課表（存在資料庫 `classes` 表）；`create_class` 會擋時間重疊（`-32010`）。`list_classes` 的參數叫 `date_from`／`date_to`（`from` 是 Python 保留字） |
| Textbook Library | `library.py` | 國文 Case 1 Context Loss：AI 用 `list_lessons` → `get_material(range="論語選")` 只讀需要的課，太長就分頁（`next_offset`），不再把整冊截成 4000 字 |
| Question Bank | `questions.py` | `validate_question` 用程式檢查：社會 #5 解析肯定了未標示的選項、國文 Case 1 題目提到範圍外的詞；`generate_questions` 另外整批比對重複題（國文 Case 2） |

**怎麼連：**

- 前端／任何 HTTP client（Streamable HTTP）：`POST /api/mcp/calendar/mcp`、`/api/mcp/library/mcp`、`/api/mcp/questions/mcp`，JSON-RPC 2.0（`tools/list`、`tools/call`）。後端用 `--port 8000` 啟動（Vite 的 `/api` 代理指向 8000）。
- Claude Desktop、MCP Inspector（stdio）：在 `backend-py/` 執行 `python -m mcp_servers.calendar_server`、`python -m mcp_servers.library` 或 `python -m mcp_servers.questions`。Claude Desktop 的設定：

```json
{
  "mcpServers": {
    "teatime-library": {
      "command": "/Users/你的帳號/.virtualenvs/teatime-backend/bin/python",
      "args": ["-m", "mcp_servers.library"],
      "cwd": "/Users/你的帳號/Projects/TeaTime/backend-py"
    }
  }
}
```

錯誤回傳格式：`isError: true`，內容是 `{"code", "message", "hint"}`；錯誤碼 `-32602` 參數錯誤、`-32004` 找不到、`-32010` 時間重疊、`-32020` 教材裡找不到這個範圍、`-32030` AI 出題失敗。

## 5. 下一步

1. **把其他 server 做出來**：Calendar、Library、Question Bank 已完成；照同樣的寫法在 `backend-py/mcp_servers/` 實作 Learning Records、Notify（`students` 表已經建好，Records 可以直接加欄位），tool 名稱和 schema 照抄 `catalog.js`。資料表要新增 students、classes、attempts、class_sessions、payments。
2. **接上前端**：`teatime-frontend/src/mcp/client.js` 的 `transport()` 改成呼叫後端的 MCP gateway（JSON-RPC `tools/call`），`MOCK_MODE` 改成 `false`。頁面程式不用動。
3. **AI 助理換成真的 LLM**：`AssistantView.jsx` 的 `runAgent()` 現在是用規則選工具；換成把 `tools/list` 給 LLM，讓它回傳 tool calls。
4. **System 2 驗證**：AI 說的數字要和工具回傳的一致（例如 AI 說「平均 58 分」，程式去比對 `get_student_performance` 的結果），寫進 Verification Log。
5. **星星助教 APP**：課表已改成呼叫 Calendar server（`home.js` 的 `loadClasses`）；作業寫完呼叫 `record_attempt`。
6. **之後**：Google 日曆、Google Drive（OAuth 2.1）、LINE Messaging API、真正的視訊（Jitsi）。
