# TeaTime — Live Demo Script (1.5 min, Dec. 18)

> Spoken part is in **English** (~210 words ≈ 90 seconds), each line followed by its Chinese translation.
> The MCP architecture has already been explained by the previous speaker — this part tours the system, then shows where AI output is checked.

## Tabs (Chrome, guest teacher 王老師, in this order)

| Tab | Opens on (page level) | Click live |
|---|---|---|
| 1 Home | AI 助理首頁：今天的課、要注意的學生、聊天框 | — (point at the left menu) |
| 2 Question bank | 個人題庫：社會「地理 第3課 臺灣的地形」8 題，每題有課綱代碼；往下是數學 | 「臺灣由於所處的板塊位置特殊…」那題的 👁 查看（不要點「觀察到圖中…」那題） |
| 3 After-class homework | 王大同的「檢查課後複習」，從「這次出題範圍」開始 | 往下捲到第 5 題的綠色「MCP 已自動修正，請核對」 |
| 4 Student page | 張雅婷的學生頁（學生資料、排課、家長 LINE 訊息） | 往下捲到課後作業 →「臺灣的地形 等高線判讀」的「查看」 |
| Backup | 和王大同上完課的「下課了」課堂回報（不要按送出） | 評審問到上課才開 |

## Script

```text
Script
[0:00–0:05] Opening

"We built the full loop for a private tutor: exams, classes, homework, an AI tutor for students, and progress reports."

我們為家教老師打造了完整的教學循環：出考卷、上課、課後作業、陪學生複習的 AI 助教，以及學習成效報告。

[0:05–0:20] Tab 1 — System tour (Home)
(Point at the left menu while speaking / 邊講邊指左邊的選單)

"This is the teacher's home page — an AI assistant that shows today's classes and the students who need attention, and can schedule classes or message parents by chat. The menu on the left has everything else; I'll focus on how AI output is checked."

這是老師的首頁，也是一個 AI 助理：它會列出今天的課和需要注意的學生，老師也可以直接用聊天的方式請它排課或通知家長。左邊的選單是其他所有功能；接下來我會著重說明 AI 產出的內容是怎麼被檢查的。

[0:20–0:40] Tab 2 — Question bank (Social Studies + Math)
(Click "view" on the plate-tectonics question / 點板塊那題的「查看」)

"Each exam is generated from a textbook unit, and each question is tagged with Taiwan's official curriculum code. Before saving, a second AI solves it independently — this one was written by Gemini and solved by Cloudflare's model. Math works the same way: if the two answers don't match, the question is flagged 'please check the answer'."

每份考卷都是從課本單元產生的，每一題都標上台灣 108 課綱的代碼。題目存進題庫之前，會由第二個 AI 獨立解題——這一題由 Gemini 出題、Cloudflare 的模型解題。數學也一樣：兩邊答案對不上，題目就會被標記「請確認答案」。

[0:40–1:00] Tab 3 — After-class homework
(Scroll down to question 5 / 往下捲到第 5 題)

"After class, homework is written only from the pages we taught, and every question quotes the textbook. Here, the checking agent got a different answer from the AI, so it fixed the question and marked it green for the teacher to review."

下課後，系統只用這堂課實際上到的頁面出作業，每一題都會引用課本原文當出處。這一題驗證代理算出的答案和 AI 原本寫的不一樣，所以系統自動修正，並標成綠色請老師核對。

[1:00–1:22] Tab 4 — Student page & homework results
(Scroll to homework, click "view" / 往下捲到課後作業，點「查看」)

"Each student has a page with the schedule, parent messages and progress. When she answered wrong, our AI tutor asked guiding questions instead of giving the answer, and she understood both questions in the end."

每位學生都有自己的頁面，看得到課表、家長訊息和學習進度。學生答錯時，我們的 AI 助教不會直接給答案，而是用提問引導她思考，最後兩題錯題她都弄懂了。

[1:22–1:30] Closing

"So AI helps at every step — but every step is checked, and the teacher has the final say."

所以 AI 參與了每一個步驟，但每一步都經過檢查，最後的決定權在老師手上。

""""""
Too long? Cut the math sentence in Tab 2 first.

If a reviewer asks: "Isn't this just sending prompts to an AI?"
"No. First, code checks every question: option format, distractors that are just the opposite of the answer, and whether the question can be found in the textbook. Then we cross-verify: questions written by Gemini are checked by Cloudflare's model, and the other way round. If verification can't run, we don't skip it — the question is marked 'unchecked' with the reason. All of this is connected through our MCP tools."

太長的話：先刪掉分頁 2 的數學那一句。

評審問：「這不就只是把提示詞丟給 AI 嗎？」
「不是。首先，程式會檢查每一題：選項格式、錯誤選項是不是只是正確答案的相反說法，以及題目能不能在課本裡找到依據。接著做交叉驗證：Gemini 出的題交給 Cloudflare 的模型檢查，反過來也一樣。如果驗證沒辦法執行，我們不會直接跳過，而是把題目標成『沒驗到』並寫出原因。這些步驟全部透過我們的 MCP 工具串起來。」
（講完點分頁 3 的第 5 題給他看）
""""""
```

## 準備事項（中文，給組員）

- **不要按 F5／重新整理**：前端沒有每頁自己的網址，重新整理會回到首頁，要重新點進去。
- **分頁 3 的彈窗不要關**：「補寫並出題」重出的題目只存在這個彈窗裡，沒有存回草稿，關掉第 5 題的自動修正就沒了。也不要按「發布」。
- 題庫的考卷（分頁 2）不會被示範資料重設洗掉。課後作業草稿存在這台電腦的 Chrome 裡。
- 訪客王老師登入時，距離上次重設超過 10 分鐘，會自動把課表、作業、學生作答重設成劇本（王大同今天的課永遠在 8 分鐘後開始）。
- **12/18 早上**：重新打開這幾個分頁，課表日期才會是當天。
- **上課示範的陷阱（給負責上課那段的組員）**：下課後系統只用「停留滿 1 分鐘或畫過筆記」的頁面出作業。「GPS 與水資源」的第 4 個教學重點（其他增加可用水資源的方法）在**第 5 頁**；沒上到第 5 頁就下課，草稿會顯示「出題失敗：教學重點和教材對不上」。要嘛上課時翻到第 5 頁畫一筆，要嘛在草稿裡點頁碼 5、6 加進出題範圍再按「AI 依教材出題」（約 30 秒）。
- 用計時器練，超過 90 秒先刪分頁 2 的數學那一句。
