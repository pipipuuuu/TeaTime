# TeaTime 上線部署

讓 TeaTime 有固定網址，學生、家長、組員隨時都連得到，電腦關機也沒關係。

| 部分 | 放在哪 | 設定檔 | 怎麼更新 |
|---|---|---|---|
| 前端（老師端 + 星星助教 `/ai-tutor/`） | Cloudflare Workers | `teatime-frontend/wrangler.jsonc`、`teatime-frontend/worker/index.js` | 推到 master → GitHub Actions 自動部署（`deploy-frontend.yml`） |
| 後端（FastAPI + 5 個 MCP server + AI 助理） | **Google Cloud Run**（台灣機房 asia-east1） | `backend-py/Dockerfile`、`deploy/deploy_backend.py` | 推到 master → GitHub Actions 自動部署（`deploy-backend.yml`） |
| 資料庫、教材原始檔 | Supabase（Postgres + Storage） | 後端的 `DATABASE_URL`、`SUPABASE_*` | 不用管 |
| **所有金鑰** | 你電腦上的 `deploy/cloudrun.env`（只有這一份，不進 GitHub） | `deploy/cloudrun.env.example` 是範本 | 改檔案 → `python deploy/deploy_backend.py --env-only` |

瀏覽器只會連前端那個網址；`/api/*` 由 Worker 轉給後端，所以不用處理跨網域。

**本機開發完全不變**：照舊 `start.bat`（或 `npm run dev` + uvicorn），資料一樣存在自己電腦的 `backend-py/teatime.db`。線上和本機的資料是分開的兩份。

> 以前後端放在 Render（`render.yaml`）。Render 免費方案只有 512 MB 記憶體、15 分鐘沒人用就睡、叫醒要一分鐘，
> 金鑰要在網頁上一格一格填，出錯也很難看出是哪裡壞，所以換成 Cloud Run。

---

## 網站怪怪的？先看這兩個

1. **健康檢查頁**：打開 `https://<前端或後端網址>/api/health`。資料庫、Supabase、每把 Gemini 金鑰、Cloudflare AI、
   5 個 MCP server、AI 助理、Google、LINE 一項一項列出來，壞掉的是紅色，下面直接寫「怎麼修」。
2. **測 MCP**：在 TeaTime 資料夾執行（和瀏覽器一樣走 HTTP 連 5 個 MCP server，還會真的呼叫一個工具）：

   ```
   backend-py\.venv\Scripts\python.exe deploy\check_online.py https://teatime.<子網域>.workers.dev
   ```

   給前端網址會連 Worker 轉送一起測；給後端網址（`…run.app`）只測後端；`http://127.0.0.1:8000` 測本機。

還是看不出來：Google Cloud Console → **Cloud Run → teatime-api → 記錄（Logs）**，Python 的錯誤都在這裡；
**Error Reporting** 會把同一種錯誤歸在一起。

---

## 一次性設定（只要做一次，大約 30 分鐘）

> 帳號、密碼、金鑰都由你自己操作和填寫，不要貼到聊天或 commit 進 repo。

### 1. Supabase：資料庫（已經有就跳過）

1. <https://supabase.com> → **New project**，區域選 **Northeast Asia (Tokyo)** 或 **Southeast Asia (Singapore)**，資料庫密碼記下來。
2. 上方 **Connect** → 選 **Session pooler**（不要選 Direct connection）→ 複製
   `postgresql://postgres.xxxx:[YOUR-PASSWORD]@aws-0-....pooler.supabase.com:5432/postgres`，`[YOUR-PASSWORD]` 換成密碼。這就是 **DATABASE_URL**。
3. **Project Settings → API**：**Project URL** 是 `SUPABASE_URL`，**service_role** 那把是 `SUPABASE_SERVICE_KEY`。

資料表不用自己建：後端第一次啟動會自動建表、放示範資料。

### 2. Google Cloud：開專案、安裝 gcloud

1. <https://console.cloud.google.com> → 上方專案選單 → 新增專案（或用現有的）。記下**專案 ID**（不是名稱）。
2. **帳單**：Cloud Run 要先連結帳單帳戶（要信用卡；新帳號有試用金）。TeaTime 這種用量通常在每月免費額度內，
   建議在「帳單 → 預算與快訊」設一個小額預算（例如 5 美元）提醒自己。
3. 在自己電腦安裝 Google Cloud CLI，然後**重開終端機**登入：

   ```
   winget install Google.CloudSDK
   gcloud auth login
   ```

### 3. 填金鑰檔、部署後端

1. 把 `deploy/cloudrun.env.example` 複製一份，改名成 **`deploy/cloudrun.env`**，照裡面的說明填（至少要有 `DEPLOY_GCP_PROJECT`、`DATABASE_URL`）。
   Google、LINE、Gemini 的值跟本機 `backend-py/.env` 一樣。`TEATIME_SESSION_SECRET` 留空，腳本會自動產生。
2. 在 TeaTime 資料夾執行：

   ```
   backend-py\.venv\Scripts\python.exe deploy\deploy_backend.py
   ```

   第一次會開啟需要的 Google Cloud 服務、打包程式（約 5 分鐘）。完成後印出後端網址
   （`https://teatime-api-xxxx.asia-east1.run.app`）和健康檢查結果。這個網址就是 **BACKEND_URL**。

### 4. Cloudflare + GitHub：前端

1. Cloudflare：右上角頭像 → **My Profile → API Tokens → Create Token** → 範本 **Edit Cloudflare Workers**，複製 token；
   **Account ID** 在 Workers & Pages 首頁右邊。
2. GitHub repo → **Settings → Secrets and variables → Actions**：
   - **Secrets**：`CLOUDFLARE_API_TOKEN`、`CLOUDFLARE_ACCOUNT_ID`
   - **Variables**：`BACKEND_URL` = 第 3 步的後端網址（以前填 Render 網址的，改成新的）
3. **Actions → Deploy frontend → Run workflow**。跑完 log 最後會有網址 `https://teatime.<子網域>.workers.dev`。
4. 把這個網址填到 `deploy/cloudrun.env` 的 `APP_CORS_ALLOWED_ORIGINS`，再跑一次
   `deploy\deploy_backend.py --env-only`（幾十秒）。

### 5. GitHub 自動部署後端（已經設定好，2026-12-09）

`backend-py/` 有新 commit 推到 master，**Actions → Deploy backend** 會自動重新部署，最後一步跑 `check_online.py`，
壞掉的話那次 Action 會是紅色。這裡只換程式，金鑰還是用 `cloudrun.env` 上次帶上去的那份。

GitHub 登入 Google Cloud **不用金鑰**（Workload Identity Federation）：GitHub 每次執行給一張短期憑證，
Google 只接受 `pipipuuuu/TeaTime` 這個 repo，換成服務帳戶 `github-deploy` 來部署。GitHub 上沒有存任何 Google 金鑰。
當初是用 gcloud 設定的（換專案時照做一次，再改 `deploy-backend.yml` 最上面 env 的值）：

```
gcloud iam service-accounts create github-deploy --project <專案>
# 角色：run.admin、cloudbuild.builds.editor、artifactregistry.writer、storage.admin、
#      serviceusage.serviceUsageConsumer、logging.viewer；另外對 <專案編號>-compute@developer.gserviceaccount.com 給 iam.serviceAccountUser
gcloud iam workload-identity-pools create github --location global --project <專案>
gcloud iam workload-identity-pools providers create-oidc teatime-repo --location global --workload-identity-pool github   --issuer-uri https://token.actions.githubusercontent.com   --attribute-mapping "google.subject=assertion.sub,attribute.repository=assertion.repository"   --attribute-condition "assertion.repository=='pipipuuuu/TeaTime'" --project <專案>
gcloud iam service-accounts add-iam-policy-binding github-deploy@<專案>.iam.gserviceaccount.com --role roles/iam.workloadIdentityUser   --member "principalSet://iam.googleapis.com/projects/<專案編號>/locations/global/workloadIdentityPools/github/attribute.repository/pipipuuuu/TeaTime"
```

### 6. Google Cloud Console：允許新網址（Google 登入用的那個專案）

**API 和服務 → 憑證**：

- OAuth 2.0 用戶端（網頁應用程式）→ **已授權的 JavaScript 來源** 加上 `https://teatime.<子網域>.workers.dev`（結尾不要 `/`）。
- 「從 Google 雲端匯入」用的 **API 金鑰** → 網站限制加上 `https://teatime.<子網域>.workers.dev/*`。
- OAuth 同意畫面還在「測試中」的話，要用的人的 Gmail 要加到**測試使用者**。
- **OAuth 同意畫面 → 資料存取** 要有 `calendar.freebusy`、`calendar.events.readonly`、`calendar.calendarlist.readonly`
  （後兩個是 AI 助理「接新學生」讀行程地點用，老師連接時可以不勾）。
- AI 助理「接新學生」算交通時間：**程式庫** 開 **Routes API**、**Places API (New)**，另外建一把 API 金鑰（API 限制只勾這兩個），
  填到 `cloudrun.env` 的 `GOOGLE_MAPS_API_KEY`。不要沿用上面雲端匯入那把（那把會傳到瀏覽器）。沒填也能用，交通時間會先抓 30 分鐘。

### 7. LINE（有用 LINE 再做）

LINE Developers Console → Messaging API → **Webhook URL** 改成
`https://teatime.<子網域>.workers.dev/api/line/webhook` → Verify。

### 8. 星星助教的 Gemini 金鑰也統一（選做）

星星助教的 Cloudflare Worker（`ai-tutor/cloudflare/worker.js`）有自己一份 Gemini 金鑰。想讓它和後端永遠用同一份：
`cloudrun.env` 填 `DEPLOY_TUTOR_WORKER`（Worker 名稱），先 `npx wrangler login` 登入**那個 Worker 所在的 Cloudflare 帳號**，再執行
`deploy\deploy_backend.py --env-only --tutor-worker`。

### 完成

- 老師端：`https://teatime.<子網域>.workers.dev`
- 給學生的星星助教：`https://teatime.<子網域>.workers.dev/ai-tutor/`
- 系統狀態：`https://teatime.<子網域>.workers.dev/api/health`

---

## 平常怎麼用

- **組員照常開發、推到 master 就好**：前端和後端都會自動更新（約 3–8 分鐘）。
- **要改金鑰**（換 Gemini 金鑰、改前端網址）：改 `deploy/cloudrun.env` → `deploy\deploy_backend.py --env-only`。只有一份，不會兩邊不一樣。
- **推上去就會上線**：推壞的程式線上也會壞。demo 前一天大家先停止推，或把兩個 deploy workflow 的 `push:` 三行刪掉改成手動部署。
- 部署失敗時網站會停在上一個成功的版本。前端看 GitHub Actions 的 log；後端看 Actions 的 log 和 Cloud Run 的記錄。
- 改了 `ai-tutor/` 的檔案，記得照舊複製到 `teatime-frontend/public/ai-tutor/` 並更新 `sw.js` 的 CACHE 版本，線上的星星助教才會更新。

## 要知道的事

- **費用**：Cloud Run 只算真的在處理請求的時間，每月有免費額度；打包程式用的 Cloud Build、存映像檔的 Artifact Registry
  也有免費額度，超過的話一個月大約幾塊美金以內。記得設預算快訊。
- **規格**（`deploy_backend.py` 的 `RUN_FLAGS`）：1 GB 記憶體、1 CPU、單一請求最長 60 分鐘、最多 1 個執行個體
  （線上上課的連線訊號存在記憶體，只能有一個程序）。沒人用時會關掉，下一個請求等幾秒；`keep-awake.yml` 白天每 10 分鐘叫一次。
- **金鑰放在 Cloud Run 的環境變數**：專案裡有「檢視者」以上權限的人看得到。不要把 Google Cloud 專案權限隨便給別人。
- **訪客示範登入**：`TEATIME_ALLOW_DEMO_ACTOR=1` 保留王老師等訪客身分，方便 demo。真的給學生用時改成 `0` 再 `--env-only`。
- **Supabase 免費專案一週沒人用會暫停**：keep-awake 平常會避免；暫停了到 Supabase 按 Restore 就好。

## 課本單元（康軒教材）

智能出題的「課本單元」目錄在 `backend-py/curriculum/catalog_115.json`（只有書名、單元名稱和雲端硬碟檔案 ID，沒有課本內容）。
課本和試卷的文字第一次被用到時才從公開的雲端硬碟資料夾下載，存在資料庫的 `curriculum_files` 表，之後就不用再下載。

- 線上要先全部下載好（約 730 個檔案），不然老師第一次選到大單元要等一分多鐘：
  1. `backend-py/.env` 加一行 `ONLINE_DATABASE_URL=`，值和 `deploy/cloudrun.env` 的 `DATABASE_URL` 一樣（Supabase 連線字串）。
     **不要**改 `DATABASE_URL`，不然你本機的後端也會連到線上資料庫。
  2. 在 `backend-py` 資料夾執行 `.venv\Scripts\python.exe -m curriculum.prefetch --online`。
     本機已經下載過的會直接複製上去，其他的下載後線上、本機兩邊都存；中斷了再跑一次會從沒做完的地方繼續。
  - 只想下載到本機：拿掉 `--online`。可加 `--subject 數學 --grade 國二` 只下載一部分
- 新學年要更新目錄：`.venv\Scripts\python.exe -m curriculum.build_catalog --year 116`，再把 `store.py` 的 `SCHOOL_YEAR` 改成新的年度

## 本機資料要搬上去？

線上第一次啟動只有示範資料。想把本機 `teatime.db` 裡的學生、課程搬上線，跟 Claude 說一聲，再寫一個搬資料的小程式（需要 DATABASE_URL，在你電腦上跑）。
