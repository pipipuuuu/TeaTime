# TeaTime 上線部署

讓 TeaTime 有固定網址，學生、家長、組員隨時都連得到，電腦關機也沒關係。做法和 YamaPass 一樣：

| 部分 | 放在哪 | 設定檔 | 怎麼更新 |
|---|---|---|---|
| 前端（老師端 + 星星助教 `/ai-tutor/`） | Cloudflare Workers | `teatime-frontend/wrangler.jsonc`、`teatime-frontend/worker/index.js` | 推到 master → GitHub Actions 自動部署（`.github/workflows/deploy-frontend.yml`） |
| 後端（FastAPI + MCP server + AI 助理） | Render（免費方案） | `render.yaml`、`backend-py/Dockerfile` | 推到 master → Render 自動部署 |
| 資料庫 | Supabase（Postgres） | 後端的環境變數 `DATABASE_URL` | 不用管 |

瀏覽器只會連前端那個網址；`/api/*` 由 Worker 轉給後端，所以不用處理跨網域。

**本機開發完全不變**：照舊 `start.bat`（或 `npm run dev` + uvicorn），資料一樣存在自己電腦的 `backend-py/teatime.db`。線上和本機的資料是分開的兩份。

---

## 一次性設定（只要做一次，大約 30 分鐘）

> 帳號、密碼、金鑰都由你自己操作和填寫，不要貼到聊天或 commit 進 repo。

### 1. Supabase：開資料庫

1. 到 <https://supabase.com> 登入（YamaPass 的帳號可以直接用）→ **New project**，名稱 `teatime`，區域選 **Northeast Asia (Tokyo)** 或 **Southeast Asia (Singapore)**，資料庫密碼自己設一組並記下來。
2. 建好後按上方的 **Connect** → 選 **Session pooler**（Render 只能連 IPv4，**不要**選 Direct connection）。
3. 複製那串 `postgresql://postgres.xxxx:[YOUR-PASSWORD]@aws-0-....pooler.supabase.com:5432/postgres`，把 `[YOUR-PASSWORD]` 換成你剛剛設的密碼。這就是 **DATABASE_URL**（等一下填到 Render）。

資料表不用自己建：後端第一次啟動會自動建表、放示範資料（王老師、林小明…），之後有人在 `models.py` 加欄位也會自動補上。

### 2. Render：開後端

1. 到 <https://render.com> 用 GitHub 登入，授權它讀 `pipipuuuu/TeaTime` 這個 repo。
2. **New → Blueprint** → 選 TeaTime repo、branch `master` → Render 會讀 `render.yaml`，列出要你填的值：

   | 變數 | 填什麼 |
   |---|---|
   | `DATABASE_URL` | 步驟 1 的 Supabase 連線字串 |
   | `APP_CORS_ALLOWED_ORIGINS` | 先填 `https://teatime.<你的 Cloudflare 子網域>.workers.dev`（步驟 3 部署完會知道確切網址，再回來改） |
   | `GOOGLE_CLIENT_ID`、`GOOGLE_CLIENT_SECRET`、`GOOGLE_API_KEY`、`GOOGLE_CLOUD_PROJECT_NUMBER` | 跟你本機 `backend-py/.env` 一樣的值 |
   | `LINE_CHANNEL_SECRET`、`LINE_CHANNEL_ACCESS_TOKEN`、`LINE_BOT_BASIC_ID` | 跟本機 `.env` 一樣（沒有就留空，家長訊息會是模擬） |
   | `GEMINI_API_KEY` | 備用 AI，可留空 |

   `TEATIME_SESSION_SECRET` 會自動產生，不用填。
3. 按 **Apply**，等它 build 完（第一次約 5–10 分鐘）。完成後上方會有網址，例如 `https://teatime-api-xxxx.onrender.com`，打開應該看到 `{"status":"TeaTime Python Backend running"}`。這就是 **BACKEND_URL**。

### 3. Cloudflare + GitHub：開前端

1. Cloudflare 帳號（AI 助教 Worker `tutor.sapple0403.workers.dev` 用的那個）：
   - 右上角頭像 → **My Profile → API Tokens → Create Token** → 範本選 **Edit Cloudflare Workers** → 建立，複製 token。
   - **Account ID**：Workers & Pages 首頁右邊就有。
2. GitHub repo → **Settings → Secrets and variables → Actions**：
   - **Secrets** 頁籤 → New repository secret：`CLOUDFLARE_API_TOKEN`、`CLOUDFLARE_ACCOUNT_ID`
   - **Variables** 頁籤 → New repository variable：`BACKEND_URL` = 步驟 2 的後端網址
3. GitHub → **Actions → Deploy frontend → Run workflow**（之後推到 master 會自動跑）。跑完在 log 最後面會看到網址 `https://teatime.<子網域>.workers.dev`。
4. 回 Render 把 `APP_CORS_ALLOWED_ORIGINS` 改成這個確切網址（Environment 頁籤，存檔會自動重啟）。

### 4. Google Cloud Console：允許新網址

**API 和服務 → 憑證**：

- OAuth 2.0 用戶端（網頁應用程式）→ **已授權的 JavaScript 來源** 加上 `https://teatime.<子網域>.workers.dev`（結尾不要 `/`）。不加的話 Google 登入會失敗。
- 教材庫「從 Google 雲端匯入」用的 **API 金鑰** → 網站限制加上 `https://teatime.<子網域>.workers.dev/*`。
- 如果 OAuth 同意畫面還在「測試中」，要用的人的 Gmail 要加到**測試使用者**。

### 5. LINE（有用 LINE 再做）

LINE Developers Console → Messaging API → **Webhook URL** 改成
`https://teatime.<子網域>.workers.dev/api/line/webhook` → Verify。
之後就不用再開 cloudflared，網址也不會變。

### 6. 完成

- 老師端：`https://teatime.<子網域>.workers.dev`
- 給學生的星星助教：`https://teatime.<子網域>.workers.dev/ai-tutor/`

---

## 平常怎麼用

- **組員照常開發、推到 master 就好**：前端和後端都會自動更新（約 2–8 分鐘）。
- **推上去就會上線**：推壞的程式線上也會壞。demo 前一天大家先停止推，或把 `deploy-frontend.yml` 的 `push:` 三行刪掉改成手動部署（Render 那邊到 Settings 把 Auto-Deploy 關掉）。
- 部署失敗時網站會停在上一個成功的版本。前端看 GitHub Actions 的 log，後端看 Render 的 Logs。
- 改了 `ai-tutor/` 的檔案，記得照舊複製到 `teatime-frontend/public/ai-tutor/` 並更新 `sw.js` 的 CACHE 版本，線上的星星助教才會更新。

## 要知道的限制（免費方案）

- **後端會睡覺**：Render 免費方案 15 分鐘沒人用就睡，下一個請求要等約 1 分鐘。`.github/workflows/keep-awake.yml` 在台灣時間 7:00–24:00 每 10 分鐘叫它一次（GitHub 的排程只在**預設分支**上跑：repo Settings → General → Default branch 要是 `master`）。
- **記憶體 512 MB**：所以線上的 AI 助理用 `AGENT_MCP_TRANSPORT=inprocess`（MCP server 在同一個程序裡，不開 5 個子程序）。工具和行為一樣，只是稽核紀錄裡的連線方式會顯示 in-process。
- **上傳的教材原始檔會不見**：後端重新部署或重開時，用「上傳檔案」加的教材，文字內容還在（存在資料庫），但原本的 PDF／圖片版面會不見。線上請用「從 Google 雲端匯入」（檔案留在老師自己的雲端，本來就不存在我們這裡）。
- **訪客示範登入**：`TEATIME_ALLOW_DEMO_ACTOR=1` 保留王老師等訪客身分，方便 demo。真的給學生用時，到 Render 改成 `0`，就只接受 Google 登入。
- **Supabase 免費專案一週沒人用會暫停**：keep-awake 會讓後端定時查資料庫，平常不會發生；暫停了到 Supabase 按 Restore 就好。

## 課本單元（康軒教材）

智能出題的「課本單元」目錄在 `backend-py/curriculum/catalog_115.json`（只有書名、單元名稱和雲端硬碟檔案 ID，沒有課本內容）。
課本和試卷的文字第一次被用到時才從公開的雲端硬碟資料夾下載，存在資料庫的 `curriculum_files` 表，之後就不用再下載。

- 線上要先全部下載好（約 730 個檔案），不然老師第一次選到大單元要等一分多鐘，Render 免費方案的記憶體也可能不夠：
  1. `backend-py/.env` 加一行 `ONLINE_DATABASE_URL=`，值和 Render 的 `DATABASE_URL` 一樣（Supabase 連線字串）。
     **不要**改 `DATABASE_URL`，不然你本機的後端也會連到線上資料庫。
  2. 在 `backend-py` 資料夾執行 `.venv\Scripts\python.exe -m curriculum.prefetch --online`。
     本機已經下載過的會直接複製上去，其他的下載後線上、本機兩邊都存；中斷了再跑一次會從沒做完的地方繼續。
  - 只想下載到本機：拿掉 `--online`。可加 `--subject 數學 --grade 國二` 只下載一部分
- 新學年要更新目錄：`.venv\Scripts\python.exe -m curriculum.build_catalog --year 116`，再把 `store.py` 的 `SCHOOL_YEAR` 改成新的年度

## 本機資料要搬上去？

線上第一次啟動只有示範資料。想把本機 `teatime.db` 裡的學生、課程搬上線，跟 Claude 說一聲，再寫一個搬資料的小程式（需要 DATABASE_URL，在你電腦上跑）。
