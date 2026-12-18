# TeaTime：給組員和 Claude 的共同規則

輔仁大學 AI 課期末專題：國中家教的老師／學生／家長系統，以 5 個 MCP server 為核心。回覆組員一律用**繁體中文**。

## 架構（2026-12-09 起後端搬到 Google Cloud Run）

| 部分 | 程式 | 線上在哪 | 怎麼更新 |
|---|---|---|---|
| 後端 FastAPI + 5 個 MCP server + AI 助理 | `backend-py/` | **Google Cloud Run**（專案 `teatime-516915`，台灣 asia-east1，服務 `teatime-api`） | 推到 master → `.github/workflows/deploy-backend.yml` 自動部署（免金鑰登入，GitHub 上不用設任何 Google 金鑰） |
| 老師端前端 | `teatime-frontend/` | Cloudflare Workers（`https://teatime-g4.teatime-tw.workers.dev`；12/17 改名，舊的 `teatime.…` 已停用、會回 error 1042） | 推到 master → `deploy-frontend.yml` |
| 星星助教（學生 PWA） | `ai-tutor/`，要複製到 `teatime-frontend/public/ai-tutor/` 並更新 `sw.js` 的 CACHE 版本 | 同上 `/ai-tutor/` | 同上 |
| 免費 AI（Llama＋Gemini 備用） | `ai-tutor/cloudflare/worker.js` | Cloudflare Worker `tutor.sapple0403.workers.dev` | 在 Cloudflare 網頁貼程式 |
| 資料庫、教材原始檔 | — | Supabase | 不用管 |

- **Render 已經不用了**（`render.yaml` 只是舊設定）。不要再去 Render 後台改設定、也不要叫組員去 Render 設金鑰。
- Java／Spring Boot（`src/`、`pom.xml`）是舊程式，沒有在用。
- 完整部署步驟：`DEPLOY.md`。

## AI 有三種（誰負責什麼）

- **老師的付費 AI（atptoken，`services/atp.py`）**：有設 `ATP_API_KEY` 就當主要的。出題 `gpt-6-luna`、驗算 `claude-haiku-5-5`（和出題不同公司）、國文複審／題組洩題 `gemini-3-5-flash-lite`（免費 Gemini 沒額度才用）、AI 助理 `gpt-6-luna`。
  老師規定：**不可以用中國大陸模型**（Qwen、DeepSeek、GLM、Kimi、MiniMax）、從最便宜的用、只能用在專題。這把金鑰其實什麼模型都開了，**只靠程式的白名單（`atp.PRICES`）擋**，不要把貴的或中國模型加進白名單。
  每天上限 `ATP_DAILY_USD`（預設 1 美元，用量記在資料庫 `ai_usage`）：到了、402 點數用完、403 沒開通，都自動改用免費的。健康檢查頁「付費 AI」看今天用了多少（不會呼叫它）。
  入口依模型不同：gpt 走 `/v1/chat/completions`、claude 走 `/v1/messages`、gemini 走 `/v1/models/{模型}:generateContent`；一律 `stream: false`、思考關掉；gpt **不要開 JSON 模式**（實測平台多塞 4,400 個輸入 token）；claude-haiku-5-5 不收 temperature。
- **免費的 Cloudflare Worker（Llama）**和**免費的 Gemini 金鑰**：付費的用不了時的備用；看圖只有 Gemini。
- **測試不可以呼叫付費 AI**：每個 `tests/test_*.py` 最前面都清空 `ATP_API_KEY`；新增測試檔也要加。組員在自己電腦測時，上限是各台電腦分開算的。

## 金鑰只有一份

- 線上後端的所有設定和金鑰都在負責部署的人電腦上的 `deploy/cloudrun.env`（不進 git，範本是 `deploy/cloudrun.env.example`）。
- 要改線上金鑰：改那個檔案 → `python deploy/deploy_backend.py --env-only`。**不要**到 Cloud Run 網頁上手動改環境變數（下次部署會被蓋掉）。
- 本機開發照舊用 `backend-py/.env`。不要把任何金鑰寫進程式、commit、或貼到聊天／截圖。
- 新增需要環境變數的功能時：同時更新 `backend-py/.env.example` 和 `deploy/cloudrun.env.example`，並在 `backend-py/routers/health.py` 加一項檢查。

## 出問題先查這兩個（不要用猜的）

1. **健康檢查頁**：`https://teatime-g4.teatime-tw.workers.dev/api/health`（本機 `http://127.0.0.1:8000/api/health`）。
   這一頁會真的叫每一把 Gemini 金鑰檢查（每 60 秒一次），會花 AI 額度：部署完只想確認新版上線，用 `/api/health/version`（不花額度）。
   資料庫、Supabase、每把 Gemini 金鑰、Cloudflare AI、5 個 MCP server、AI 助理、**最近一次出題的驗算結果**、Google、LINE 一頁看完，壞的會寫「怎麼修」。
2. **測 MCP**：`python deploy/check_online.py <網址>`。和瀏覽器一樣走 HTTP 連 5 個 server、列工具、實際呼叫一個工具。
   前端網址會連 Worker 轉送一起測；`http://127.0.0.1:8000` 測本機。

後端錯誤紀錄：Google Cloud Console → Cloud Run → teatime-api → 記錄（Logs）。

## 出題驗算（System 2）—— 一定要看得到有沒有跑

智能出題（MCP `questions.generate_exam`）每一題存進題庫前，會叫**另一個 AI** 驗算（`services/exam_service.py` 的 `_verify`）：
答案唯一的題目讓它獨立解題對答案，其他題型請它審查答案；Gemini 出的題給 Cloudflare 驗，反過來也一樣。

- 每一題的驗算結果存在 `content.ai_check`：`status` 是 `ok`（通過）／`issue`（有疑問，會標「請確認答案」）／`unchecked`（沒驗到，`note` 寫原因）／`na`（沒有答案可驗），`by` 是誰驗的、`made_by` 是誰出的。
- `generate_exam` 回傳 `verification` 摘要；`_meta.checked_by` 是 `program+ai`（AI 有驗）或 `program`（只有程式規則）。
- 老師畫面：出題完成頁顯示「AI 驗算：…」，有沒驗到的題目會顯示黃色警告、不自動跳走；題庫點開題目也看得到每題結果。
- **不可以**再讓驗算失敗時悄悄跳過（以前只寫一行 log「這批先不擋」，大家都不知道沒驗到）。驗不了就標 `unchecked` 並寫原因。
- **題組不可以洩題**（換句話說也不行）：答案不能是題材裡已經寫了的內容。字面一樣的由程式擋（`validation_service.answer_in_context`），換句話說的由驗算的 AI 判斷（`_verify(..., leak_check=True)`），另外一定再請 Gemini 判斷一次（`_leak_second_opinion`：Cloudflare 的 Llama 分不出判讀題和洩題，Gemini 說洩題、引用的句子又真的在題材裡就算）；Gemini 沒判斷到（沒金鑰、額度用完）要在題目的 `ai_check.leak_note` 和健康檢查頁標出來，不可以悄悄跳過；洩題就整組重寫，還是洩題的小題不存、寫明原因。讀文章的題組（國文／英文閱讀、克漏字，`READING_GROUPS`）不檢查。題組「自動」時和一般大題一樣先用 Gemini 出。
- **沒有答案的題目不存**：題組格式裡答案欄位是必填（`get_group_schema(item_types)`），小題漏寫答案就整組重寫；選擇題沒有答案一律當不合格（`_bad_format`），不可以存成「尚無答案」（沒答案就驗不了、也查不了洩題）。
- **兩個選項都對的單選題不存**：驗算的 AI 要在 `also_correct` 寫出還有哪個選項也算對（例如熱蘭遮城／安平古堡），有就重出，還是一樣就不存、寫明原因（不是存起來標「請確認答案」）。
- **針對弱點出題**（學生分析頁勾選常錯觀念）：每題考哪個子題由程式指定（`services/concept_parts.py`，表裡沒有的觀念才請 AI 拆），題目之間、和題庫裡以前出過的同觀念題目都要比（選項內容一樣也算重複；Gemini 再整份看一次有沒有互相洩題，沒看到要標 `overlap_note`）。
  每一題**先做圖再出題**（`services/charts.py`）：等高線圖整張由**程式**出（`make_contour`：山、山谷、山脊、地點都照子題擺好）；氣候圖也一樣（`make_climate`：測站叫甲地、乙地，夏雨冬雨、誰比較冷都由亂數決定），都不叫 AI、不花額度。程式算出圖上的事實給 AI 出題，再自己算一次答案（哪一地最陡、哪個月最多雨、哪一季最多雨、年溫差、高度差、河流流向…），和題目給的答案不合、圖上分不出答案、題目把圖上要讀的東西（地形、海拔、氣溫雨量的數字、夏雨冬雨、誰比較冷、排序、測站在哪…）直接寫出來、正確選項沒指到圖上的東西（只考原理），都重出，不可以只靠 AI 驗算（實測過 AI 驗算把錯的季節說成對）。
- **洩題先用程式擋、不花額度**：一般題目題幹自己寫出答案（`validation_service.answer_in_stem`）、題組答案在題材裡（`answer_in_context`）、讀圖題寫出圖上的東西（`charts.tells_chart`）都由程式判斷；程式已經擋下來的題目不送 AI 驗算、也不送 Gemini 比對（省額度）。換句話說的洩題才靠驗算的 AI（審題時一併判斷，不多叫一次）。
- **國文像老師出題：程式先決定每題考什麼（`services/zh_bank.py`）**：選擇題輪流考字音、字形、成語運用、修辭、詞義、文意（每種寫了考什麼能力、誘答怎麼設計）；改錯字指定考古題常見錯字（`PAIRS`）、字音字形指定易讀錯字（`MISREAD`，讀音照簡編本）；有教材時優先考教材裡出現的詞。清單都用辭典驗證過（`tests/test_zh_bank.py`），新增時錯寫只能差一個字、錯的寫法不能也是辭典的詞。字音選擇題由程式查簡編本讀音判斷哪個選項對（`_zh_sound_options`）。
- **國文以國中標準為準（查辭典，不花額度）**：`services/moe_dict.py` 查專案裡的教育部《國語辭典簡編本》（`backend-py/data/dict_concised.json.gz`，依《一字多音審訂表》；怎麼更新見 `data/README.md`），沒收的詞才查重編本（萌典）。
  字音題讀音和辭典不同就**照辭典改正**（記在 `content.dict_check`），用了辭典沒有的詞（例如「針芒相對」）就重出；改錯字的錯字要和正字形近或音近、訂正後是辭典的詞、錯的寫法本身不能也是詞；
  字形選擇題由程式查辭典決定哪些選項對（實測 Gemini 說「再接再勵」寫法正確）；注釋題把簡編本釋義給驗算的 AI 當標準。
  國文選擇題另外請 Gemini 逐一選項複審（`_zh_review`）：兩個以上選項對、答案不對、題目本身有缺陷、**兩個以上**誘答選項一眼就能排除（沒有鑑別度）都重出；只有一個誘答比較弱就存起來、在 `zh_note` 註記哪個選項比較弱（老師決定：一個弱選項就重出，實測重出十幾次還補不滿）；**Gemini 沒審到（沒金鑰、額度用完）就不存**（老師要求），`skipped` 寫明原因、不重出也不補題（審不了，白花出題額度），`verification.zh_dropped` 記幾題、健康檢查頁亮黃燈。Gemini 金鑰多放幾把（不同 Google 帳號的專案）就比較不會遇到。
- **自然科**（`prompt_service.is_science`）：出題和驗算多一段「科學內容要正確」（`SCIENCE_RULE`、`_SCI_RULE`，和審題同一次，不多叫 AI）；整份考卷也跑「題目之間重複、互相洩題」的 Gemini 檢查（`_overlap_check`，原本只有針對弱點出題）。實驗／數據題組的數據表由程式畫成折線圖或長條圖（`charts.science_chart`，不叫 AI），附在該組第一個存進題庫的小題；考卷排版時自然科的大題照智能出題的設定（`examLayoutCore.scienceSections`），其他科目照題型分；題材裡用「｜」寫的數據（連續兩行以上）**每一科**都排成表格（考卷預覽、列印、Word 都是；社會的氣候資料也是），表格要一行一列寫，不要用「；」接成一行。自然科**看圖題**：構造圖（顯微鏡、細胞、消化系統、心臟…）用**課本原圖**——智能出題選自然的課本單元時，前端用 `/api/materials/curriculum/{unit_id}/file` 拿課本 PDF（後端從出版社公開雲端下載、存在檔案儲存），照讀圖出題的流程請 AI 看圖、題目附裁下來的原圖（課本 PDF 常超過 Cloud Run 一次回應 32MB 的上限，所以分段傳；看圖先用老師付費的 Gemini `atp-review`，不能用才用免費的；洩題、重複這些 Gemini 檢查照舊先用免費的，沒額度才用付費的）。另外兩種由程式出資料、畫圖、算答案（`services/sci_figures.py`，和社會的氣候圖一樣）：顯微鏡視野（玻片往哪移）、酵素活性曲線，選擇題大題每 4 題約 1 題；AI 照圖上的事實出題並填 `ask_part`，程式依圖再對一次答案（`charts.check_answer` 的 `sci`），對不上就重出。
- **社會科**（`prompt_service.is_social`）：驗算時程式從**完整**課本（不是濃縮過的 8000 字）挑出和這批題目最相關的幾段（約 1500 字，`exam_service._textbook_refs`）附給驗算的 AI，年代、人物、地名、制度和課本不合就算有問題（實測題組寫 1723 年設澎湖廳，課本是 1727 年，驗算的 AI 照題材解題就判通過），和審題同一次、不多叫 AI，`ai_check.how` 會寫「（對照課本）」。答案平均分配（A～D）時解析裡單獨寫的字母也跟著換（自然、社會、國文；實測歷史卷 4 題單選 3 題解析說正確答案是錯的）。選好幾課出題時，對課綱考點平均取樣整份教材（`syllabus_service._spread`），提示詞寫明每一課都要分到考點，考點再依歷／地／公輪流排（`_interleave`），題數少也每科都考到（實測選歷史＋公民，只取樣時 6 個考點還是全挑歷史）。
- **國文照出版社課次卷的出法**（範例在 `src/康軒 一上教材/國文/…/07.課次卷`）：
  國字注音、注釋只寫課文的詞語（「「闔」上眼睛：___」「朦朧：___」），前面不加說明；詞語和答案從這一課課次卷的「國字注音」「注釋」大題抓（`services/zh_words.py`、`curriculum.store.word_bank`），清單裡有的答案要一樣，程式擋、不花額度。
  閱讀題組的文章**不可以讓 AI 自己寫**（老師：考卷都是找課外的真實作品，AI 的感受和專業的不一樣）：選課本單元出題時，題材只能用出版社試卷題組裡註明「改寫自／節選自」的文章（`services/zh_passages.py`、`curriculum.store.outside_texts`，先用這一課的，再找年級接近的別課）。
  AI 在 context 寫「第幾篇」，程式換成原文＋出處；不是清單裡的文章就退回（`NOT_OUTSIDE`），清單用完就不出、寫明原因，不叫 AI 自己找。雙欄排版的卷出處可能接錯文章，題號順序亂掉的不收。
  小題考語意理解（詞句在文中的意思、段落大意、作者想法、主旨、推論），答案要在文章裡找得到根據，不考主觀感受。單選題照課次卷輪流考字音、字形、詞義、成語、修辭、文意、手法、作者文體、課外短詩（`ZH_SINGLE_WAYS`）。
  國文題目有簡體字就重出（`text_clean.non_big5`，程式擋）：實測 Llama 寫「闔」和「闭」同音、驗算的 AI 也說對。
  國文課綱不照順序分配：AI 從國文課綱挑，國字注音／注釋固定 Ab-Ⅳ-1／Ab-Ⅳ-4。查課綱代碼一定要帶科目（國文和自然都有 Ba-Ⅳ-2）。
- 課本 PDF 抽文字的規則改了，要把 `curriculum/drive.py` 的 `TEXT_VERSION` 加 1，資料庫裡舊的文字下次用到時才會重抽（以前直排課本的疊字「輕輕」被刪成「輕」）。
- 改了出題或驗算的程式，至少本機出一份小考卷，確認 `verification.checked` 不是 0，再推。

## 開發習慣

- 推到 master 就會自動上線。demo 前一天大家先停止推。推之前本機先跑過：後端 `start.bat`（或 uvicorn），前端 `npm run dev`。
- 程式註解、錯誤訊息、給老師看的文字都用繁體中文；錯誤訊息要說「怎麼辦」，不要只說「失敗」。
- 新增 MCP 工具：放在 `backend-py/mcp_servers/` 對應的 server，前端會用 tools/list 自動發現，不用改前端的工具清單。
