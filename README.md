# TeaTime

**Group 4 — Smart Question Generation, Learning Progress Tracking & Parent Communication**

AI Language Model System Integration · Final Project · Fu Jen Catholic University

TeaTime is an MCP-based AI teaching assistant for private tutors who teach junior-high students one-on-one. It connects the **tutor** (web app with an AI assistant), the **student** (Star TA homework helper, a PWA) and the **parent** (reports and messages right in LINE).

- Live demo: <https://teatime-g4.teatime-tw.workers.dev>
- Architecture diagram (high resolution): [`docs/architecture.svg`](docs/architecture.svg) · [`docs/architecture.png`](docs/architecture.png)
- AI verification log: [`VERIFICATION_LOG.md`](VERIFICATION_LOG.md)

---

## 1. Pain points and KPIs

**Target users:** private tutors who teach many junior-high students, one-on-one.

| # | Pain point | What TeaTime does |
|---|---|---|
| 1 | Hard to track student progress and contact parents across different apps | One place for records, scores, Star TA chats and LINE messages |
| 2 | AI-generated questions are not always reliable | Every question is checked by code rules **and** re-solved by a second AI before it is saved |
| 3 | Lesson preparation takes time | Questions are drafted from the textbook pages taught in class; scheduling is done by chatting |

| KPI | Goal | How it is measured in the system |
|---|---|---|
| KPI 1 | A clear view of student progress | Records server + Report Agent combine scores, homework and Star TA chats into one student page |
| KPI 2 | Faster and more reliable question generation | `generate_exam` returns a `verification` summary (`checked`, `ok`, `issue`, `unchecked`) for every exam; questions that fail are not saved |
| KPI 3 | Better scheduling and easier administration | Calendar + Notify servers; nothing is booked or sent to a parent without the tutor's approval |

---

## 2. MCP architecture

![TeaTime MCP architecture](docs/architecture.png)

```
 MCP clients (users)        Tutor Web App  ·  Student App + Star TA  ·  Parent page / LINE
        │  chat → /api/agent                      │  Streamable HTTP (JSON-RPC) → /api/mcp/<server>/mcp
        ▼                                         │
 MCP Host = the tutor's AI assistant (multi-agent) │
   Orchestrator ─┬─ Question Generation Agent     │
                 ├─ Report Agent                  │
                 └─ Scheduling Agent              │
   (each agent may only use its own tools: tool scoping)
        │  tools/call                             │
        ▼                                         ▼
 ToolGuard (every call): role (RBAC) → data ownership → tutor approval → rate limit → audit log
        │
 5 MCP servers (65 tools, discovered with tools/list)
   Library (RAG) · Questions · Records · Notify · Calendar
        │
 External: Supabase (PostgreSQL + textbook files) · Gemini · Cloudflare Workers AI (Llama 3.3 70B) · LINE Messaging API · Google (login, Calendar)
```

### The five MCP servers

All servers live in [`backend-py/mcp_servers/`](backend-py/mcp_servers) and are mounted by FastAPI at `/api/mcp/<id>/mcp` (Streamable HTTP). The browser clients list tools with `tools/list`, so adding a tool needs no front-end change.

| Server | File | Tools | What it does | Example tools |
|---|---|---|---|---|
| Library (RAG) | `library.py` | 6 (+2 resources) | Find textbook material (Kang Hsuan texts) for a lesson | `search_materials`, `get_material`, `list_curriculum` |
| Questions | `questions.py` | 11 | Generate questions/exams and check answers (System 2) | `generate_exam`, `review_questions`, `validate_question` |
| Records | `records_server.py` | 27 (+1 prompt) | Learning records, scores, progress summaries | `list_students`, `get_student_performance` |
| Notify | `notify_server.py` | 10 (+1 prompt) | Draft and send LINE reports, fee reminders | `send_line_message`, `send_payment_reminder` |
| Calendar | `calendar_server.py` | 11 (+1 resource) | Scheduling and reminders | `list_classes`, `create_class`, `cancel_class` |

Security for every tool call is in [`backend-py/mcp_servers/security.py`](backend-py/mcp_servers/security.py) (ToolGuard). Write actions such as `create_class` or `send_line_message` require the tutor's approval.

### Multi-agent host

[`backend-py/agent/`](backend-py/agent): `orchestrator.py` routes a request by keyword (LLM fallback) to the Question Generation, Report or Scheduling agent; `mcp_host.py` is the shared MCP client layer; `interceptor.py` asks for approval before write tools; `verifier.py` is the System 2 checker.

### System 2: question generation and checking

```
Question Generation  →  Rule Check (code)  →  AI Cross-Check            →  Tutor Review
Gemini / Llama          format, leaks,         another AI solves it         flagged items
                        duplicates, charts     (Gemini ↔ Llama)
```

- Each saved question stores `content.ai_check` (`ok` / `issue` / `unchecked` / `na`, who made it, who checked it). A question that could not be checked is marked `unchecked` with the reason — never silently skipped.
- Questions with no answer, with two correct options, or that leak the answer from the reading passage are rewritten, and dropped (with the reason) if they still fail.
- Climate charts and contour maps: the AI writes the data, **code draws the chart and computes the answer** ([`services/charts.py`](backend-py/services/charts.py)).
- Code: [`backend-py/services/exam_service.py`](backend-py/services/exam_service.py), [`validation_service.py`](backend-py/services/validation_service.py).

See [`VERIFICATION_LOG.md`](VERIFICATION_LOG.md) for real System 1 failures and how System 2 fixed them.

---

## 3. Repository layout

> The course asks for `src/`. In this project the working source code is in `backend-py/`, `teatime-frontend/` and `ai-tutor/`. **The root `src/` folder, `pom.xml` and `mvnw` are an old Java/Spring Boot prototype that is no longer used.**

| Path | What it is |
|---|---|
| `backend-py/` | FastAPI back end: 5 MCP servers (`mcp_servers/`), multi-agent host (`agent/`), services, routers, tests |
| `teatime-frontend/` | Tutor web app and parent page (React + Vite + Tailwind) |
| `ai-tutor/` | Star TA student PWA; `ai-tutor/cloudflare/worker.js` is the Cloudflare Worker for Llama + Gemini fallback |
| `docs/` | Architecture diagram, MCP design notes, test method, demo script |
| `deploy/` | Deployment scripts for Google Cloud Run and the online MCP checker |
| `VERIFICATION_LOG.md` | System 1 failure cases → System 2 fixes |

---

## 4. Installation and running

### Requirements

- Python 3.13
- Node.js 20+
- A Gemini API key and/or a Cloudflare Workers AI account (for AI features)
- Optional: Supabase project (PostgreSQL), LINE Messaging API channel, Google OAuth client

### Set up keys

Never commit real keys. Copy the example file and fill in your own values:

```bash
cp backend-py/.env.example backend-py/.env
```

For deployment, `deploy/cloudrun.env.example` lists every setting the online back end needs.

### Run locally (Windows, one click)

Double-click `start.bat`. On the first run it creates the Python virtual environment and installs packages, then opens:

- Back end: <http://localhost:8000> (health check: <http://localhost:8000/api/health>)
- Front end: <http://localhost:5173>

### Run locally (manual)

```bash
# back end
cd backend-py
python -m venv .venv
.venv/Scripts/activate          # macOS/Linux: source .venv/bin/activate
pip install -r requirements.txt
uvicorn main:app --port 8000 --reload

# front end (new terminal)
cd teatime-frontend
npm install
npm run dev
```

### Check the MCP servers

```bash
python deploy/check_online.py http://127.0.0.1:8000
```

This connects to all 5 MCP servers over HTTP (like the browser does), lists their tools and calls one tool on each.

### Tests

```bash
cd backend-py
python -m pytest tests
```

### Deployment

- Back end → Google Cloud Run (`asia-east1`), deployed automatically by `.github/workflows/deploy-backend.yml` on push to `master`.
- Front end and Star TA → Cloudflare Workers, deployed by `.github/workflows/deploy-frontend.yml`.
- Full steps: [`DEPLOY.md`](DEPLOY.md).

---

## 5. Team contributions

| Member | GitHub | Contribution | Main responsibilities |
|---|---|---|---|
| 陳思潔 | szu | 20% | Tutor web app UI, Star TA PWA, MCP server integration, AI quota handling |
| 廖千霈 | pipipupu | 20% | Back-end architecture and Cloud Run deployment, System 2 verification pipeline, tutor web app, poster and demo script |
| 張容維 | Wendy | 20% | Exam generation features (numbering, teacher/student versions, refill to target count), Gemini status page |
| 吳文綺 | Yuli | 20% | Weakness-targeted question generation, chart-based questions (code draws charts and computes answers), tests |
| 盧彥寧 | luyanning | 20% | Auto-fixing questions that fail verification, Star TA tutoring fixes, English content |

---

## 6. Tech stack

FastAPI · MCP Python SDK (Streamable HTTP) · React 19 + Vite + Tailwind · PWA · PostgreSQL (Supabase) · Gemini · Cloudflare Workers AI (Llama 3.3 70B) · LINE Messaging API · Google Cloud Run · Cloudflare Workers
