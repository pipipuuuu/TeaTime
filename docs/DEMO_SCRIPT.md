# TeaTime — Live Demo Script (1.5 min, Dec. 18)

> Spoken part is in **English** (~210 words ≈ 90 seconds). Prep notes are in Chinese for the team.
> The MCP architecture has already been explained by the previous speaker — this part shows the system, not the diagram.

**One idea to repeat:** *Every piece of AI output is checked by code or by a second AI, and the teacher has the final say.*
Point at something on screen every time you make a claim (curriculum code, "verified by", source quote, "auto-fixed", "2/2 understood").

---

## Tabs (Chrome, guest teacher 王老師)

| Tab | Screen | Subject | Point at |
|---|---|---|---|
| A | 個人題庫 → 社會「地理 第3課 臺灣的地形」→ 一題的詳細（板塊／年輕地形） | Social Studies | `地Ab-Ⅳ-2 108 課綱` 和「✓ AI 驗算通過（獨立解題：cloudflare；出題：gemini）」；按 ✕ 可以看整批 8 題（含題組） |
| B | 個人題庫 → 數學「一元一次方程式」→ 三角形內角那一題的詳細 | Math | `A-7-3` 和「✓ AI 驗算通過（獨立解題：cloudflare；出題：gemini）」 |
| C | 管理學生 → 王大同 → 檢查課後複習（下課後自動出的，**還沒發布**），停在第 5 題 | Social Studies | 綠色「MCP 已自動修正，請核對」、出處「教材第 5 頁…」、最下面「MCP 驗證：5／5 題通過・自動修正 1 題」 |
| D | 管理學生 → 張雅婷 → 「臺灣的地形 等高線判讀」作業成效 | Social Studies | 「錯題已弄懂 2/2」、往下捲的星星助教對話 |
| 備用 | 和王大同上完課的「下課了」課堂回報＋給家長的訊息（**不要按送出**） | — | 評審問「上課那段呢？」才開 |

---

## Script

**[0:00–0:05] Opening**
> "We built the full loop for a private tutor: make an exam, teach the class, assign homework, let the student review with an AI tutor, and see the results. Let me show you the core parts."

**[0:05–0:30] Tab A — Smart exam generation (Social Studies)**
> "The teacher only picks a textbook unit. The system maps it to Taiwan's official curriculum — you can see the code here — learns the style of real publisher exams, and writes the whole test, including question sets.
> Before any question is saved, a *different* AI solves it on its own. This one was written by Gemini and independently solved by Cloudflare's model."

**[0:30–0:45] Tab B — Question bank (Math)**
> "Math works the same way. Because there is only one correct answer, the second AI solves it and compares. If the answers don't match, the question is flagged *'please check the answer'* — it never slips into an exam silently."

**[0:45–1:10] Tab C — After-class homework**
> "After class, the system writes homework from the pages we actually taught. Every question quotes its source in the textbook. Look at question 5: the checking agent solved it, got a different answer from the one the AI wrote, so it rewrote the question and marked it green. The teacher just reviews and publishes."

**[1:10–1:30] Tab D — Homework results**
> "When the student gets a question wrong, our AI tutor doesn't give away the answer — it asks guiding questions, like *'which way does water flow?'* The teacher sees that both wrong questions were understood in the end."

**[1:30] Closing**
> "So AI is used at every step — but every step is checked, and the teacher has the final say."

Too long? Shorten Tab B to its first two sentences.

---

## If a reviewer asks: "Isn't this just sending prompts to an AI?"

> "No. First, code checks every question: option format, distractors that are just the opposite of the answer, and whether the question can be found in the textbook. Then we cross-verify: questions written by Gemini are checked by Cloudflare's model, and the other way round. If verification can't run, we don't skip it — the question is marked *'unchecked'* with the reason. All of this is connected through our MCP tools."

Then point at question 5 in Tab C.

---

## 準備事項（中文，給組員）

- **不要按 F5／重新整理**：前端沒有每頁自己的網址，重新整理會回到首頁，要重新點進去。
- **分頁 C 不要按「發布」**：停在「老師核對」這一步才有東西可講。
- 題庫的考卷（分頁 A、B）和課後作業草稿（分頁 C，存在這台電腦的 Chrome 裡）都不會被示範資料重設洗掉。
- 訪客王老師登入時，距離上次重設超過 10 分鐘，會自動把課表、作業、學生作答重設成劇本（王大同今天的課永遠在 8 分鐘後開始）。
- **12/18 早上**：重新打開這幾個分頁（每個都是點三、四下就到，路徑見上表），課表日期才會是當天。
- **上課示範的陷阱（給負責上課那段的組員）**：下課後系統只用「停留滿 1 分鐘或畫過筆記」的頁面出作業。「GPS 與水資源」的第 4 個教學重點（其他增加可用水資源的方法）在**第 5 頁**；沒上到第 5 頁就下課，草稿會顯示「出題失敗：教學重點和教材對不上」。要嘛上課時翻到第 5 頁畫一筆，要嘛在草稿裡點頁碼 5、6 加進出題範圍再按「AI 依教材出題」（約 30 秒）。
- 用計時器練，超過 90 秒先縮短分頁 B。
