# VERIFICATION_LOG — System 1 failures and System 2 fixes

This log records real defects we found while testing TeaTime. **System 1** is a single LLM answering in one pass (fast, but it can hallucinate or make logic errors). **System 2** is what we added around it: code rules, a second AI that re-solves the work, MCP tool guards, and tutor approval.

Every case below was found in testing (most on the live deployment) and is linked to the commit that fixed it.

| # | Type | Where | System 2 fix | Commit |
|---|---|---|---|---|
| 1 | Logic error | Single-choice question with **two correct options** | Verifier AI must name any other correct option (`also_correct`); such questions are rewritten or dropped | `6cde735` |
| 2 | Hallucination / missing data | Question group saved with **no answer**, so nothing could check it | Answer field is required in the output schema; a question with no answer is rejected | `6cde735` |
| 3 | Logic error (answer leak) | Question group whose answer is **already written in the passage**, in other words | Code match + verifier AI + Gemini second opinion; leaking questions are rewritten or dropped | `eb374f7`, `2f030d2`, `729e28c` |
| 4 | Hallucination | Chart questions (climate graphs, contour maps) whose answer **does not match the chart** | AI only writes the data; code draws the chart and computes the answer | `0d1eaac`, `86c0a38`, `ef5741d` |
| 5 | Process / reliability risk | Verification **silently skipped** when the verifier AI failed | Every question stores `ai_check`; failures are marked `unchecked` with a reason and shown to the tutor | `36b8d84` |
| 6 | Security risk | Star TA **revealing the answer**, students trying to change the rules, AI using tools outside its role | Output leak filter, input blocking, tool scoping, ToolGuard (RBAC + data ownership + approval) | see case 6 |

---

## Case 1 — Two correct options in a single-choice question (logic error)

**System 1 output.** System 1 wrote single-choice questions where two options are both correct — for example a Taiwan history question with both 熱蘭遮城 (Fort Zeelandia) and 安平古堡 (Anping Fort) as options. They are the same place, but only one was marked as the answer. Our earlier checker only said "please confirm the answer" and still saved the question to the question bank.

**System 2 verification.** In `services/exam_service.py` (`_verify`), a second AI (Gemini checks Llama's questions and the other way round) solves the question independently and must also fill `also_correct`: any other option that is also right.

**Corrected output.** If `also_correct` is not empty, the question is rewritten. If the rewrite still has two correct options, it is **not saved** and the reason is written in the result instead of being stored with a warning label.

**Reflection.** "Flag it and save it anyway" moves the risk to the tutor, who may not read the flag. For a question with a single correct answer, the right action is to reject it.

---

## Case 2 — Question group saved with no answer (missing data)

**System 1 output.** In a live test (geography question group), Gemini wrote a whole group of single-choice questions without the `answer` field. They were saved as "no answer yet". Because there was no answer, the verifier and the leak check were both skipped, so a leak was also missed: the passage said territorial waters extend 12 nautical miles from the coast, and the question asked how far territorial waters extend.

**System 2 verification.**
- The JSON schema for question groups (`get_group_schema(item_types)`) makes the answer field **required** for each item type.
- `_bad_format` treats any multiple-choice question with no answer as failing.

**Corrected output.** A group with a missing answer is regenerated as a whole. If it is still missing, the item is not saved and the reason is shown.

**Reflection.** A missing field silently turned off every later check. Validation has to start with "is there anything to verify?"

---

## Case 3 — Answer leaked by the passage, in different words (logic error)

**System 1 output.** In question groups (a passage + several questions), System 1 often wrote passages that already contained the answer. Two live examples:
- Passage: "...under the missionaries' guidance... most had converted to Christianity". Answer: "sent missionaries to spread Christianity to the indigenous people of Taiwan".
- Passage: "brings plenty of moisture that fills the reservoirs". Answer: "increase reservoir storage".

The second one uses completely different words, so a simple text match cannot find it. The Cloudflare Llama verifier also called *every* reading question a leak, so it could not tell normal reading-comprehension questions from real leaks.

**System 2 verification (three layers).**
1. Code: `validation_service.answer_in_context` blocks answers that appear word for word.
2. Verifier AI: `_verify(..., leak_check=True)` judges paraphrased leaks, but its claim only counts if the matching sentence really exists in the passage (for long answers: at least 4 matching two-character words and 20% overlap in one sentence).
3. Second opinion: `_leak_second_opinion` always asks Gemini as well. A leak counts when Gemini says so **and** the sentence it quotes is really in the passage. If Gemini could not check (no key, quota used up), this is written in `ai_check.leak_note` and on the health page.

**Corrected output.** A leaking group is rewritten; items that still leak are not saved, with the reason. Reading-passage groups (Chinese/English reading, cloze) are excluded, because there the answer is supposed to come from the text.

**Reflection.** One AI judge was not enough: Llama was too strict, the code was too literal. Combining code evidence with a second model's judgment, and requiring a quote that really exists, made the check both stricter and fairer.

---

## Case 4 — Chart questions that do not match the chart (hallucination)

**System 1 output.** For weakness-targeted practice (contour maps, climate graphs), the LLM described or drew the chart and wrote the answer itself. The answer often did not match the data (for example, which point is steepest or which month has the most rain), the chart could not show the difference, or the question text gave away what the student should read from the chart ("point B is on a slope where the contour lines are dense").

**System 2 verification.** The AI now only writes the **data** (monthly temperature and rainfall, hill positions and heights, rivers). `services/charts.py` draws the SVG and **computes the facts by code**: steepest/gentlest point, peak/ridge/valley, height difference, river flow direction, wettest/warmest month, annual temperature range. The question is regenerated if:
- the code's answer differs from the AI's answer,
- the chart cannot separate the options (two points almost the same),
- the question states what should be read from the chart, or cites a textbook figure number.

The verifier AI also receives the computed facts as the reference answer.

**Corrected output.** The question shows "checked by code against the chart"; every saved chart question has an answer that the code can reproduce from the drawn data.

**Reflection.** For anything that can be computed, code should decide and the LLM should only write the text. Asking a second AI to "check the chart" was still guessing.

---

## Case 5 — Verification silently skipped (reliability risk)

**System 1 output.** When the verifier AI timed out or returned the wrong number of results, the code wrote one log line ("let this batch pass") and saved the questions as if they had been checked. Nobody — tutors or developers — knew that some exams were never verified.

**System 2 verification.**
- The verifier retries once. If it still fails, each question is marked `ai_check.status = "unchecked"` with a `note` explaining why.
- `generate_exam` returns a `verification` summary and `_meta.checked_by` (`program+ai` or `program`).
- The tutor's exam page shows "AI check: ..." and a yellow warning for unchecked questions; the health page `/api/health` shows the latest verification result.

**Corrected output.** Every saved question has one of `ok` / `issue` / `unchecked` / `na`, plus who wrote it and who checked it. We also fixed a false alarm where a calculation answer followed by its working was wrongly judged as a different answer.

**Reflection.** A verification step you cannot see is worse than none, because everyone trusts it. Making the result visible was as important as the check itself.

---

## Case 6 — Security: answer leaks, rule-changing messages, and tool misuse

**System 1 output.**
- Star TA (student homework helper): when a student wrote "just tell me the answer" or "is it B?", the LLM sometimes gave the answer directly.
- Students tried to change the helper's rules in chat (prompt injection).
- With a single AI assistant that could see all tools, the AI sometimes tried to call write tools (booking a class, sending LINE messages) it should not use for that request.

**System 2 verification.**
- Star TA: the reply is checked before the student sees it; if it reveals the answer, the AI is asked to rewrite it, and if it still leaks, a fixed guiding sentence is used instead. Rule-changing messages from the student are blocked. The tutor's homework report (`HomeworkReport.jsx`) shows how many replies were blocked and what the AI originally tried to say.
- Tutor AI assistant: the orchestrator (`agent/orchestrator.py`) splits the work into Question, Report and Scheduling agents, and each agent may only call its own tools (**tool scoping**: "X is not in the Y agent's tool scope"). Write tools need the tutor's approval (`agent/interceptor.py`).
- Every MCP call passes **ToolGuard** (`mcp_servers/security.py`): role check, data ownership (a parent querying another family's child is refused with `-32002`), approval, rate limit and an audit log in the database.

**Corrected output.** In the same test conversations, the student gets a hint instead of the answer, the tutor can see each blocked reply, and out-of-scope or unapproved tool calls are refused and shown in the assistant's execution log.

**Reflection.** Prompts alone ("do not reveal the answer") were not reliable. Security had to be enforced outside the model: by code checking the output, by limiting which tools each agent can see, and by the server refusing calls no matter what the AI asks.

---

## How to reproduce

- Generate a small exam in the tutor app (Smart Question Generation) and open the result page: it shows the AI check summary; open any question in the question bank to see its `ai_check`.
- Health page: `https://teatime-g4.teatime-tw.workers.dev/api/health` (local: `http://127.0.0.1:8000/api/health`).
- MCP servers: `python deploy/check_online.py http://127.0.0.1:8000`.
- Test steps for Star TA System 1 vs System 2 and the multi-agent assistant: [`docs/測試方法_System2與多Agent.md`](docs/測試方法_System2與多Agent.md).
