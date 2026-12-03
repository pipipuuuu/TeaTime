# 星星助教 APP（學生端 PWA）

> 2026-11 起：這個資料夾是 TeaTime 三端架構裡的**學生端**，獨立成一個可以安裝到手機桌面的 PWA。老師端是 `teatime-frontend/`，家長端之後接 LINE。三端共用同一組 MCP Server，規劃見 [`docs/MCP_架構規劃.md`](../docs/MCP_架構規劃.md)。
>
> 學生首頁（`home.js`）：登入／註冊／訪客、行事曆（可連接 Google 日曆，規劃中）、我的進度、作業完成狀況、右上角個人檔案，以及上課前 10 分鐘的通知。課表、成績、老師邀請（信箱）、我的老師都透過 MCP 拿（`calendar/list_classes`、`records/get_student_performance`、`records/list_my_invites`、`records/answer_invite`、`records/list_my_teachers`），交卷後用 `records/record_attempt` 把成績寫回老師端；連不到 TeaTime 後端時訪客會看到示範資料。帳號目前存在瀏覽器裡，之後改接 Google 登入。

## 課後 AI 助教（After-Class AI Tutor）

> 這個資料夾是 TeaTime 專案裡的 AI 助教，可以單獨執行，和 TeaTime 的 Java 後端、React 前端互不影響。

給國中生用的課後 AI 助教。老師發布當天的教材，系統出題給老師確認；學生寫完馬上由程式對答案，錯的題目再由「星星助教」用對話一步一步教到會，最後把成效整理回給老師。

> An after-class AI tutor for junior-high students. Teachers publish the day's material; the system drafts questions for the teacher to review. Students are graded instantly by code, and a talking star tutor walks them through every question they got wrong until they understand it. Results are summarized back to the teacher.

這是輔仁大學「AI 語言模型系統整合」期末專題，主題是用 AI 處理 Bloom 的 2 Sigma 問題：一對一家教效果好，但老師沒辦法一對一顧到每位學生。

## 功能

**老師端**（放在 TeaTime 側邊欄的「課後作業」，網址加上 `?mode=teacher`）
- 發布內容：五個步驟（日期 → 教材 → 確認題目 → 確認助教怎麼教 → 發布）。開始時間還沒到可以修改，開始後只能查看。
- 學生成效：分數、錯題、簡短分析，以及學生和助教的完整對話。

**學生端**（直接打開 `index.html`，只看得到學生的功能）
- 首頁：下一堂課、我的成效、上課提醒。
- 教師作業：先寫題目，馬上看到分數和強弱項。有錯題就和星星助教對話，直到助教判斷學生懂了。每份作業只能寫一次。
- 助教詢問：隨時可以問課堂內容，只回答老師發布過的教材範圍。
- 可以用說的（語音輸入，中文／英文可切換），助教會用語音回答。

## 設計原則：程式負責算，AI 負責說明

AI 會出錯，所以能用程式確定的事情都不交給 AI：

| 交給程式 | 交給 AI |
|---|---|
| 對答案、算分數 | 出題、寫教學方式 |
| 檢查題目（重複題、選項相同、答案格式、簡體字） | 和學生對話、引導思考 |
| 核對報告引用的學生原話是否真的出現在對話裡 | 寫成效摘要 |
| 只有學生答錯的題目能被標記為「懂了」 | 判斷學生是否懂了 |

## 怎麼執行

1. 不用任何設定就能連上 AI：沒有 `config.js` 時，會使用班上共用的 Cloudflare Worker（網址寫在 `index.html` 裡）。
2. 想改用自己的 Worker 或 Claude API：把 `config.example.js` 複製一份，改名為 `config.js` 再填寫（`config.js` 不會上傳）。
3. 架自己的 Worker：照 [`cloudflare/設定教學.md`](cloudflare/設定教學.md) 操作，再把網址填進 `config.js` 的 `workerUrl`。
4. 和 TeaTime 一起用（建議）：`teatime-frontend/public/ai-tutor/` 是這個資料夾的複本，TeaTime 跑起來後：
   - 學生端：http://localhost:5173/ai-tutor/index.html
   - 老師端：TeaTime 側邊欄的「課後作業」

   兩邊在同一個網址底下，學生才讀得到老師發布的作業。改了這個資料夾的檔案後，要複製一份到 `teatime-frontend/public/ai-tutor/`。

5. 單獨打開（只看學生端畫面時用；資料和 TeaTime 不互通）：

   ```bash
   cd ai-tutor
   python -m http.server 5174
   ```

   然後打開 http://localhost:5174 ，老師端是 http://localhost:5174/?mode=teacher 。

6. 安裝到手機：部署到 https 網址（例如 Cloudflare Pages）後，用手機瀏覽器打開，選「加到主畫面」。用 IntelliJ / WebStorm 的話，打開 `index.html` 後點右上角的瀏覽器圖示也可以。

> 目前資料存在瀏覽器的 localStorage，老師和學生要用**同一台電腦的同一個瀏覽器、同一個網址**才會看到同一份資料。之後搬到 Cloudflare D1 就能跨裝置。

## Google 日曆

行事曆頁的「連接 Google 日曆」會請學生用自己的 Google 帳號授權，再把接下來的課寫進他的 Google 日曆（上課前 10 分鐘提醒）。重複按只會更新同一份，不會重複新增。使用前要先申請一個 OAuth 用戶端 ID：

1. 到 [Google Cloud Console](https://console.cloud.google.com/) 建立一個專案。
2. 「API 和服務 → 程式庫」搜尋 **Google Calendar API**，按「啟用」。
3. 「OAuth 同意畫面」：使用者類型選「外部」，填好應用程式名稱和聯絡信箱；範圍加入 `.../auth/calendar.events`；在「測試使用者」加入要測試的 Google 帳號。
4. 「憑證 → 建立憑證 → OAuth 用戶端 ID」，類型選「網頁應用程式」，「已授權的 JavaScript 來源」加入 `http://localhost:5173`（之後部署到哪個網址，也要加進來）。
5. 把產生的用戶端 ID（`xxxx.apps.googleusercontent.com`）填進 `config.js` 的 `googleClientId`。

注意：

- 應用程式還沒通過 Google 審核前，只有第 3 步加進「測試使用者」的帳號能授權，其他帳號會看到「存取遭拒」。
- 用戶端 ID 不是密碼，放在網頁裡沒關係；不需要也不要建立「用戶端密鑰」。
- 授權拿到的存取權杖只放在記憶體，大約一小時失效，重新整理後再同步會再跳一次 Google 視窗。

## 檔案

| 檔案 | 說明 |
|---|---|
| `index.html` | 整個網頁（畫面、出題、對答案、助教對話、報告） |
| `config.example.js` | 設定範本，複製成 `config.js` 使用（`config.js` 不會上傳） |
| `star-idle.png`、`star-talk.png` | 星星助教的閉嘴和張嘴圖，說話時交替 |
| `home.js` | 學生首頁：登入註冊、行事曆（可同步到 Google 日曆）、進度、作業完成狀況、信箱（老師邀請）、我的老師、個人檔案、上課通知（資料來自 MCP server） |
| `manifest.webmanifest`、`sw.js`、`icon-192.png`、`icon-512.png` | PWA 設定：可安裝到手機桌面、離線也能打開畫面 |
| `cloudflare/worker.js` | Cloudflare Worker 後端：呼叫 Workers AI（Llama 3.3 70B），以及 Azure 語音 |
| `cloudflare/設定教學.md` | Worker 和語音的設定步驟 |

## 使用的服務

- **Cloudflare Workers AI**：`@cf/meta/llama-3.3-70b-instruct-fp8-fast`，每天有免費額度。
- **Azure AI Speech**：台灣口音語音（`zh-TW-HsiaoYuNeural`），免費方案每月 50 萬字。金鑰存在 Worker 的 Secrets，不在程式碼裡。
- 也可以改用 **Claude API**（`config.js` 的 `provider: "claude"`）。

## 安全

- **不要**把 API Key 或金鑰寫進任何會上傳的檔案。
- `config.js` 已列在 `.gitignore`，每個人用自己的設定。

## 之後的計畫

- 把資料搬到 Cloudflare D1，老師和學生可以用不同的裝置。
- MCP 伺服器：讓 AI 查詢全班成效、草擬家長訊息。
- 老師核准後，透過 LINE 官方帳號把報告傳給家長。
