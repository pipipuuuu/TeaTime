// ======================================================================
// 檔案：ai-tutor/home.js（teatime-frontend/public/ai-tutor/home.js 是同一份的複本，兩份要一起改）
// 這是什麼：星星助教 APP（學生端）的外框：登入、首頁、學習分析、行事曆、信箱、上課視訊。
//          作業和 AI 家教對話在 index.html；這個檔案負責「跟 TeaTime 後端拿資料」的部分。
// 這個檔案的區塊（往下依序）：
//   1. 訪客示範資料、小工具
//   2. MCP client：mcp(user, server, tool, args)
//   3. loadData：一次平行讀課表、成效、邀請、老師
//   4. 登入（Google）／第一次登入填基本資料
//   5. 首頁、記給老師的問題、信箱、學習分析、行事曆、上課提醒、視訊教室
// 對應課程（PPT）：
//   【第 5 週 P3–P4】星星助教是另一個 MCP Host／Client，和老師端連同一組 server
//   【第 11 週 P33–P35】標準化協定＋共享資源層：老師端、學生端、家長頁讀的是同一份資料
//   【第 9 週 P20–P22】情境式授權：學生只拿得到自己的資料（server 會檢查）
//   【第 10 週 P50、P59】Promise.allSettled 平行呼叫 4 個工具
//   【第 12 週 P32】優雅降級：連不到後端時，訪客改看示範資料，不會整個 APP 壞掉
// ======================================================================
// 星星助教 APP 的學生端外框：登入／註冊／訪客、上方導覽列、個人檔案，以及三個頁面：
//   首頁：問候、下一堂課（加入視訊）、尚未完成的作業、隨時問星星助教
//   學習分析：成績、完成率、要再練習的觀念、作業與發問紀錄
//   行事曆：月曆（版型和老師端一樣）、上課提醒
//
// 資料都透過 MCP 拿（和 TeaTime 老師端、家長頁用同一組 server，見 backend-py/mcp_servers/）：
//   calendar/list_classes            → 首頁下一堂課、行事曆、上課提醒（所有老師的課）
//   records/get_student_performance  → 學習分析
//   records/get_exam_progress        → 學習分析：學校段考、模考成績和進步
//   records/list_my_invites、answer_invite → 信箱：老師的課程邀請
//   records/list_my_teachers         → 我的老師（一個學生可以有好幾位家教）
//   records/record_attempt           → 作業交卷後把分數寫回去，老師端看得到
// 每次呼叫都在 _meta 帶「我是誰」（學生帳號），server 只回這位學生自己的資料。
// 帳號之後改接 Google 登入；現在先存在這台裝置的瀏覽器裡（示範用）。
// 連不到 TeaTime 後端時（例如 APP 單獨部署），訪客會看到示範資料。
// 作業：records/list_assignments 從後端讀，存在這台手機（tutor2.assignments／tutor2.submissions）給 index.html 用；
//   寫作業的紀錄用 records/save_submission 存回後端。發問紀錄（tutor2.asks）還是只存在這台手機。
(function () {
  "use strict";
  if (new URLSearchParams(location.search).get("mode") === "teacher") return;

  // 訪客 = 後端示範資料裡的王大同（帳號 datong，見 backend-py/mcp_servers/seed.py；demo 的主角：王老師教社會、陳老師教數學）
  const GUEST = { id: "guest", name: "王大同", grade: "國二", school: "泰山國中", account: "datong", guest: true };
  // 連不到後端時給訪客看的示範資料（課程 id 和後端一樣，視訊才會進到同一間教室）
  const at = (days, h, m = 0) => { const d = new Date(); d.setDate(d.getDate() + days); d.setHours(h, m, 0, 0); return d; };
  const soon = () => { const d = new Date(Date.now() + 8 * 60e3); d.setSeconds(0, 0); return d; };
  const OFFLINE_DEMO = {
    classes: [
      { id: "demo-live", teacherName: "王老師", subject: "社會", title: "地理課後閱讀：GPS 與水資源", start: soon(), minutes: 60, mode: "online" },
      { id: "demo-t02", teacherName: "陳老師", subject: "數學", title: "二元一次方程式 代入消去法", start: at(4, 20), minutes: 90, mode: "online" },
    ],
    perf: { subjects: ["社會"], history: [
      { date: at(-18, 20), subject: "社會", unit: "臺灣的位置", score: 58, wrong: ["經緯度判讀"] },
      { date: at(-10, 20), subject: "社會", unit: "臺灣的地形", score: 65, wrong: ["等高線判讀"] },
      { date: at(-3, 20), subject: "社會", unit: "臺灣的氣候", score: 60, wrong: ["氣候圖判讀", "季風"] }] },
    teachers: [{ teacherName: "王老師", subjects: ["社會"] }, { teacherName: "陳老師", subjects: ["數學"] }],
  };

  const K_USER = "star_user", K_NOTIFIED = "star_notified";
  const REMIND_BEFORE_MIN = 10;

  const store = {
    get(k, d) { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : d; } catch { return d; } },
    set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* 無痕模式 */ } },
    del(k) { try { localStorage.removeItem(k); } catch { /* 無痕模式 */ } },
  };
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const pad = (n) => String(n).padStart(2, "0");
  const hhmm = (d) => `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  const sameDay = (a, b) => a.toDateString() === b.toDateString();
  const endOf = (c) => new Date(c.start.getTime() + c.minutes * 60e3);
  // 已經下課：老師按了「下課」（endedAt），或課表上的下課時間過了
  const isOver = (c, now = new Date()) => !!c.endedAt || endOf(c) <= now;
  // 線上課當天就能先進教室等；開課前 1 小時內也可以（例如 00:00 的課，前一天 23:30 老師已經先開教室）；跨過半夜還在上的課也能進
  const EARLY_JOIN_MS = 60 * 60e3;
  const canJoin = (c, now = new Date()) => c.mode === "online" && !isOver(c, now) && (sameDay(c.start, now) || c.start - now <= EARLY_JOIN_MS);
  function fmtWhen(d) {
    const today = new Date(); today.setHours(0, 0, 0, 0);
    const diff = Math.round((new Date(d).setHours(0, 0, 0, 0) - today) / 86400e3);
    const day = diff === 0 ? "今天" : diff === 1 ? "明天" : diff === 2 ? "後天" : `${d.getMonth() + 1}/${d.getDate()}`;
    return `${day}（${"日一二三四五六"[d.getDay()]}）${hhmm(d)}`;
  }
  const greeting = () => { const h = new Date().getHours(); return h >= 5 && h < 11 ? "早安" : h >= 11 && h < 18 ? "午安" : "晚安"; };
  async function hash(text) {
    const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
    return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
  }

  // 【第 5 週 P8–P9】tools/call 的 JSON-RPC 請求；【第 5 週 P31】_meta 帶身分和登入憑證
  // ---- MCP client ----
  // 和老師端一樣用 JSON-RPC 2.0 呼叫 /api/mcp/<server>/mcp；_meta 帶「我是誰」
  const actorOf = (user) => ({ role: "student", id: user.account, account: user.account, email: user.email || "" });
  let rpcSeq = 0;
  async function mcp(user, server, tool, args = {}) {
    const res = await fetch(`/api/mcp/${server}/mcp`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: ++rpcSeq, method: "tools/call",
        // 用 Google 登入的學生另外帶後端簽名的登入憑證，server 以憑證裡的身分為準
        params: { name: tool, arguments: args, _meta: { "teatime/actor": actorOf(user), ...(user.session && { "teatime/session": user.session }) } } }),
    });
    const body = await res.json();
    if (body.error) throw new Error(body.error.message);
    const text = body.result.content?.[0]?.text || "";
    if (body.result.isError) {
      const err = (() => { try { return JSON.parse(text.slice(text.indexOf("{"))); } catch { return null; } })();
      throw new Error(err?.message || text);
    }
    return body.result.structuredContent || JSON.parse(text);
  }

  // 目前登入的學生的資料：課表、成效、邀請、老師。online = 有連到後端
  let data = { key: null, loading: false, online: false, classes: [], perf: null, invites: [], teachers: [] };
  const toClass = (c) => ({ id: c.id, subject: c.subject, title: c.title, mode: c.mode, teacherName: c.teacherName,
    location: c.location || "", isNew: !!c.isNew, start: new Date(c.start), minutes: Math.round((new Date(c.end) - new Date(c.start)) / 60e3),
    endedAt: c.endedAt ? new Date(c.endedAt) : null });
  const toPerf = (p) => ({ subjects: p.subjects || [],
    history: p.history.map((h) => ({ date: new Date(h.date), subject: h.subject, unit: h.unit, score: h.score, wrong: h.wrongTopics || [] })) });

  // 國英數社自：歷史／地理／公民算社會，理化／生物算自然
  const CORE = ["國文", "英文", "數學", "社會", "自然"];
  const ALIAS = { 國語: "國文", 英語: "英文", 歷史: "社會", 地理: "社會", 公民: "社會", 理化: "自然", 生物: "自然", 物理: "自然", 化學: "自然", 地科: "自然", 地球科學: "自然" };
  const core = (sub) => { const t = String(sub || "").trim(); return ALIAS[t] || CORE.find((c) => t.includes(c)) || (/english/i.test(t) ? "英文" : t); };

  /** 某一科（或全部）的成績摘要：平均、趨勢、最常錯的觀念 */
  function perfOf(subject) {
    const hist = (data.perf?.history || []).filter((h) => subject === "全部" || core(h.subject) === subject).sort((a, b) => a.date - b.date);
    if (!hist.length) return { hist, average: null, trend: "", weak: [] };
    const scores = hist.map((h) => h.score), first = scores[0], last = scores[scores.length - 1];
    const counts = {};
    hist.forEach((h) => h.wrong.forEach((t) => { counts[t] = (counts[t] || 0) + 1; }));
    return { hist, average: Math.round(scores.reduce((a, b) => a + b, 0) / scores.length),
      trend: hist.length < 2 ? "" : last - first >= 5 ? "up" : first - last >= 5 ? "down" : "flat",
      weak: Object.entries(counts).sort((a, b) => b[1] - a[1]).map(([t]) => t) };
  }

  // 【第 10 週 P59 平行】4 個工具一起呼叫；【第 12 週 P32 優雅降級】有的失敗也不影響其他的
  let lastSig = "";
  async function loadData(user, quiet = false) {
    const key = user.account;
    data = { ...data, key, loading: true };
    window.starStudentId = null; // 換帳號時先清掉，讀到成效後再設定（作業只顯示發給自己的）
    const [cal, perf, inv, tea, hw, exam] = await Promise.allSettled([
      mcp(user, "calendar", "list_classes", {
        date_from: new Date(Date.now() - 31 * 86400e3).toISOString(), date_to: new Date(Date.now() + 62 * 86400e3).toISOString() }),
      mcp(user, "records", "get_student_performance"),
      mcp(user, "records", "list_my_invites"),
      mcp(user, "records", "list_my_teachers"),
      mcp(user, "records", "list_assignments"),
      mcp(user, "records", "get_exam_progress"),
    ]);
    if (data.key !== key) return; // 等待中換了帳號
    // 老師發布作業時會記學生 ID；index.html 的作業畫面也用這個篩選
    window.starStudentId = perf.status === "fulfilled" ? perf.value.student_id || null : null;
    const online = inv.status === "fulfilled";
    const demo = !online && user.guest ? OFFLINE_DEMO : null;
    data = {
      key, loading: false, online, loadedAt: Date.now(),
      classes: cal.status === "fulfilled" ? cal.value.classes.map(toClass) : demo?.classes || [],
      perf: perf.status === "fulfilled" ? toPerf(perf.value) : demo?.perf || null,
      invites: online ? inv.value.invites : [],
      teachers: tea.status === "fulfilled" ? tea.value.teachers : demo?.teachers || [],
      exams: exam.status === "fulfilled" ? exam.value : null, // 學校段考、模考（老師登記的）
    };
    if (hw.status === "fulfilled") syncHomework(user, hw.value);
    // 背景重新讀（切回視窗、每分鐘）時，內容沒變就不重畫：重畫會把正要按的按鈕換掉，按了沒反應、畫面也會閃
    const sig = JSON.stringify([data.classes, data.perf, data.invites, data.teachers, data.exams]);
    const same = quiet && sig === lastSig;
    lastSig = sig;
    if (!same) render();
    notifyNewClasses();
  }

  // 作業存在後端（老師在自己的電腦發布，學生在手機也收得到）。這裡把讀到的放進這台手機，index.html 的作業畫面直接讀；
  // 交卷紀錄：這台手機上比較新的（例如剛剛沒網路、還沒存上去）留著並補存到後端
  function syncHomework(user, { assignments, submissions }) {
    const local = store.get("tutor2.submissions", []);
    const ids = new Set(assignments.map((a) => a.id));
    const merged = submissions.map((srv) => {
      const mine = local.find((s) => s.assignmentId === srv.assignmentId);
      return mine && (mine.savedAt || 0) > (srv.savedAt || 0) ? mine : srv;
    });
    local.filter((s) => ids.has(s.assignmentId) && !merged.some((m) => m.assignmentId === s.assignmentId)).forEach((s) => merged.push(s));
    store.set("tutor2.assignments", assignments);
    store.set("tutor2.submissions", merged);
    merged.filter((m) => !submissions.some((srv) => srv.assignmentId === m.assignmentId && (srv.savedAt || 0) >= (m.savedAt || 0)))
      .forEach((m) => pushSubmission(user, m));
  }
  async function pushSubmission(user, sub) {
    try { await mcp(user, "records", "save_submission", { assignment_id: sub.assignmentId, submission: sub }); }
    catch (err) { console.warn("[星星助教] 作業紀錄還沒存到後端，下次打開會再試：", err.message); }
  }
  // index.html 存交卷、錯題對話、完成時會發這個事件
  window.addEventListener("star:subsaved", (e) => {
    const user = store.get(K_USER, null);
    if (user && data.online) pushSubmission(user, e.detail);
  });

  // ---- 老師排了新的課：首頁出現通知卡片；有開通知權限的話也跳系統通知（每堂課只跳一次）----
  const newClasses = () => myClasses().filter((c) => c.isNew && !isOver(c));
  async function notifyNewClasses() {
    if (!("Notification" in window) || Notification.permission !== "granted") return;
    const sent = store.get(K_NOTIFIED, []);
    const fresh = newClasses().filter((c) => !sent.includes(`new-${c.id}`));
    if (!fresh.length) return;
    const c = fresh[0];
    const title = `${c.teacherName || "老師"}幫你排了新的課`;
    const body = `${c.subject}・${c.title}（${fmtWhen(c.start)}）${fresh.length > 1 ? `，還有 ${fresh.length - 1} 堂` : ""}`;
    try {
      const reg = await navigator.serviceWorker?.ready;
      if (reg) reg.showNotification(title, { body, icon: "icon-192.png", tag: `new-${c.id}` });
      else new Notification(title, { body, icon: "icon-192.png" });
    } catch { /* 不支援就略過 */ }
    store.set(K_NOTIFIED, [...sent, ...fresh.map((x) => `new-${x.id}`)].slice(-80));
  }
  async function markSeen(user, ids) {
    data.classes = data.classes.map((c) => (ids.includes(c.id) ? { ...c, isNew: false } : c));
    render();
    try { await mcp(user, "calendar", "mark_classes_seen", { class_ids: ids }); } catch { /* 下次打開還會再出現，不影響使用 */ }
  }
  const reload = () => { data.key = null; render(); };
  // 在背景重新讀課表（不先清空畫面）：上課中、剛讀過（15 秒內）、正在讀就不讀
  function softReload() {
    const u = store.get(K_USER, null);
    if (!u || !(u.guest || u.profileOk) || data.loading || data.key !== u.account) return;
    if (document.querySelector(".st-room") || Date.now() - (data.loadedAt || 0) < 15e3) return;
    loadData(u, true);
  }
  const myClasses = () => [...data.classes].sort((a, b) => a.start - b.start);

  // 老師新增、取消、改了課：每 15 秒只問一次課表（很輕），課表有變才整個重讀，學生不用重新整理就會看到
  let classSig = "";
  async function checkClasses() {
    const u = store.get(K_USER, null);
    if (!u || !(u.guest || u.profileOk) || data.loading || data.key !== u.account || !data.online) return;
    if (document.querySelector(".st-room")) return; // 上課中不打擾
    try {
      const r = await mcp(u, "calendar", "list_classes", {
        date_from: new Date(Date.now() - 31 * 86400e3).toISOString(), date_to: new Date(Date.now() + 62 * 86400e3).toISOString() });
      const sig = JSON.stringify((r.classes || []).map((c) => [c.id, c.start, c.end, c.title, c.mode, c.materialId, c.endedAt]));
      if (classSig && sig !== classSig) loadData(u, true);
      classSig = sig;
    } catch { /* 網路斷一下：下次再看 */ }
  }

  // 作業交卷時（index.html 的 submitHomework 會發這個事件），把分數和錯的觀念寫回 records server
  // 【第 11 週 P35 共享資源層】學生交卷 → records/record_attempt 寫回 → 老師端馬上看得到成績
  window.addEventListener("star:submitted", async (e) => {
    const user = store.get(K_USER, null);
    if (!user || !data.online) return;
    try { await mcp(user, "records", "record_attempt", e.detail); reload(); }
    catch (err) { console.warn("[星星助教] 成績沒有寫回老師端：", err.message); }
  });
  function homework() {
    // 只看發給自己的作業（舊的作業沒有記學生，所有人都看得到）
    const assigns = store.get("tutor2.assignments", []).filter((a) => !a.studentId || a.studentId === window.starStudentId);
    const subs = store.get("tutor2.submissions", []);
    const now = Date.now();
    return assigns.map((a) => {
      const sub = subs.find((s) => s.assignmentId === a.id);
      const state = sub?.done ? "done" : sub ? "review" : now < a.start ? "upcoming" : now <= a.end ? "todo" : "missed";
      return { a, sub, state };
    }).sort((x, y) => y.a.start - x.a.start);
  }
  const STATE_LABEL = { done: ["已完成", "good"], review: ["複習錯題中", "mid"], todo: ["待完成", "low"], upcoming: ["還沒開始", "info"], missed: ["已截止", ""] };

  /* ======================= styles ======================= */
  const css = `
  /* 外框滿版（導覽列佈滿整個寬度），裡面的內容置中 */
  #starApp{width:100%}
  #starApp>:not(.st-nav){max-width:920px;margin-left:auto;margin-right:auto}
  body.st-in .page#v-home{padding-top:0}
  .st-auth{width:min(420px,100%);margin:0 auto;padding-top:5vh;display:grid;gap:18px}
  .st-brand{text-align:center;display:grid;justify-items:center;gap:6px}
  .st-logo{width:64px;height:64px;border-radius:20px;background:var(--accent);display:grid;place-items:center;box-shadow:0 8px 20px rgba(229,72,77,.3)}
  .st-logo svg{width:38px;height:38px;color:#fff}
  .st-brand h1{font-size:30px;font-weight:900}
  .st-brand p{color:var(--muted);font-size:14px}
  .st-google{display:grid;gap:10px;justify-items:center;text-align:center}
  .st-google small{color:var(--muted);font-size:13px}
  .st-google #stGoogleBtn{width:100%;display:flex;justify-content:center;min-height:44px}
  .st-onb{display:grid;gap:14px}
  .st-onb fieldset{border:0;padding:0;margin:0;display:grid;gap:8px} .st-onb legend{font-weight:800;margin-bottom:8px}
  .st-onb label{display:grid;gap:8px;font-weight:800}
  .st-onb-grades{display:grid;grid-template-columns:repeat(3,1fr);gap:8px}
  .st-onb-grades button{padding:10px 0;font-weight:800;font-size:16px}
  .st-onb-grades button[aria-pressed="true"]{background:var(--ink);border-color:var(--ink);color:#fff}
  .st-onb #onbGo{padding:12px;font-size:16px}
  .st-onb .st-linkbtn{justify-self:center}
  .st-guest{border-top:1px solid var(--line);padding-top:14px;display:grid;gap:8px;text-align:center}
  .st-guest small{color:var(--muted);font-size:13px;text-align:center}
  .st-nav{position:sticky;top:0;z-index:15;display:flex;align-items:center;gap:8px;margin:0 calc(-1 * max(16px,env(safe-area-inset-right,0px))) 18px calc(-1 * max(16px,env(safe-area-inset-left,0px)));padding:10px max(16px,env(safe-area-inset-right,0px)) 10px max(16px,env(safe-area-inset-left,0px));background:rgba(233,230,220,.92);backdrop-filter:blur(8px);border-bottom:1px solid var(--line)}
  .st-navbrand{display:flex;align-items:center;gap:6px;font-weight:900;font-size:17px;white-space:nowrap;margin-right:12px;flex:none}
  .st-navbrand img{width:30px;height:30px;object-fit:contain}
  .st-tabs{display:flex;gap:4px;overflow-x:auto;flex:1;min-width:0}
  .st-tabs button{border:0;background:none;padding:8px 14px;border-radius:999px;font-weight:700;white-space:nowrap;color:var(--muted)}
  .st-tabs button[aria-current="page"]{background:var(--ink);color:#fff}
  .st-right{display:flex;align-items:center;gap:8px;flex:none}
  .st-mail{position:relative;width:40px;height:40px;padding:0;border-radius:50%;display:grid;place-items:center;background:var(--panel)}
  .st-mail svg{width:20px;height:20px}
  .st-mail[aria-current="page"]{background:var(--ink);color:#fff;border-color:var(--ink)}
  .st-mail .badge{position:absolute;top:-4px;right:-4px;min-width:18px;height:18px;border-radius:999px;background:var(--accent);color:#fff;font:800 11px/18px var(--font-round);padding:0 5px}
  .st-invite-note{display:flex;align-items:center;gap:12px;text-align:left;border-radius:18px;padding:14px 16px;background:#e5ebff;border-color:#b5c3f5;color:#2f46a8}
  .st-newcls{background:#fff7e0;border-color:#f0d58a}
  .st-invite-note svg{width:26px;height:26px;flex:none}
  .st-invite-note b{display:block} .st-invite-note small{font-size:13px;opacity:.85}
  .st-letter .from{display:flex;align-items:center;gap:8px;color:var(--muted);font-size:13px}
  .st-letter .from svg{width:18px;height:18px}
  .st-letter .when{margin-left:auto}
  .st-letter.new{border-color:var(--blue)}
  .st-letter p{color:var(--muted)}
  .st-me{position:relative;flex:none}
  .st-avatar{width:40px;height:40px;padding:0;border-radius:50%;background:var(--blue);border-color:var(--blue);color:#fff;font-weight:900;font-size:16px}
  .st-menu{position:absolute;right:0;top:48px;z-index:20;width:250px;background:var(--panel);border:1.5px solid var(--line);border-radius:16px;padding:16px;display:grid;gap:10px;box-shadow:0 12px 30px rgba(38,38,31,.15)}
  .st-menu .who{font-weight:900;font-size:17px}
  .st-menu dl{margin:0;display:grid;grid-template-columns:auto 1fr;gap:4px 10px;font-size:13px}
  .st-menu dt{color:var(--muted)} .st-menu dd{margin:0}
  .st-grid{display:grid;gap:16px;grid-template-columns:repeat(auto-fit,minmax(260px,1fr))}
  .st-grid>.card{align-content:start}
  .st-hello h2{font-size:28px;font-weight:900}
  .st-next{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:12px}
  .st-next .when{font:900 22px var(--font-round)}
  .st-next .sub{color:var(--muted);font-size:14px}
  .st-next .primary{padding:10px 18px}
  .st-ask{display:flex;align-items:center;gap:14px}
  .st-ask img{width:72px;height:72px;object-fit:contain;flex:none}
  .st-ask p{color:var(--muted);font-size:14px}
  .st-list{margin:0;padding:0;display:grid;gap:8px}
  .st-list li{list-style:none;display:flex;align-items:center;justify-content:space-between;gap:10px;padding:10px 12px;border:1.5px solid var(--line);border-radius:14px;background:#fff}
  .st-list .t{font-weight:700} .st-list .m{display:block;color:var(--muted);font-size:12px}
  .st-list button{font-size:13px;padding:6px 12px;flex:none}
  .st-filter{display:flex;flex-wrap:wrap;gap:8px}
  .st-filter button{padding:6px 16px;border-radius:999px;font-weight:800;font-size:14px;background:var(--panel)}
  .st-filter button[aria-pressed="true"]{background:var(--ink);border-color:var(--ink);color:#fff}
  .st-filter button:disabled{opacity:.35;cursor:not-allowed}
  .st-two{display:grid;gap:16px;grid-template-columns:minmax(220px,1fr) 2fr;align-items:stretch}
  .st-two>.card{align-content:start}
  @media (max-width:720px){.st-two{grid-template-columns:1fr}}
  .st-ai{background:linear-gradient(135deg,#fffaf0,#f3f6ff)}
  .st-ai-head{display:flex;align-items:center;justify-content:space-between;gap:8px}
  .st-ai-text{font-size:15px;line-height:1.75;white-space:pre-line;height:7em}
  /* 框框大小固定，內容多就在框框裡上下捲 */
  .st-scroll{overflow-y:auto;overscroll-behavior:contain;padding-right:4px;scrollbar-width:thin}
  .st-box-head{display:flex;align-items:center;justify-content:space-between;gap:8px}
  .st-h-scores{height:160px}                 /* 5 筆成績 */
  .st-chart .r{height:24px}
  .st-h-hw{height:136px}                     /* 2 份作業 */
  .st-h-hw .st-list li{min-height:64px}
  .st-h-reports{height:196px}                /* 3 份報告 */
  .st-weak{display:flex;flex-wrap:wrap;align-items:center;gap:6px;min-height:26px}
  .st-avg{font:900 64px/1.05 var(--font-round);display:flex;align-items:baseline;gap:8px}
  .st-avg .sub{font:700 15px var(--font-body)}
  .st-dialog-wide{width:min(720px,100%)}
  .st-mini{font-size:12px;padding:4px 10px}
  .st-reports{display:grid;gap:8px}
  .st-report{border:1.5px solid var(--line);border-radius:14px;background:#fff;padding:10px 12px}
  .st-report summary{cursor:pointer;list-style:none;display:flex;justify-content:space-between;gap:8px}
  .st-report summary::after{content:"▾";color:var(--muted)}
  .st-report[open] summary::after{content:"▴"}
  .st-report .t{font-weight:700} .st-report .m{display:block;color:var(--muted);font-size:12px}
  .st-report[open]{display:grid;gap:8px}
  .st-report p{font-size:14px} .st-report ul{margin:0;padding-left:1.2em;font-size:14px}
  .st-report .st-mini{justify-self:start}
  .st-stat .big-num{font:900 32px var(--font-round);line-height:1.1}
  .st-stat .sub{color:var(--muted);font-size:13px}
  .st-bar{height:10px;border-radius:999px;background:var(--soft);border:1px solid var(--line);overflow:hidden}
  .st-bar span{display:block;height:100%;background:var(--green);border-radius:999px}
  .st-tags{display:flex;flex-wrap:wrap;gap:6px}
  .st-chart{display:grid;gap:8px}
  .st-chart .r{display:grid;grid-template-columns:3em minmax(0,1fr) minmax(0,1fr) 2.5em;gap:10px;align-items:center;font-size:13px}
  .st-chart .r .d{color:var(--muted);font-variant-numeric:tabular-nums}
  .st-chart .r .n{color:var(--muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
  .st-chart .r .v{text-align:right;font-weight:800;font-variant-numeric:tabular-nums}
  .st-cal-head{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap}
  .st-cal-head .nav{display:flex;align-items:center;gap:6px}
  .st-cal-head .nav button{padding:4px 10px}
  .st-linkbtn{border:0;background:none;padding:2px 6px;font-size:13px;color:var(--blue)}
  .st-legend{display:flex;gap:12px;font-size:13px}
  .st-legend span{display:flex;align-items:center;gap:4px} .st-legend i{width:10px;height:10px;border-radius:3px}
  .st-month{display:grid;grid-template-columns:repeat(7,minmax(0,1fr));border-top:1px solid #e8e6e1;border-left:1px solid #e8e6e1;border-radius:10px;overflow:hidden}
  .st-month .wd{text-align:center;font:700 12px var(--font-body);color:#8299a8;padding:6px 0;border-right:1px solid #e8e6e1;border-bottom:1px solid #e8e6e1;background:#f4f4f1}
  .st-month button{position:relative;text-align:left;min-height:96px;padding:5px;border:0;border-radius:0;border-right:1px solid #e8e6e1;border-bottom:1px solid #e8e6e1;background:#fff;display:flex;flex-direction:column;gap:3px;align-items:stretch;font-weight:400}
  .st-month button:hover{background:#f7f6f2}
  .st-month button.out{background:#fafaf8} .st-month button.out .n{color:#c9c6be}
  .st-month button.today::after{content:"";position:absolute;inset:2px;border:2px solid #8299a8;border-radius:7px;pointer-events:none}
  .st-month .n{font-size:12px;color:#5d5963}
  .st-month .ev{display:block;border-radius:4px;padding:1px 5px;font-size:11px;color:#fff;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
  .st-month .evs{display:grid;gap:3px} .st-month .more{font-size:11px;color:#8299a8}
  .st-month .dots{display:none;gap:3px;flex-wrap:wrap} .st-month .dots i{width:6px;height:6px;border-radius:50%}
  @media (max-width:640px){.st-month button{min-height:56px}.st-month .evs{display:none}.st-month .dots{display:flex}}
  .st-dialog-back{position:fixed;inset:0;z-index:40;background:rgba(0,0,0,.3);display:grid;place-items:center;padding:16px}
  .st-dialog{width:min(440px,100%);max-height:85vh;overflow:auto;background:var(--panel);border-radius:18px;padding:18px;display:grid;gap:12px;box-shadow:0 16px 40px rgba(38,38,31,.2)}
  .st-dialog-head{display:flex;justify-content:space-between;align-items:center}
  .st-x{border:0;background:none;padding:4px 8px;color:var(--muted)}
  .st-dcls{border:1px solid #e8e6e1;border-radius:12px;overflow:hidden;background:#fff}
  .st-dcls .strip{height:6px} .st-dcls .in{padding:10px 12px;display:grid;gap:5px;font-size:14px}
  .st-dcls .top{display:flex;justify-content:space-between;align-items:center}
  .st-dcls .tag{color:#fff;border-radius:999px;padding:1px 9px;font-size:12px}
  .st-dcls .m{color:#8299a8;font-size:12px}
  .st-dcls .primary{font-size:13px;padding:6px 14px}
  .st-cal{display:grid;grid-template-columns:repeat(7,1fr);gap:4px;text-align:center}
  .st-cal .wd{font:800 12px var(--font-round);color:var(--muted);padding:4px 0}
  .st-cal button{padding:6px 0 12px;border-radius:12px;border:1.5px solid transparent;background:none;position:relative;font-variant-numeric:tabular-nums}
  .st-cal button.out{color:#b9b6ab}
  .st-cal button.today{border-color:var(--accent)}
  .st-cal button.sel{background:var(--soft)}
  .st-cal .dots{position:absolute;left:0;right:0;bottom:3px;display:flex;justify-content:center;gap:2px}
  .st-cal .dots i{width:5px;height:5px;border-radius:50%}
  .st-class{display:flex;gap:10px;align-items:center;padding:10px 12px;border-radius:14px;background:#fff;border:1.5px solid var(--line)}
  .st-class .bar{width:5px;align-self:stretch;border-radius:4px}
  .st-class .t{font-weight:700} .st-class .m{display:block;color:var(--muted);font-size:12px}
  .st-note{font-size:13px;color:#2f46a8;background:#e5ebff;border-radius:10px;padding:8px 12px}
  .st-actions{display:flex;flex-wrap:wrap;gap:8px}
  .st-actions button{font-size:13px;padding:6px 12px}
  .st-list li button[data-qt]{font-size:13px;padding:6px 12px;flex:none}
  .st-qroom{position:fixed;inset:0;z-index:45;background:var(--bg);display:flex;flex-direction:column;gap:10px;padding:12px max(16px,env(safe-area-inset-right,0px)) 16px max(16px,env(safe-area-inset-left,0px))}
  .st-qtop{display:flex;align-items:center;gap:12px;flex:none} .st-qtop b{font-size:18px}
  .st-qbox{flex:1;min-height:0;width:100%;max-width:980px;margin:0 auto;background:var(--panel);border:1.5px solid var(--line);border-radius:18px;display:grid;grid-template-rows:auto 1fr auto;overflow:hidden}
  .st-qinfo{padding:12px 16px;border-bottom:1px solid var(--line);font-size:13px;color:#2f46a8;background:#eef2ff}
  .st-qmsgs{overflow-y:auto;padding:14px 16px;display:grid;gap:10px;align-content:start;min-height:0}
  .st-qday{justify-self:center;font-size:12px;color:var(--muted);background:var(--soft);border-radius:999px;padding:2px 10px}
  .st-qmsg{justify-self:end;max-width:80%;display:grid;gap:3px;justify-items:end}
  .st-qmsg .b{background:#c9e8b8;border-radius:18px;border-top-right-radius:4px;padding:8px 13px;font-size:15px;line-height:1.55;white-space:pre-wrap;overflow-wrap:anywhere}
  .st-qmsg .s{font-size:11px;color:var(--muted)}
  .st-qsent{color:var(--green);font-weight:700} .st-qwait{color:var(--amber)}
  .st-qempty{text-align:center;color:var(--muted);padding:32px 12px;font-size:14px}
  .st-qfoot{display:grid;grid-template-columns:1fr auto;gap:8px;align-items:end;padding:12px 16px;border-top:1px solid var(--line)}
  .st-qfoot textarea{min-height:42px;max-height:140px;resize:none}
  .st-room{position:fixed;inset:0;z-index:50;background:#26252b;color:#fff;display:flex;flex-direction:column}
  .st-room header{display:flex;align-items:center;gap:10px;padding:10px 16px;border-bottom:1px solid rgba(255,255,255,.12);font-size:14px}
  .st-room header .live{font:800 12px var(--font-round);background:var(--accent);border-radius:6px;padding:2px 8px}
  .st-room .stage{flex:1;min-height:0;position:relative;display:grid;place-items:center;padding:12px}
  .st-room .stage video.remote{width:100%;height:100%;object-fit:contain;border-radius:14px;background:#000}
  .st-room .wait{color:rgba(255,255,255,.6);text-align:center;font-size:14px;display:grid;gap:8px;justify-items:center}
  .st-room .board{position:absolute;inset:12px;overflow:auto;background:#FDFCF8;border-radius:14px}
  .st-room .page{position:relative;width:720px;padding:40px;box-sizing:border-box;color:#5D5963;font-family:"Microsoft JhengHei","PingFang TC","Noto Sans TC",sans-serif}
  .st-room .page h3{font-size:26px;font-weight:700;line-height:1.4;margin:0 0 16px}
  .st-room .page pre{white-space:pre-wrap;word-break:break-word;font-family:inherit;font-size:18px;line-height:1.75;margin:0}
  .st-room .ink{position:absolute;inset:12px;width:calc(100% - 24px);height:calc(100% - 24px);pointer-events:none;z-index:1}
  .st-room .doccv{position:absolute;inset:12px;width:calc(100% - 24px);height:calc(100% - 24px);border-radius:14px;background:#45424A}
  .st-room .docnote{position:absolute;top:22px;left:50%;transform:translateX(-50%);z-index:2;font-size:12px;background:rgba(0,0,0,.5);border-radius:999px;padding:4px 12px}
  .st-room .vid{position:relative;width:100%;height:100%}
  .st-room .vid canvas{position:absolute;inset:0;width:100%;height:100%;pointer-events:none}
  .st-room .vid.tile{position:absolute;left:22px;bottom:22px;width:min(32vw,200px);height:auto;aspect-ratio:4/3;z-index:2}
  .st-room .vid.tile video.remote{object-fit:cover;border:2px solid rgba(255,255,255,.3);border-radius:12px}
  .st-room .vid.tile canvas{display:none}
  /* 老師關了鏡頭：不要停在關掉前的最後一個畫面 */
  .st-room .vid.camoff video.remote{visibility:hidden}
  .st-room .vid .tmic{position:absolute;right:8px;top:8px;z-index:3;background:rgba(0,0,0,.55);color:#fff;font-size:12px;padding:2px 8px;border-radius:999px}
  .st-room .vid.tile .tmic{font-size:10px;right:4px;top:4px}
  .st-room .vid.camoff::after{content:"老師沒有開鏡頭";position:absolute;inset:0;display:flex;align-items:center;justify-content:center;background:#2b2a30;color:rgba(255,255,255,.75);font-size:14px;border-radius:12px}
  .st-room .self{position:absolute;right:22px;bottom:22px;width:min(32vw,200px);aspect-ratio:4/3;border-radius:12px;background:#000;object-fit:cover;border:2px solid rgba(255,255,255,.3)}
  /* 拿不到鏡頭時，在自己畫面的位置說明原因（以前是整個藏起來，學生不知道為什麼沒有自己的畫面） */
  .st-room .selfmsg{position:absolute;right:22px;bottom:22px;width:min(32vw,220px);box-sizing:border-box;border-radius:12px;background:#2b2a30;border:2px solid rgba(255,255,255,.3);color:rgba(255,255,255,.85);font-size:12px;line-height:1.5;padding:10px 12px;z-index:5}
  .st-room .selfmsg b{display:block;font-size:13px;margin-bottom:2px}
  .st-room .rmbody{flex:1;min-height:0;display:flex}
  .st-room .rmbody .stage{min-width:0}
  .st-room .qcard{width:min(360px,42vw);flex:none;margin:12px 12px 12px 0;background:#FDFCF8;color:#3a3740;border-radius:14px;display:flex;flex-direction:column;overflow:hidden}
  .st-room .qcard.min .qbody,.st-room .qcard.min .qfoot{display:none}
  .st-room .qcard.min{flex:none;height:auto;align-self:flex-start}
  .st-room .qhead{display:flex;align-items:center;gap:8px;padding:10px 12px;background:#eef2ff;color:#2f46a8;font-size:14px}
  .st-room .qhead b{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
  .st-room .qhead button{background:transparent;border:0;color:#2f46a8;font-size:12px;padding:2px 6px;min-width:0}
  .st-room .qstar{display:flex;align-items:flex-end;gap:8px;padding:8px 12px 0}
  .st-room .qstar img{width:52px;height:52px;flex:none;transition:transform .25s}
  .st-room .qstar img.hop{transform:translateY(-6px) scale(1.06)}
  .st-room .qstar .bub{background:#fff7dd;border:1.5px solid #f0d58a;border-radius:14px;border-bottom-left-radius:4px;padding:6px 10px;font-size:13px;line-height:1.5}
  .st-room .qbody{flex:1;min-height:0;overflow-y:auto;padding:8px 12px 12px}
  .st-room .qsec{font-weight:800;font-size:13px;color:#5D5963;margin:10px 0 6px}
  .st-room .qitem{display:flex;align-items:center;gap:6px;padding:4px 0;border-bottom:1px dashed #ece9e2}
  .st-room .qitem .n{width:28px;flex:none;text-align:right;font-size:13px;color:#8299A8;font-variant-numeric:tabular-nums}
  .st-room .qitem .opts{display:flex;gap:4px;flex-wrap:wrap}
  .st-room .qitem .opts button{width:38px;min-width:0;height:34px;padding:0;border-radius:9px;background:#fff;border:1.5px solid #d9d5cc;color:#3a3740;font-weight:700}
  .st-room .qitem .opts button[aria-pressed="true"]{background:var(--blue);border-color:var(--blue);color:#fff}
  .st-room .qitem input{flex:1;min-width:0;height:34px;font-size:15px;padding:4px 8px}
  .st-room .qitem .mk{width:24px;flex:none;text-align:center;font-weight:800}
  .st-room .qitem.ok .mk{color:var(--green)} .st-room .qitem.no .mk{color:#d4574e}
  .st-room .qitem .key{font-size:12px;color:#d4574e;flex:none}
  .st-room .qitem .tip{font-size:11px;color:var(--muted);flex:none}
  /* 隨堂練習的題目：學生自己翻考卷（老師那邊傳來的考卷頁面），點答案卡的題號跳到那一題 */
  .st-room .qview{position:absolute;inset:12px;z-index:4;background:#45424A;border-radius:14px;display:flex;flex-direction:column;overflow:hidden}
  .st-room .qview .qvbar{display:flex;align-items:center;gap:6px;padding:8px 10px;background:rgba(0,0,0,.35);font-size:13px;flex-wrap:wrap}
  .st-room .qview .qvbar b{flex:1;min-width:120px}
  .st-room .qview .qvbar button{min-width:0;padding:5px 10px;font-size:13px;background:rgba(255,255,255,.14);border-color:transparent;color:#fff}
  .st-room .qview .qvbar button:disabled{opacity:.4}
  .st-room .qview .qvscroll{flex:1;min-height:0;overflow:auto;position:relative;-webkit-overflow-scrolling:touch}
  .st-room .qview .qvpage{position:relative;margin:0 auto;background:#fff}
  .st-room .qview .qvpage img{display:block;width:100%;height:auto}
  .st-room .qview .qvmsg{color:rgba(255,255,255,.75);text-align:center;padding:40px 16px;font-size:14px}
  .st-room .qview .qmark{position:absolute;transform:translate(-110%,-15%);background:#E5574E;color:#fff;font-weight:800;font-size:13px;border-radius:999px;padding:2px 8px;box-shadow:0 0 0 4px rgba(229,87,78,.25);animation:qmark 1.2s ease-in-out 3;pointer-events:none;white-space:nowrap}
  @keyframes qmark{50%{box-shadow:0 0 0 10px rgba(229,87,78,.1)}}
  .st-room .qitem .n button{all:unset;cursor:pointer;color:var(--blue);text-decoration:underline dotted;text-underline-offset:3px}
  .st-room .qhint{font-size:12px;color:#8a8690;margin:6px 0 2px;display:flex;align-items:center;gap:6px;flex-wrap:wrap}
  .st-room .qhint button{all:unset;cursor:pointer;color:var(--blue);font-weight:700;text-decoration:underline;text-underline-offset:3px}
  .st-room .qitem[hidden],.st-room .qsec[hidden]{display:none}
  .st-room .self{z-index:5}
  .st-room .qfoot{display:flex;align-items:center;gap:8px;padding:10px 12px;border-top:1px solid #ece9e2;font-size:13px;color:#5D5963}
  .st-room .qfoot span{flex:1}
  .st-room .qfoot button{min-width:0;padding:8px 14px}
  @media (max-width:760px){.st-room .rmbody{flex-direction:column}.st-room .qcard{width:auto;height:50%;margin:0 12px 12px}.st-room .vid.tile{width:min(24vw,120px);left:16px;bottom:16px}}
  .st-room footer{display:flex;justify-content:center;gap:12px;padding:12px;border-top:1px solid rgba(255,255,255,.12)}
  .st-room footer button{background:rgba(255,255,255,.12);border-color:transparent;color:#fff;min-width:84px}
  .st-room footer button[aria-pressed="true"]{background:var(--blue)}
  .st-room footer .icon{width:52px;min-width:0;height:52px;padding:0;border-radius:50%;display:grid;place-items:center}
  .st-room footer .icon svg{width:22px;height:22px}
  .st-room footer .icon[aria-pressed="true"] .off,.st-room footer .icon[aria-pressed="false"] .on{display:none}
  .st-room footer .leave{background:var(--accent)}
  .st-room footer .hand{font-size:22px;line-height:1}
  .st-room footer .hand[aria-pressed="true"]{background:#E5D298;animation:stHand 1.2s ease-in-out infinite}
  .st-room footer button:disabled{opacity:.4}
  @keyframes stHand{50%{transform:translateY(-3px)}}
  .st-room .self{cursor:pointer;transition:width .2s}
  .st-room .self.mini{width:min(16vw,72px)}
  .st-room .self.off{opacity:.35}
  `;

  /* ======================= auth ======================= */
  const ICON = (paths) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths}</svg>`;
  const CAM_ON_SVG = ICON('<path d="m16 13 5.2 3.5a.5.5 0 0 0 .8-.4V7.9a.5.5 0 0 0-.8-.4L16 10.5"/><rect x="2" y="6" width="14" height="12" rx="2"/>');
  const CAM_OFF_SVG = ICON('<path d="M10.7 6H14a2 2 0 0 1 2 2v2.5l5.2-3.1a.5.5 0 0 1 .8.5v8.2"/><path d="M16 16a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h2"/><path d="m2 2 20 20"/>');
  const MIC_ON_SVG = ICON('<path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3Z"/><path d="M19 10v2a7 7 0 0 1-14 0v-2"/><path d="M12 19v3"/>');
  const MIC_OFF_SVG = ICON('<path d="m2 2 20 20"/><path d="M18.9 13.2A7 7 0 0 0 19 12v-2"/><path d="M5 10v2a7 7 0 0 0 12 5"/><path d="M15 9.3V5a3 3 0 0 0-5.7-1.3"/><path d="M9 9v3a3 3 0 0 0 5.1 2.1"/><path d="M12 19v3"/>');
  const STAR_SVG = '<svg viewBox="0 0 48 48" fill="currentColor" aria-hidden="true"><path d="M24 5l5.9 12 13.2 1.9-9.6 9.3 2.3 13.1L24 35.1l-11.8 6.2 2.3-13.1-9.6-9.3L18.1 17z"/></svg>';

  // 登入只用 Google：選好 Gmail 帳號就登入，第一次登入自動建帳號，不用另外註冊或設密碼
  // ---- 登入（只用 Google）----
  function renderAuth(root) {
    root.innerHTML = `
      <div class="st-auth">
        <div class="st-brand">
          <div class="st-logo">${STAR_SVG}</div>
          <h1>星星助教</h1>
          <p>TeaTime 學生 APP・課後複習的好夥伴</p>
        </div>
        <div class="card">
          <h3>登入</h3>
          <div class="st-google">
            <small>用 Google 帳號登入就好，第一次登入會自動建立帳號。老師用你的 Gmail 邀請你，登入後就會在信箱收到。</small>
            <div id="stGoogleBtn"></div>
            <div class="err-box" id="stGoogleErr" hidden></div>
          </div>
          <div class="st-guest">
            <small>或先用訪客身分體驗</small>
            <button type="button" id="stGuest">以訪客身分進入（王大同）</button>
          </div>
        </div>
      </div>`;

    mountGoogleButton(root.querySelector("#stGoogleBtn"), root.querySelector("#stGoogleErr"));
    root.querySelector("#stGuest").addEventListener("click", () => signIn(GUEST));
  }

  /* ---- 用 Google 登入：選好 Gmail 帳號，後端驗證後回傳學生資料和登入憑證 ---- */
  // 載入 Google 的登入元件（Google Identity Services）
  let gisPromise = null;
  function loadGis() {
    if (window.google?.accounts?.id) return Promise.resolve();
    if (!gisPromise) gisPromise = new Promise((resolve, reject) => {
      const s = document.createElement("script");
      s.src = "https://accounts.google.com/gsi/client";
      s.onload = resolve;
      s.onerror = () => { gisPromise = null; reject(new Error("載入 Google 登入元件失敗，請確認網路連線。")); };
      document.head.append(s);
    });
    return gisPromise;
  }
  async function googleLoginClientId() {
    const fromConfig = (window.TUTOR_CONFIG || {}).googleClientId;
    if (fromConfig) return fromConfig;
    // 後端卡住時請求會一直等不到回應，5 秒沒回就當作連不到，畫面才會顯示訊息並自動重試
    const res = await fetch("/api/auth/config", { signal: AbortSignal.timeout(5000) }).catch(() => null);
    if (!res?.ok) throw new Error("backend");
    return (await res.json()).googleClientId || "";
  }
  async function mountGoogleButton(box, errBox) {
    const showErr = (msg) => { errBox.textContent = msg; errBox.hidden = !msg; };
    try {
      let clientId;
      try { clientId = await googleLoginClientId(); }
      catch {
        // 後端還沒開或正在重開：3 秒後自動再試（登入頁還在畫面上才試）
        showErr("連不到 TeaTime 後端（後端沒開或卡住了），Google 登入按鈕暫時出不來。3 秒後自動重試…");
        return setTimeout(() => { if (box.isConnected) mountGoogleButton(box, errBox); }, 3000);
      }
      showErr("");
      if (!clientId) { box.innerHTML = '<button type="button" disabled style="width:100%">用 Google 登入</button>'; return showErr("Google 登入還沒設定：請在 backend-py/.env 填入 GOOGLE_CLIENT_ID"); }
      await loadGis();
      window.google.accounts.id.initialize({
        client_id: clientId, ux_mode: "popup", auto_select: false,
        callback: async ({ credential }) => {
          showErr("");
          try {
            const res = await fetch("/api/auth/google", { method: "POST", headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ credential, role: "student" }) }).catch(() => null);
            if (!res) throw new Error("連不到 TeaTime 後端，請稍後再試");
            const body = await res.json().catch(() => null);
            if (!res.ok) throw new Error(body?.detail || `Google 登入失敗（${res.status}）`);
            const u = body.user;
            signIn({ id: u.id, name: u.name, grade: "", school: "", account: u.email, email: u.email, picture: u.picture, session: body.session });
          } catch (e) { showErr(e.message); }
        },
      });
      window.google.accounts.id.renderButton(box, { type: "standard", theme: "outline", size: "large", shape: "pill",
        text: "continue_with", locale: "zh-TW", width: Math.min(box.clientWidth || 320, 400) });
    } catch (e) { showErr(e.message); }
  }

  /* ---- 第一次登入：問年級和學校（存在 records server，老師端看到的是同一份） ---- */
  // 第一次登入：填姓名、年級、學校（records/get_my_profile、update_my_profile）
  function renderOnboarding(root, user) {
    if (root.querySelector("#stOnb")) return; // 表單已經在畫面上，不要洗掉學生打到一半的字
    root.innerHTML = `<div class="st-auth" id="stOnb"><div class="card"><div class="hint" id="onbMsg">確認你的資料中…</div></div></div>`;
    const done = (p) => { const { editProfile, ...u } = user; store.set(K_USER, { ...u, name: p.name || u.name, grade: p.grade, school: p.school, profileOk: true }); data.key = null; render(); };
    mcp(user, "records", "get_my_profile").then(({ profile }) => {
      if (profile?.name && profile?.grade && profile?.school && !user.editProfile) return done(profile);
      showOnboardingForm(root, user, profile, done);
    }).catch((e) => {
      const box = root.querySelector("#stOnb .card");
      if (!box) return;
      box.innerHTML = `<div class="err-box">連不到 TeaTime 後端，沒辦法確認你的資料：${esc(e.message)}</div>
        <div class="st-actions"><button type="button" class="primary" id="onbRetry">再試一次</button><button type="button" id="onbOut">登出</button></div>`;
      box.querySelector("#onbRetry").addEventListener("click", () => { root.innerHTML = ""; render(); });
      box.querySelector("#onbOut").addEventListener("click", signOut);
    });
  }
  function showOnboardingForm(root, user, profile, done) {
    let grade = profile?.grade || "";
    // Gmail 上的名字不一定是本名：先帶入，讓學生自己改
    const nameGuess = (profile?.grade && profile?.name) || user.name || "";
    root.querySelector("#stOnb").innerHTML = `
      <div class="st-brand"><div class="st-logo">${STAR_SVG}</div><h1>${user.editProfile ? "修改個人資料" : "歡迎來到星星助教！"}</h1>
        <p>${user.editProfile ? "改好後按「儲存」" : "第一次使用，先告訴我們你的姓名、年級和學校"}</p></div>
      <form class="card st-onb" id="onbForm" novalidate>
        <label>姓名<input type="text" id="onbName" maxlength="50" autocomplete="name" placeholder="你的本名，例如：林小明" value="${esc(nameGuess)}"></label>
        <fieldset><legend>年級</legend>
          <div class="st-onb-grades">${["國一", "國二", "國三"].map((g) => `<button type="button" data-grade="${g}" aria-pressed="${g === grade}">${g}</button>`).join("")}</div>
        </fieldset>
        <label>學校<input type="text" id="onbSchool" maxlength="100" autocomplete="organization" placeholder="例如：輔大附中" value="${esc(profile?.school || "")}"></label>
        <div class="err-box" id="onbErr" hidden></div>
        <button type="submit" class="primary" id="onbGo">${user.editProfile ? "儲存" : "開始使用"}</button>
        ${user.editProfile && profile?.grade && profile?.school ? `<button type="button" id="onbCancel">取消</button>` : ""}
        <small class="hint">老師看到的就是這些資料，之後可以在右上角的頭像修改。</small>
        <button type="button" class="st-linkbtn" id="onbOut">不是 ${esc(user.email || user.account)}？登出</button>
      </form>`;
    const form = root.querySelector("#onbForm"), err = root.querySelector("#onbErr"), go = root.querySelector("#onbGo");
    form.querySelectorAll("[data-grade]").forEach((b) => b.addEventListener("click", () => {
      grade = b.dataset.grade;
      form.querySelectorAll("[data-grade]").forEach((x) => x.setAttribute("aria-pressed", String(x === b)));
    }));
    root.querySelector("#onbOut").addEventListener("click", signOut);
    root.querySelector("#onbCancel")?.addEventListener("click", () => done(profile));
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      const school = root.querySelector("#onbSchool").value.trim();
      const name = root.querySelector("#onbName").value.trim();
      const missing = [!name && "姓名", !grade && "年級", !school && "學校"].filter(Boolean);
      if (missing.length) { err.textContent = `請填寫${missing.join("、")}`; err.hidden = false; return; }
      err.hidden = true; go.disabled = true; go.textContent = "儲存中…";
      try { done((await mcp(user, "records", "update_my_profile", { name, grade, school })).profile); }
      catch (ex) { err.textContent = "沒有存成功：" + ex.message; err.hidden = false; go.disabled = false; go.textContent = user.editProfile ? "儲存" : "開始使用"; }
    });
    root.querySelector(nameGuess ? "#onbSchool" : "#onbName").focus();
  }

  function signIn(user) { store.set(K_USER, user); page = "home"; data.key = null; render(); }
  function signOut() { store.del(K_USER); data.key = null; render(); }

  /* ======================= shell: nav + profile ======================= */
  const PAGES = [["home", "首頁"], ["stats", "學習分析"], ["calendar", "行事曆"]];
  const MAIL_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2" y="4" width="20" height="16" rx="2"/><path d="m22 7-10 6L2 7"/></svg>';

  /* ---- 信箱：老師的課程邀請（records server） ---- */
  const invitesFor = () => data.invites;
  // 接受／拒絕老師的邀請（records/answer_invite）：學生同意後，老師才看得到學生資料
  async function answerInvite(user, id, accept) {
    try { await mcp(user, "records", "answer_invite", { invite_id: id, accept }); }
    catch (e) { note = "沒有送出：" + e.message; }
    reload();
  }
  let page = "home";
  let month = new Date(); month.setDate(1);
  let note = "";

  function renderShell(root, user) {
    const pendingCount = invitesFor().filter((i) => i.status === "pending").length;
    root.innerHTML = `
      <nav class="st-nav" aria-label="星星助教">
        <div class="st-navbrand"><img src="star-idle.png" alt="">星星助教</div>
        <div class="st-tabs">${PAGES.map(([id, label]) => `<button type="button" data-page="${id}"${id === page ? ' aria-current="page"' : ""}>${label}</button>`).join("")}</div>
        <div class="st-right">
        <button type="button" class="st-mail" id="stMail" aria-label="信箱${pendingCount ? `，${pendingCount} 封新邀請` : ""}"${page === "inbox" ? ' aria-current="page"' : ""}>${MAIL_SVG}${pendingCount ? `<span class="badge">${pendingCount}</span>` : ""}</button>
        <div class="st-me">
          <button type="button" class="st-avatar" id="stAvatar" aria-haspopup="true" aria-expanded="false" aria-label="個人檔案">${esc(user.name.slice(-1))}</button>
          <div class="st-menu" id="stMenu" hidden>
            <div class="who">${esc(user.name)}${user.guest ? "（訪客）" : ""}</div>
            <dl>
              <dt>年級</dt><dd>${esc(user.grade || "—")}</dd>
              <dt>學校</dt><dd>${esc(user.school || "—")}</dd>
              <dt>帳號</dt><dd>${esc(user.account || "訪客")}</dd>
            </dl>
            ${user.guest ? "" : `<button type="button" id="stEditProfile">修改個人資料</button>`}
            <button type="button" id="stLogout">登出</button>
          </div>
        </div>
        </div>
      </nav>
      <div class="wrap" id="stPage" style="width:100%"></div>`;

    root.querySelectorAll("[data-page]").forEach((b) => b.addEventListener("click", () => { page = b.dataset.page; render(); window.scrollTo(0, 0); }));
    const menu = root.querySelector("#stMenu"), avatar = root.querySelector("#stAvatar");
    avatar.addEventListener("click", (e) => { e.stopPropagation(); menu.hidden = !menu.hidden; avatar.setAttribute("aria-expanded", String(!menu.hidden)); });
    menu.addEventListener("click", (e) => e.stopPropagation());
    root.querySelector("#stLogout").addEventListener("click", signOut);
    root.querySelector("#stEditProfile")?.addEventListener("click", () => { store.set(K_USER, { ...user, profileOk: false, editProfile: true }); root.innerHTML = ""; render(); });
    root.querySelector("#stMail").addEventListener("click", () => { page = "inbox"; render(); window.scrollTo(0, 0); });

    const body = root.querySelector("#stPage");
    ({ home: renderHome, stats: renderStats, calendar: renderCalendar, inbox: renderInbox })[page](body, user);
  }

  /* ======================= page 1: home ======================= */
  // ---- 首頁 ----
  function renderHome(body, user) {
    const now = new Date();
    const upcoming = myClasses().filter((c) => !isOver(c, now));
    // 正在上的課可能不只一堂（排課時間重疊）：全部列出來，每堂都能加入；沒有在上的就顯示下一堂
    const onNow = upcoming.filter((c) => c.start <= now);
    const shown = onNow.length ? onNow : upcoming.slice(0, 1);
    const todo = homework().filter((h) => h.state === "todo" || h.state === "review");
    const first = user.name.length > 2 ? user.name.slice(-2) : user.name;
    const newInvites = invitesFor().filter((i) => i.status === "pending");
    const fresh = newClasses();

    body.innerHTML = `
      <div class="st-hello"><h2>${greeting()}，${esc(first)}！</h2></div>
      ${newInvites.length ? `
        <button type="button" class="st-invite-note" id="stOpenInbox">${MAIL_SVG}
          <span><b>${esc(newInvites[0].teacherName)}邀請你加入課程</b><small>${newInvites.length > 1 ? `還有 ${newInvites.length - 1} 封邀請・` : ""}打開信箱看看</small></span></button>` : ""}
      ${fresh.length ? `
        <section class="card st-newcls">
          <h3>📅 老師幫你排了新的課</h3>
          <ul class="st-list">${fresh.map((c) => `
            <li><span><span class="t">${esc(c.teacherName || "老師")}｜${esc(c.subject)}・${esc(c.title)}</span>
              <span class="m">${fmtWhen(c.start)}–${hhmm(endOf(c))}・${c.mode === "online" ? "線上" : `實體${c.location ? `（${esc(c.location)}）` : ""}`}</span></span></li>`).join("")}</ul>
          <div class="st-actions"><button type="button" class="primary" id="stSeenNew">知道了</button></div>
        </section>` : ""}

      <section class="card">
        <h3>${onNow.length ? "現在的課" : "下一堂課"}</h3>
        ${shown.length ? shown.map((c) => `
          <div class="st-next">
            <div>
              <div class="when">${fmtWhen(c.start)}–${hhmm(endOf(c))}</div>
              <div class="sub">${esc(c.teacherName || "")} ${esc(c.subject)}・${esc(c.title)}・${c.mode === "online" ? "線上" : "實體"}</div>
            </div>
            ${c.mode === "online" ? `<button type="button" class="primary" data-join="${esc(c.id)}"${canJoin(c, now) ? "" : " disabled"}>加入視訊</button>` : ""}
          </div>`).join("")
          : `<div class="hint">最近沒有排課，好好休息～</div>`}
      </section>

      <div class="st-grid">
        <section class="card">
          <h3>尚未完成的作業</h3>
          ${todo.length ? `<ul class="st-list">${todo.map(({ a, sub, state }) => `
            <li><span><span class="t">${esc(a.subject)}｜${esc(a.title)}</span>
              <span class="m">${fmtWhen(new Date(a.end))} 截止${sub ? `・答對 ${sub.score} / ${sub.results.length} 題` : ""}</span></span>
              <button type="button" class="${state === "todo" ? "primary" : ""}" data-hw="${esc(a.id)}">${state === "todo" ? "開始寫" : "繼續複習"}</button></li>`).join("")}</ul>`
            : `<div class="hint">${homework().length ? "老師的作業你都完成了！" : "老師還沒有指派作業"}</div>`}
          <div class="hint">寫完後，錯的題目星星助教會馬上一步一步教你。</div>
        </section>

        <section class="card">
          <h3>星星助教</h3>
          <div class="st-ask">
            <img src="star-idle.png" alt="">
            <p>上課聽不懂的地方，隨時都可以問我喔！</p>
          </div>
          <button type="button" id="stAsk">問星星助教</button>
          <div class="hint" id="stAskHint" hidden>老師還沒有發布課堂內容，發布後就可以問了。</div>
        </section>
      </div>
      <section class="card">
        <h3>我的老師</h3>
        ${data.teachers.length ? `<ul class="st-list">${data.teachers.map((t) => `
          <li><span><span class="t">${esc(t.teacherName)}</span><span class="m">${t.subjects.map(esc).join("、")}</span></span>
            ${t.teacherId ? `<button type="button" data-qt="${esc(t.teacherId)}">✏️ 記下堂課要問的</button>` : ""}</li>`).join("")}</ul>`
          : `<div class="hint">還沒有加入老師的課程。老師寄邀請給你之後，打開右上角的信箱按「接受」就可以了。</div>`}
      </section>`;

    body.querySelectorAll("[data-join]").forEach((b) => b.addEventListener("click", () => openClassroom(shown.find((c) => c.id === b.dataset.join), user)));
    body.querySelector("#stSeenNew")?.addEventListener("click", () => markSeen(user, fresh.map((c) => c.id)));
    body.querySelector("#stOpenInbox")?.addEventListener("click", () => { page = "inbox"; render(); window.scrollTo(0, 0); });
    body.querySelectorAll("[data-hw]").forEach((b) => b.addEventListener("click", () => window.tutorOpenHomework?.(b.dataset.hw)));
    body.querySelector("#stAsk").addEventListener("click", () => { if (!window.tutorOpenAsk?.()) body.querySelector("#stAskHint").hidden = false; });
    body.querySelectorAll("[data-qt]").forEach((b) => b.addEventListener("click", () => openQuestions(data.teachers.find((t) => t.teacherId === b.dataset.qt), user)));
  }

  /* ======================= 記下堂課要問的（每位老師一間聊天室） ======================= */
  // 學生隨時把不懂的地方打進來；不會馬上傳給老師，上課前一天（開課前 24 小時）才一起出現在老師那邊。
  // 資料存在後端（records/save_question_for_teacher、list_my_questions_for_teacher），換裝置也看得到以前記的。
  const wd = (d) => "日一二三四五六"[d.getDay()];
  const mdw = (d) => `${d.getMonth() + 1}/${d.getDate()}（${wd(d)}）`;
  // 記給老師的問題（records/save_question_for_teacher、list_my_questions_for_teacher）
  function openQuestions(teacher, user) {
    if (!teacher) return;
    const room = document.createElement("div");
    room.className = "st-qroom";
    room.innerHTML = `
      <div class="st-qtop"><button type="button" id="qBack">‹ 回首頁</button><b>要問${esc(teacher.teacherName)}的問題</b></div>
      <section class="st-qbox">
        <div class="st-qinfo" id="qInfo">讀取中…</div>
        <div class="st-qmsgs" id="qMsgs" aria-live="polite"></div>
        <div class="st-qfoot">
          <textarea id="qText" rows="1" placeholder="把上課聽不懂、寫作業卡住的地方記下來…" aria-label="要問老師的問題" maxlength="500"></textarea>
          <button type="button" class="primary" id="qSend">記下來</button>
        </div>
      </section>`;
    document.body.append(room);
    document.body.style.overflow = "hidden";
    const $q = (id) => room.querySelector("#" + id);
    const close = () => { room.remove(); document.body.style.overflow = ""; };
    $q("qBack").addEventListener("click", close);

    const status = (q) => q.sent ? `<span class="st-qsent">✓ 已傳給老師</span>`
      : q.sendAt ? `<span class="st-qwait">${mdw(new Date(q.sendAt))} ${hhmm(new Date(q.sendAt))} 傳給老師</span>`
      : `<span class="st-qwait">排好下一堂課後，上課前一天傳給老師</span>`;
    function draw(res) {
      const n = res.nextClass;
      $q("qInfo").innerHTML = n
        ? `下一堂${esc(n.subject)}課是 <b>${mdw(new Date(n.start))} ${hhmm(new Date(n.start))}</b>。這裡記的問題會在 <b>${mdw(new Date(n.sendAt))} ${hhmm(new Date(n.sendAt))}</b> 一起傳給${esc(teacher.teacherName)}，上課時就可以問。`
        : `${esc(teacher.teacherName)}還沒有排下一堂課。先記下來，排好課之後，會在上課前一天一起傳給老師。`;
      let last = "";
      $q("qMsgs").innerHTML = res.questions.length ? res.questions.map((q) => {
        const d = new Date(q.askedAt), day = d.toDateString();
        const sep = day !== last ? `<div class="st-qday">${mdw(d)}</div>` : "";
        last = day;
        return `${sep}<div class="st-qmsg"><div class="b">${esc(q.text)}</div><div class="s">${hhmm(d)}・${status(q)}</div></div>`;
      }).join("") : `<div class="st-qempty">還沒有記任何問題。上課聽不懂、寫作業卡住的地方，都可以先記在這裡。</div>`;
      const box = $q("qMsgs"); box.scrollTop = box.scrollHeight; // 最新的在最下面，往上滑看以前的
    }
    const load = () => mcp(user, "records", "list_my_questions_for_teacher", { teacher_id: teacher.teacherId })
      .then(draw).catch((e) => { $q("qInfo").textContent = "讀不到以前記的問題：" + e.message; });
    load();

    const ta = $q("qText"), send = $q("qSend");
    ta.addEventListener("input", () => { ta.style.height = "auto"; ta.style.height = Math.min(ta.scrollHeight, 140) + "px"; });
    const submit = async () => {
      const text = ta.value.trim();
      if (!text || send.disabled) return;
      send.disabled = true;
      try {
        await mcp(user, "records", "save_question_for_teacher", { teacher_id: teacher.teacherId, text });
        ta.value = ""; ta.style.height = "auto";
        await load();
      } catch (e) { alert("沒有記下來：" + e.message); }
      send.disabled = false; ta.focus();
    };
    send.addEventListener("click", submit);
    ta.addEventListener("keydown", (e) => { if (e.key === "Enter" && !e.shiftKey && !e.isComposing) { e.preventDefault(); submit(); } });
    ta.focus();
  }

  /* ======================= inbox ======================= */
  // ---- 信箱：老師的課程邀請 ----
  function renderInbox(body, user) {
    const list = invitesFor();
    const fmtDate = (iso) => { const d = new Date(iso); return `${d.getMonth() + 1}/${d.getDate()} ${hhmm(d)}`; };
    body.innerHTML = `
      <div class="st-hello"><h2>信箱</h2></div>
      ${list.length ? list.map((i) => `
        <section class="card st-letter${i.status === "pending" ? " new" : ""}">
          <div class="from">${MAIL_SVG}<span>${esc(i.teacherName)}</span><span class="when">${fmtDate(i.createdAt)}</span></div>
          <h3>嗨～我是${esc(i.teacherName)}！請加入我的課程</h3>
          <p>${esc(i.studentName || store.get(K_USER, {})?.name || "同學")}你好！${i.subjects?.length ? `我們要一起上${esc(i.subjects.join("、"))}，` : ""}加入後就可以在星星助教看到上課時間、寫我出的作業，上課時按「加入視訊」就能上課。</p>
          ${i.status === "pending" ? `
            <div class="st-actions">
              <button type="button" class="primary" data-accept="${esc(i.id)}">接受</button>
              <button type="button" data-decline="${esc(i.id)}">婉拒</button>
            </div>`
            : `<span class="chip ${i.status === "accepted" ? "good" : ""}">${i.status === "accepted" ? `✓ 已加入${esc(i.teacherName)}的課程` : "已婉拒"}</span>`}
        </section>`).join("")
        : `<section class="card"><div class="empty">信箱是空的。老師寄邀請給你之後，會出現在這裡。</div>
            <div class="hint" style="text-align:center">老師會用你的帳號「${esc(user.account || "—")}」${user.email ? `或 Email「${esc(user.email)}」` : ""}邀請你</div></section>`}`;
    body.querySelectorAll("[data-accept]").forEach((b) => b.addEventListener("click", () => answerInvite(user, b.dataset.accept, true)));
    body.querySelectorAll("[data-decline]").forEach((b) => b.addEventListener("click", () => answerInvite(user, b.dataset.decline, false)));
  }

  /* ======================= page 2: learning analysis ======================= */
  let statSubject = "全部";
  const reportsOf = () => store.get("tutor2.reports", []).filter((r) => !r.studentId || r.studentId === window.starStudentId).sort((a, b) => b.at - a.at);
  window.addEventListener("star:reports", () => { if (page === "stats") render(); });

  // ---- 學習分析（records/get_student_performance）----
  function renderStats(body, user) {
    // 這位學生有上的科目（老師教的、有成績、有作業、有聊天報告）；沒有的科目按鈕變淡不能按
    const has = new Set([...(data.perf?.subjects || []), ...data.teachers.flatMap((t) => t.subjects),
      ...(data.perf?.history || []).map((h) => h.subject), ...homework().map((h) => h.a.subject), ...reportsOf().map((r) => r.subject)].map(core));
    if (statSubject !== "全部" && !has.has(statSubject)) statSubject = "全部";
    const inSub = (sub) => statSubject === "全部" || core(sub) === statSubject;

    const p = perfOf(statSubject);
    const hw = homework().filter((h) => inSub(h.a.subject));
    const counted = hw.filter((h) => h.state !== "upcoming");
    const done = counted.filter((h) => h.state === "done").length;
    const pct = counted.length ? Math.round(done / counted.length * 100) : 0;
    const trend = { up: "進步中 ↗", down: "要加油 ↘", flat: "持平 →" }[p.trend] || "";
    const reports = reportsOf().filter((r) => inSub(r.subject));
    const color = (s) => s >= 85 ? "var(--green)" : s >= 70 ? "var(--amber)" : "var(--accent)";
    const md = (d) => `${d.getMonth() + 1}/${d.getDate()}`;

    // 每個框框大小固定，資料多的時候在框框裡上下捲；「顯示全部」用彈出視窗看全部
    const boxHead = (title, n, limit, key) => `<div class="st-box-head"><h3>${title}</h3>${n > limit ? `<button type="button" class="st-mini" data-all="${key}">顯示全部（${n}）</button>` : ""}</div>`;
    const scoreRows = `<div class="st-chart">${[...p.hist].reverse().map((h) => `
      <div class="r"><span class="d">${md(h.date)}</span><span class="n" title="${esc(h.unit)}">${statSubject === "全部" ? `${esc(core(h.subject))}｜` : ""}${esc(h.unit)}</span>
        <div class="st-bar"><span style="width:${h.score}%;background:${color(h.score)}"></span></div><span class="v">${h.score}</span></div>`).join("")}</div>`;
    const hwRows = `<ul class="st-list">${hw.map(({ a, sub, state }) => {
      const [label, cls] = STATE_LABEL[state];
      return `<li><span><span class="t">${esc(a.subject)}｜${esc(a.title)}</span>
        <span class="m">${state === "upcoming" ? `${fmtWhen(new Date(a.start))} 開放` : `${fmtWhen(new Date(a.end))} 截止`}${sub ? `・答對 ${sub.score} / ${sub.results.length} 題` : ""}</span></span>
        <span class="chip ${cls}">${label}</span></li>`;
    }).join("")}</ul>`;
    const reportRows = `<div class="st-reports">${reports.map((r) => `
      <details class="st-report">
        <summary><span><span class="t">${r.subject ? `${esc(r.subject)}｜` : ""}${esc(r.title)}</span><span class="m">${fmtWhen(new Date(r.at))}</span></span></summary>
        <p>${esc(r.summary)}</p>
        ${r.concepts?.length ? `<div class="st-tags">${r.concepts.map((c) => `<span class="chip info">${esc(c)}</span>`).join("")}</div>` : ""}
        ${r.review?.length ? `<div class="sub">之後可以再複習：</div><ul>${r.review.map((x) => `<li>${esc(x)}</li>`).join("")}</ul>` : ""}
        ${r.questions?.length ? `<div class="sub">你問的問題：</div><ul>${r.questions.map((x) => `<li>${esc(x)}</li>`).join("")}</ul>` : ""}
        <button type="button" class="st-mini" data-delrep="${esc(r.id)}">刪除這份報告</button>
      </details>`).join("")}</div>`;
    // 學校段考、模考：每一科最近一次的分數（百分制）和比上一次進步多少（server 用程式算的）
    const exams = (data.exams?.subjects || []).filter((x) => inSub(x.subject));
    const examChip = (c) => c == null ? `<span class="chip">第一次</span>`
      : c >= 3 ? `<span class="chip good">比上次 +${c} ↗</span>` : c <= -3 ? `<span class="chip low">比上次 ${c} ↘</span>` : `<span class="chip info">比上次 ${c > 0 ? "+" : ""}${c} →</span>`;
    const examRows = `<ul class="st-list">${exams.map((x) => `<li><span><span class="t">${esc(x.subject)}｜${esc(x.latest.examName)}</span>
        <span class="m">${x.latest.score}${x.latest.fullScore !== 100 ? ` / ${x.latest.fullScore}` : ""} 分${x.previous ? `・上次 ${esc(x.previous.examName)} ${x.previous.score} 分` : ""}${x.sinceFirst != null && x.count > 2 ? `・比第一次 ${x.sinceFirst > 0 ? "+" : ""}${x.sinceFirst}` : ""}</span></span>
        ${examChip(x.change)}</li>`).join("")}</ul>`;
    const ALL = { scores: ["成績紀錄", scoreRows], hw: ["作業紀錄", hwRows], reports: ["星星助教聊天報告", reportRows] };

    body.innerHTML = `
      <div class="st-hello"><h2>學習分析</h2></div>
      <div class="st-filter" role="group" aria-label="科目">
        ${["全部", ...CORE].map((c) => {
          const off = c !== "全部" && !has.has(c);
          return `<button type="button" data-sub="${c}"${c === statSubject ? ' aria-pressed="true"' : ' aria-pressed="false"'}${off ? ` disabled title="你沒有上${c}"` : ""}>${c}</button>`;
        }).join("")}
      </div>

      <section class="card st-ai">
        <div class="st-ai-head"><h3>AI 成效分析${statSubject === "全部" ? "" : `・${statSubject}`}</h3>
          <button type="button" id="stReAi" class="st-mini">重新分析</button></div>
        <div id="stAiText" class="st-ai-text st-scroll"></div>
        <div class="st-weak">${p.weak.length ? `<span class="sub">要再練習</span>${p.weak.slice(0, 6).map((w) => `<span class="chip low">${esc(w)}</span>`).join("")}` : ""}</div>
      </section>

      <section class="card st-box">
        <div class="st-box-head"><h3>學校段考・模考</h3></div>
        ${exams.length ? examRows : `<div class="hint">${statSubject === "全部" ? "老師還沒有登記段考、模考成績" : `還沒有${statSubject}的段考、模考成績`}</div>`}
      </section>

      <div class="st-two">
        <section class="card st-stat">
          <h3>平均分數</h3>
          ${p.average != null ? `<div class="st-avg">${p.average}<span class="sub">分${trend ? `・${trend}` : ""}</span></div>` : `<div class="sub">還沒有成績紀錄</div>`}
        </section>
        <section class="card st-box">
          ${boxHead("成績紀錄", p.hist.length, 5, "scores")}
          <div class="st-scroll st-h-scores">${p.hist.length ? scoreRows : `<div class="hint">寫完第一份作業就會出現喔！</div>`}</div>
        </section>
      </div>

      <div class="st-two">
        <section class="card st-stat">
          <h3>作業完成率</h3>
          <div class="big-num">${pct}%</div>
          <div class="st-bar"><span style="width:${pct}%"></span></div>
          <div class="sub">${counted.length ? `完成 ${done} / ${counted.length} 份` : "老師還沒有指派作業"}</div>
        </section>
        <section class="card st-box">
          ${boxHead("作業紀錄", hw.length, 2, "hw")}
          <div class="st-scroll st-h-hw">${hw.length ? hwRows : `<div class="hint">${statSubject === "全部" ? "老師還沒有指派作業" : `還沒有${statSubject}的作業`}</div>`}</div>
        </section>
      </div>

      <section class="card st-box">
        ${boxHead("星星助教聊天報告", reports.length, 3, "reports")}
        <div class="st-scroll st-h-reports">${reports.length ? reportRows : `<div class="hint">和星星助教聊完天，可以把整理好的報告存在這裡。</div>`}</div>
      </section>
      <div class="hint" style="text-align:center">${data.online ? "成績來自 MCP records server，老師端看到的是同一份" : "連不到 TeaTime 後端，目前顯示示範資料"}</div>`;

    body.querySelectorAll("[data-sub]").forEach((b) => b.addEventListener("click", () => { statSubject = b.dataset.sub; render(); }));
    const bindDelete = (root, after) => root.querySelectorAll("[data-delrep]").forEach((b) => b.addEventListener("click", () => {
      if (!confirm("確定要刪除這份聊天報告嗎？")) return;
      store.set("tutor2.reports", store.get("tutor2.reports", []).filter((r) => r.id !== b.dataset.delrep)); after?.(); render();
    }));
    bindDelete(body);
    body.querySelectorAll("[data-all]").forEach((b) => b.addEventListener("click", () => {
      const [title, html] = ALL[b.dataset.all];
      const back = document.createElement("div");
      back.className = "st-dialog-back";
      back.innerHTML = `<div class="st-dialog st-dialog-wide" role="dialog" aria-modal="true" aria-label="${title}">
        <div class="st-dialog-head"><b>${title}${statSubject === "全部" ? "" : `・${statSubject}`}</b><button type="button" class="st-x" aria-label="關閉">✕</button></div>${html}</div>`;
      const close = () => { back.remove(); document.removeEventListener("keydown", onKey); };
      const onKey = (e) => { if (e.key === "Escape") close(); };
      back.addEventListener("click", (e) => { if (e.target === back) close(); });
      back.querySelector(".st-x").addEventListener("click", close);
      document.addEventListener("keydown", onKey);
      bindDelete(back, close);
      document.body.append(back);
      back.querySelector(".st-x").focus();
    }));
    const facts = { subject: statSubject, average: p.average, trend: p.trend,
      scores: p.hist.map((h) => `${md(h.date)} ${core(h.subject)} ${h.unit} ${h.score}分`), weak: p.weak.slice(0, 6),
      homework: `${done}/${counted.length}`, chats: reports.slice(0, 5).map((r) => r.title),
      exams: exams.map((x) => `${x.subject} ${x.latest.examName} ${x.latest.percent}分${x.change != null ? `（比上次 ${x.change > 0 ? "+" : ""}${x.change}）` : ""}`) };
    showAnalysis(body, facts, false);
    body.querySelector("#stReAi").addEventListener("click", () => showAnalysis(body, facts, true));
  }

  // AI 成效分析：同樣的資料只問一次（存在這台裝置），按「重新分析」才會再問
  const K_ANALYSIS = "star.analysis";
  async function showAnalysis(body, facts, force) {
    const box = body.querySelector("#stAiText"), btn = body.querySelector("#stReAi");
    if (!facts.scores.length && facts.homework === "0/0" && !facts.chats.length && !facts.exams.length) {
      box.innerHTML = `<span class="sub">還沒有足夠的資料。寫幾份作業、和星星助教聊聊天之後，這裡會幫你分析學習狀況。</span>`; btn.hidden = true; return;
    }
    const key = await hash(JSON.stringify(facts));
    const cache = store.get(K_ANALYSIS, {});
    if (!force && cache[key]) { box.textContent = cache[key]; return; }
    if (!window.tutorHasAI?.()) { box.textContent = ruleAnalysis(facts); return; }
    box.innerHTML = `<span class="sub">星星助教正在分析你的學習狀況…</span>`; btn.disabled = true;
    try {
      const text = await window.tutorAI({ maxTokens: 500, effort: "low",
        system: "你是「星星助教」，要幫一位台灣國中生看他的學習資料，寫一段學習成效分析給他看。用繁體中文、對學生說話的溫暖口吻，150 字以內，不要用 Markdown、條列或表情符號。內容依序：整體表現和趨勢、做得好的地方、最需要加強的觀念、接下來具體可以怎麼練習。只根據給你的資料，資料少就直接說還看不太出來。",
        messages: [{ role: "user", content: `科目：${facts.subject}\n平均分數：${facts.average ?? "沒有"}\n趨勢：${facts.trend || "看不出來"}\n每次成績（舊到新）：\n${facts.scores.join("\n") || "沒有"}\n常錯的觀念：${facts.weak.join("、") || "沒有"}\n作業完成：${facts.homework} 份\n最近和星星助教聊的主題：${facts.chats.join("、") || "沒有"}\n學校段考、模考（百分制）：${facts.exams.join("；") || "沒有"}` }] });
      const clean = String(text).replace(/[*#`]/g, "").trim();
      store.set(K_ANALYSIS, { ...Object.fromEntries(Object.entries(cache).slice(-20)), [key]: clean });
      if (box.isConnected) box.textContent = clean;
    } catch (e) {
      if (box.isConnected) box.innerHTML = `<span class="sub">分析失敗：${esc(e.message || e)}，可以按「重新分析」再試一次。</span>`;
    }
    btn.disabled = false;
  }
  // 沒有接 AI 時的簡單版本
  function ruleAnalysis(f) {
    const parts = [];
    if (f.average != null) parts.push(`你的平均是 ${f.average} 分${f.trend === "up" ? "，而且越來越進步" : f.trend === "down" ? "，最近分數有點下滑" : ""}。`);
    if (f.weak.length) parts.push(`「${f.weak.slice(0, 2).join("」「")}」常常出錯，可以找星星助教一起複習。`);
    if (f.homework !== "0/0") parts.push(`作業完成 ${f.homework} 份。`);
    if (f.exams.length) parts.push(`學校考試：${f.exams.join("；")}。`);
    return parts.join("") || "還沒有足夠的資料。";
  }

  /* ======================= page 3: calendar ======================= */
  // 版型和老師端的行事曆一樣：月曆格子裡直接寫時間和科目，線上藍、實體紅；點一天跳出那天的課
  const MODE_COLOR = { online: "#5B7FA6", offline: "#C0605A" };
  const modeColor = (c) => MODE_COLOR[c.mode === "offline" ? "offline" : "online"];
  let openDay = null;

  // ---- 行事曆（calendar/list_classes）----
  function renderCalendar(body, user) {
    const classes = myClasses();
    const canNotify = "Notification" in window;
    const granted = canNotify && Notification.permission === "granted";
    const next = classes.find((c) => !isOver(c));

    body.innerHTML = `
      <div class="st-hello"><h2>行事曆</h2></div>
      <section class="card">
        <div class="st-cal-head">
          <div class="nav">
            <button type="button" id="stPrev" aria-label="上個月">‹</button>
            <b style="min-width:7.5em;text-align:center">${month.getFullYear()} 年 ${month.getMonth() + 1} 月</b>
            <button type="button" id="stNext" aria-label="下個月">›</button>
            <button type="button" id="stToday" class="st-linkbtn">回到本月</button>
          </div>
          <div class="st-legend"><span><i style="background:${MODE_COLOR.online}"></i>線上</span><span><i style="background:${MODE_COLOR.offline}"></i>實體</span></div>
        </div>
        <div class="st-month">${calendarCells(classes)}</div>
        ${canNotify ? `<div class="st-actions"><button type="button" id="stNotify"${granted ? " disabled" : ""}>${granted ? `✓ 上課前 ${REMIND_BEFORE_MIN} 分鐘會提醒你` : "開啟上課提醒"}</button></div>` : ""}
        ${note ? `<div class="st-note">${esc(note)}</div>` : ""}
      </section>
      <div class="hint" style="text-align:center">${data.online ? "課表來自 MCP calendar server，和老師的行事曆同一份（所有老師的課都在這裡）" : "連不到 TeaTime 後端，目前顯示示範課表"}</div>
      ${openDay ? dayDialog(classes) : ""}`;

    body.querySelector("#stPrev").addEventListener("click", () => { month = new Date(month.getFullYear(), month.getMonth() - 1, 1); render(); });
    body.querySelector("#stNext").addEventListener("click", () => { month = new Date(month.getFullYear(), month.getMonth() + 1, 1); render(); });
    body.querySelector("#stToday").addEventListener("click", () => { month = new Date(); month.setDate(1); render(); });
    body.querySelectorAll(".st-month button[data-day]").forEach((b) => b.addEventListener("click", () => { openDay = new Date(+b.dataset.day); render(); }));
    const closeDay = () => { openDay = null; render(); };
    body.querySelector("#stDayBack")?.addEventListener("click", (e) => { if (e.target.id === "stDayBack") closeDay(); });
    body.querySelector("#stDayClose")?.addEventListener("click", closeDay);
    body.querySelectorAll("[data-join]").forEach((b) => b.addEventListener("click", () => { openDay = null; openClassroom(classes.find((c) => c.id === b.dataset.join), user); }));
    const nb = body.querySelector("#stNotify");
    if (nb && !granted) nb.addEventListener("click", async () => { await Notification.requestPermission(); render(); });
    if (granted && next) schedule(next);
  }

  function calendarCells(classes) {
    const start = new Date(month);
    start.setDate(start.getDate() - ((start.getDay() + 6) % 7));
    const today = new Date();
    let html = ["一", "二", "三", "四", "五", "六", "日"].map((w) => `<div class="wd">${w}</div>`).join("");
    for (let i = 0; i < 42; i++) {
      const d = new Date(start); d.setDate(d.getDate() + i);
      const list = classes.filter((c) => sameDay(c.start, d));
      const cls = [d.getMonth() !== month.getMonth() && "out", sameDay(d, today) && "today"].filter(Boolean).join(" ");
      html += `<button type="button" class="${cls}" data-day="${d.getTime()}" aria-label="${d.getMonth() + 1} 月 ${d.getDate()} 日${list.length ? `，${list.length} 堂課` : ""}">
        <span class="n">${d.getDate()}</span>
        <span class="dots">${list.map((c) => `<i style="background:${modeColor(c)}"></i>`).join("")}</span>
        <span class="evs">${list.slice(0, 3).map((c) => `<span class="ev" style="background:${modeColor(c)}">${hhmm(c.start)} ${esc(c.subject)}</span>`).join("")}
          ${list.length > 3 ? `<span class="more">還有 ${list.length - 3} 堂</span>` : ""}</span></button>`;
    }
    return html;
  }

  function dayDialog(classes) {
    const d = openDay, now = new Date();
    const list = classes.filter((c) => sameDay(c.start, d));
    return `<div class="st-dialog-back" id="stDayBack">
      <div class="st-dialog" role="dialog" aria-modal="true" aria-label="${d.getMonth() + 1} 月 ${d.getDate()} 日的課">
        <div class="st-dialog-head"><b>${d.getMonth() + 1} 月 ${d.getDate()} 日（${"日一二三四五六"[d.getDay()]}）</b>
          <button type="button" id="stDayClose" class="st-x" aria-label="關閉">✕</button></div>
        ${list.length ? list.map((c) => {
          const joinable = canJoin(c, now);
          return `<div class="st-dcls"><div class="strip" style="background:${modeColor(c)}"></div>
            <div class="in">
              <div class="top"><b>${esc(c.teacherName || "老師")}</b><span class="tag" style="background:${modeColor(c)}">${esc(c.subject)}</span></div>
              <div>${esc(c.title)}</div>
              <div class="m">🕒 ${hhmm(c.start)} – ${hhmm(endOf(c))}　${c.mode === "online" ? "💻 線上" : "📍 實體"}</div>
              ${c.mode === "online" ? `<div style="text-align:right">${joinable ? `<button type="button" class="primary" data-join="${c.id}">加入視訊</button>`
                : isOver(c, now) ? `<span class="m">已經下課了</span>` : `<span class="m">上課當天（或開課前 1 小時內）就可以加入視訊</span>`}</div>` : ""}
            </div></div>`;
        }).join("") : `<div class="hint" style="text-align:center;padding:16px 0">這天沒有課</div>`}
      </div></div>`;
  }

  // App 開著的時候，上課前 N 分鐘跳通知（正式版會改成伺服器推播 Web Push）
  let timer = null;
  function schedule(c) {
    clearTimeout(timer);
    const fireAt = c.start.getTime() - REMIND_BEFORE_MIN * 60e3;
    const key = `${c.id}-${c.start.toISOString()}`;
    if (store.get(K_NOTIFIED, []).includes(key)) return;
    const wait = Math.max(0, fireAt - Date.now());
    if (wait > 2 ** 31 - 1) return;
    timer = setTimeout(async () => {
      const title = `${REMIND_BEFORE_MIN} 分鐘後要上課囉！`;
      const body = `${c.subject}・${c.title}（${fmtWhen(c.start)}）`;
      try {
        const reg = await navigator.serviceWorker?.ready;
        if (reg) reg.showNotification(title, { body, icon: "icon-192.png", tag: key });
        else new Notification(title, { body, icon: "icon-192.png" });
      } catch { /* 不支援就略過 */ }
      store.set(K_NOTIFIED, [...store.get(K_NOTIFIED, []), key].slice(-50));
    }, wait);
  }

  /* ======================= online class (WebRTC) ======================= */
  // 學生和 TeaTime 老師端的上課頁（ClassroomView）用同一堂課的 id 當教室。
  // 連線訊號（offer／answer／ICE）透過後端 /api/rtc 轉送，老師和學生在不同裝置也能連上；
  // 寫法和老師端 teatime-frontend/src/classroom/signal.js 一樣（用法同 BroadcastChannel）。
  const rtcMeta = (user) => ({ "teatime/actor": actorOf(user), ...(user.session && { "teatime/session": user.session }) });
  async function rtcPost(user, path, body) {
    const res = await fetch(`/api/rtc/${path}`, { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ meta: rtcMeta(user), ...body }) });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw Object.assign(new Error(err.detail || `連線訊號 ${res.status}`), { status: res.status });
    }
    return res.json();
  }
  // 連線要用的 STUN／TURN（後端給；拿不到就用公開的 STUN）
  const rtcIce = (user) => rtcPost(user, "ice", {}).then((r) => r.iceServers)
    .catch(() => [{ urls: ["stun:stun.cloudflare.com:3478", "stun:stun.l.google.com:19302"] }]);
  function openSignal(room, user, onError) {
    const sender = crypto.randomUUID ? crypto.randomUUID() : String(Math.random()).slice(2) + Date.now();
    const path = encodeURIComponent(room);
    // after=-1：先問目前排到第幾號，之後只收進教室之後老師送的（之前那次連線留下的舊 offer、離開、下課不收）。
    // 問到之前先不送，老師回得快時才不會漏掉
    let closed = false, after = -1, ready;
    const started = new Promise((r) => { ready = r; });
    const ch = {
      onmessage: null,
      sender,
      postMessage(msg) { started.then(() => rtcPost(user, `${path}/send`, { sender, msg })).catch((e) => { if (!closed) onError?.(e); }); },
      close() { closed = true; ready(); },
    };
    (async () => {
      let fails = 0;
      while (!closed && after < 0) {
        try { after = (await rtcPost(user, `${path}/poll`, { sender, after: -1 })).seq; }
        catch (e) {
          if (e.status === 401 || e.status === 403) { closed = true; onError?.(e); }
          else await new Promise((r) => setTimeout(r, Math.min(10000, 1000 * ++fails)));
        }
      }
      ready();
      fails = 0;
      while (!closed) {
        try {
          const r = await rtcPost(user, `${path}/poll`, { sender, after });
          fails = 0;
          after = r.seq;
          for (const { msg } of r.msgs) {
            if (closed) break;
            try { await ch.onmessage?.({ data: msg }); } catch (e) { console.warn("[上課連線] 處理訊號失敗", msg?.type, e); }
          }
        } catch (e) {
          if (closed) break;
          if (e.status === 401 || e.status === 403) { onError?.(e); break; }
          fails += 1; // 後端剛睡醒、網路斷一下：等一下再試
          await new Promise((r) => setTimeout(r, Math.min(10000, 1000 * fails)));
        }
      }
    })();
    return ch;
  }

  // ---- 視訊教室（WebRTC，和老師端 ClassroomView 用同一堂課的 id 當教室）----
  // 上課功能的版本：回給老師（quizAck），老師那邊看到太舊就請學生重新打開星星助教
  // 2：可以自己翻考卷看題目、答案卡只列這一頁
  const ROOM_VER = 2;
  function openClassroom(cls, user) {
    if (!cls) return;
    const room = document.createElement("div");
    room.className = "st-room";
    room.innerHTML = `
      <header><span class="live">上課</span><b>${esc(cls.subject)}・${esc(cls.title)}</b><span id="rmStatus" style="margin-left:auto;opacity:.75">連線中…</span></header>
      <div class="rmbody"><div class="stage">
        <div class="wait" id="rmWait"><img src="star-idle.png" alt="" style="width:80px">等老師開始上課…<small>老師在 TeaTime 按「上課」後，就會自動連上</small></div>
        <div class="board" id="rmBoard" hidden><div class="page" id="rmPage"><h3 id="rmTitle"></h3><pre id="rmText"></pre></div></div><canvas class="ink" id="rmInk" hidden></canvas>
        <canvas class="doccv" id="rmDoc" hidden></canvas><div class="docnote" id="rmDocNote" hidden></div>
        <div class="qview" id="rmQView" hidden></div>
        <div class="vid" id="rmVid" hidden><video class="remote" id="rmRemote" autoplay playsinline></video><canvas id="rmScreenInk"></canvas><span class="tmic" id="rmTMic" hidden>🔇 老師的麥克風關著</span></div>
        <video class="self" id="rmSelf" autoplay playsinline muted title="點一下縮小／放大自己的畫面"></video>
        <div class="selfmsg" id="rmSelfMsg" hidden></div>
      </div><aside class="qcard" id="rmQuiz" hidden></aside></div>
      <footer>
        <button type="button" class="icon" id="rmCam" aria-pressed="true" aria-label="鏡頭" title="鏡頭"><span class="on">${CAM_ON_SVG}</span><span class="off">${CAM_OFF_SVG}</span></button>
        <button type="button" class="icon" id="rmMic" aria-pressed="false" aria-label="麥克風" title="麥克風"><span class="on">${MIC_ON_SVG}</span><span class="off">${MIC_OFF_SVG}</span></button>
        <button type="button" class="icon hand" id="rmHand" aria-pressed="false" aria-label="舉手" title="舉手（老師那邊會看到）" disabled>✋</button>
        <button type="button" id="rmRetry" hidden>重新連線</button>
        <button type="button" class="leave" id="rmLeave">離開</button>
      </footer>`;
    document.body.append(room);
    document.body.style.overflow = "hidden";
    const $r = (id) => room.querySelector("#" + id);
    const status = (t) => { $r("rmStatus").textContent = t; };

    const ch = openSignal(cls.id, user, (e) => status(e.status === 403 ? "這不是你的課，進不了教室" : `連不上教室：${e.message}`));
    const ice = rtcIce(user);
    // cid：老師這次發起連線的編號，舊的那次的 ICE 不要用
    let pc = null, local = null, pending = [], dc = null, ended = false, cid, retryShow = 0;
    const dcSend = (m) => { if (dc?.readyState === "open") { dc.send(JSON.stringify(m)); return true; } return false; };
    // sid：這個視窗的 id，老師用它分辨「同一個視窗又說一次」和「重新整理後的新視窗」
    const send = (m) => ch.postMessage({ ...m, role: "student", sid: ch.sender });

    // 拿不到鏡頭的原因（瀏覽器的錯誤名稱 → 給學生看的說明）
    const camWhy = (e) => {
      const n = e?.name || "";
      if (!navigator.mediaDevices) return "這個網址不能用鏡頭（要用 https 開星星助教）。";
      if (n === "NotAllowedError" || n === "SecurityError") return "瀏覽器沒有允許使用鏡頭：按網址列左邊的圖示，把「相機」改成允許，再離開教室重新加入。";
      if (n === "NotFoundError" || n === "OverconstrainedError") return "這台裝置找不到鏡頭。老師一樣看得到你的舉手和作答。";
      if (n === "NotReadableError" || n === "AbortError") return "鏡頭正在被別的程式或分頁使用（例如同一台電腦開著老師端或其他視訊）。關掉那邊，再離開教室重新加入。";
      return `拿不到鏡頭${n ? `（${n}）` : ""}，請離開教室重新加入試試看。`;
    };
    let camErr = null;
    const media = navigator.mediaDevices?.getUserMedia({ video: true, audio: true })
      .catch((e) => { camErr = e; return navigator.mediaDevices.getUserMedia({ video: true }).catch((e2) => { camErr = e2; return null; }); })
      .then((s) => {
        local = s;
        if (s) { $r("rmSelf").srcObject = s; s.getAudioTracks().forEach((t) => { t.enabled = false; }); }
        // 有鏡頭才能按鏡頭、有麥克風才能按麥克風（拿不到的那個按鈕停用）
        const hasCam = !!s?.getVideoTracks().length, hasMic = !!s?.getAudioTracks().length;
        $r("rmSelf").hidden = !hasCam;
        const msg = $r("rmSelfMsg");
        msg.hidden = hasCam;
        if (!hasCam) msg.innerHTML = `<b>看不到自己的鏡頭</b>${esc(camWhy(camErr))}`;
        $r("rmCam").disabled = !hasCam;
        $r("rmMic").disabled = !hasMic;
        if (!hasCam) $r("rmCam").setAttribute("aria-pressed", "false");
        return s;
      }) || Promise.resolve(null).then(() => {
        const msg = $r("rmSelfMsg");
        msg.hidden = false;
        msg.innerHTML = `<b>看不到自己的鏡頭</b>${esc(camWhy(null))}`;
        return null;
      });

    function closePeer() {
      pc?.close(); pc = null; pending = []; dc = null; quizLink(false); setHand(false); $r("rmHand").disabled = true;
      $r("rmVid").hidden = true; $r("rmBoard").hidden = true; $r("rmInk").hidden = true; $r("rmDoc").hidden = true; $r("rmDocNote").hidden = true; $r("rmWait").hidden = false;
      board.stage = null;
    }

    // ---- 老師的板面：教材（和老師一樣用 720px 寬排版再縮放）、分享的畫面，加上老師的筆跡 ----
    const PAGE_W = 720;
    const board = { stage: null, strokes: { material: [], screen: [], doc: [] }, zoom: 1, doc: null };
    function drawStroke(ctx, st, map) {
      if (!st.pts.length) return;
      ctx.strokeStyle = st.color; ctx.lineWidth = st.size; ctx.lineCap = "round"; ctx.lineJoin = "round";
      ctx.beginPath();
      st.pts.forEach(([x, y], i) => { const [px, py] = map(x, y); i ? ctx.lineTo(px, py) : ctx.moveTo(px, py); });
      if (st.pts.length === 1) { const [px, py] = map(...st.pts[0]); ctx.lineTo(px + 0.1, py); }
      ctx.stroke();
    }
    // 畫布只跟看得到的範圍一樣大（整份教材那麼高的畫布，長的 PDF 會很慢）；用螢幕實際像素，線才不會糊
    function fitInk(c) {
      const dpr = window.devicePixelRatio || 1, w = Math.round(c.clientWidth * dpr), h = Math.round(c.clientHeight * dpr);
      if (c.width !== w || c.height !== h) { c.width = w; c.height = h; }
      const ctx = c.getContext("2d");
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, c.clientWidth, c.clientHeight);
      return ctx;
    }
    function redraw() {
      if (board.stage === "material") {
        // 位置用外層捲動框（沒有縮放）算；縮放過的教材本身量出來的位置單位不一致
        const c = $r("rmInk"), b = $r("rmBoard"), cr = c.getBoundingClientRect(), br = b.getBoundingClientRect();
        const ctx = fitInk(c), z = board.zoom, ox = br.left - cr.left - b.scrollLeft, oy = br.top - cr.top - b.scrollTop;
        board.strokes.material.forEach((st) => drawStroke(ctx, { ...st, size: st.size * z }, (x, y) => [ox + x * z, oy + y * z]));
      } else if (board.stage === "doc") {
        // PDF／圖片教材：老師看到哪一塊，學生就放大到同一塊（兩邊螢幕比例不同也對得上）
        const c = $r("rmDoc"), ctx = fitInk(c), W = c.clientWidth, H = c.clientHeight, d = board.doc;
        if (!d) return;
        const v = d.view || { x: -0.03, y: -0.03, w: 1.06, h: d.ratio + 0.06 };
        const k = Math.min(W / v.w, H / v.h), ox = (W - v.w * k) / 2 - v.x * k, oy = (H - v.h * k) / 2 - v.y * k;
        ctx.fillStyle = "#fff"; ctx.fillRect(ox, oy, k, d.ratio * k);
        if (d.img) { ctx.imageSmoothingQuality = "high"; ctx.drawImage(d.img, ox, oy, k, d.ratio * k); }
        board.strokes.doc.forEach((st) => drawStroke(ctx, { ...st, size: Math.max(1.2, st.size * k) }, (x, y) => [ox + x * k, oy + y * k]));
      } else if (board.stage === "screen") {
        const c = $r("rmScreenInk"), v = $r("rmRemote"), ctx = fitInk(c), w = c.clientWidth, h = c.clientHeight;
        const vw = v.videoWidth || w, vh = v.videoHeight || h, k = Math.min(w / vw, h / vh);
        const box = { x: (w - vw * k) / 2, y: (h - vh * k) / 2, w: vw * k, h: vh * k };
        board.strokes.screen.forEach((st) => drawStroke(ctx, { ...st, size: st.size * box.w / 1000 }, (x, y) => [box.x + x * box.w, box.y + y * box.h]));
      }
    }
    // 老師畫線時訊息很密，同一格畫面只重畫一次
    let redrawRaf = 0;
    function redrawSoon() { if (!redrawRaf) redrawRaf = requestAnimationFrame(() => { redrawRaf = 0; redraw(); }); }
    function fitPage() {
      board.zoom = Math.max(0.3, $r("rmBoard").clientWidth / PAGE_W);
      $r("rmPage").style.zoom = board.zoom;
      redraw();
    }
    const ro = new ResizeObserver(() => (board.stage === "material" ? fitPage() : redraw()));
    ro.observe($r("rmBoard")); ro.observe($r("rmVid")); ro.observe($r("rmDoc"));
    $r("rmBoard").addEventListener("scroll", () => redrawSoon());
    $r("rmRemote").addEventListener("loadedmetadata", redraw);
    function onBoard(m) {
      // 同一頁的筆跡訊息才處理（PDF 每頁各自的筆跡）
      if (m.stage === "doc" && m.t !== "stage" && (!board.doc || m.page !== board.doc.page)) return;
      if (m.t === "stage") {
        board.stage = m.stage;
        board.strokes[m.stage] = m.strokes || [];
        const material = m.stage === "material", doc = m.stage === "doc";
        $r("rmBoard").hidden = !material; $r("rmInk").hidden = !material;
        $r("rmDoc").hidden = !doc;
        $r("rmVid").classList.toggle("tile", material || doc);
        if (doc) {
          // 同一頁重傳（例如重新連線）時保留已經收到的圖
          const keep = board.doc && board.doc.page === m.page ? board.doc : null;
          board.doc = { page: m.page, ratio: m.ratio, img: keep?.img || null, view: keep?.view || null, parts: [] };
          const note = $r("rmDocNote");
          note.textContent = `${m.title || "教材"}・第 ${m.page + 1} / ${m.pages} 頁${keep?.img ? "" : "（載入中…）"}`;
          note.hidden = false;
        } else $r("rmDocNote").hidden = true;
        if (material) { $r("rmTitle").textContent = m.title; $r("rmText").textContent = m.text; fitPage(); }
        else redraw();
      } else if (m.t === "img") {
        const d = board.doc;
        if (!d || m.page !== d.page) return;
        d.parts[m.i] = m.d;
        if (d.parts.filter((x) => x != null).length === m.n) {
          const img = new Image();
          img.onload = () => {
            if (board.doc !== d) return;
            d.img = img;
            $r("rmDocNote").textContent = $r("rmDocNote").textContent.replace("（載入中…）", "");
            redraw();
          };
          img.src = d.parts.join("");
          d.parts = [];
        }
      } else if (m.t === "view") {
        if (board.doc && m.page === board.doc.page) { board.doc.view = { x: m.x, y: m.y, w: m.w, h: m.h }; redrawSoon(); }
      } else if (m.t === "start") {
        board.strokes[m.stage].push({ id: m.id, color: m.color, size: m.size, pts: [[m.x, m.y]] });
        if (m.stage === board.stage) redrawSoon();
      } else if (m.t === "pt" || m.t === "pts") {
        const st = board.strokes[m.stage].find((x) => x.id === m.id);
        if (st) { st.pts.push(...(m.pts || [[m.x, m.y]])); if (m.stage === board.stage) redrawSoon(); }
      } else if (m.t === "erase") {
        board.strokes[m.stage] = board.strokes[m.stage].filter((x) => !m.ids.includes(x.id));
        if (m.stage === board.stage) redraw();
      } else if (m.t === "clear") {
        board.strokes[m.stage] = [];
        if (m.stage === board.stage) redraw();
      } else if (m.t === "scroll") {
        $r("rmBoard").scrollTop = m.y * board.zoom;
      } else if (m.t === "cam") {
        // 老師的鏡頭（或分享畫面）開／關：關的時候蓋掉最後一個畫面
        $r("rmVid").classList.toggle("camoff", !m.on);
      } else if (m.t === "mic") {
        $r("rmTMic").hidden = !!m.on; // 老師的麥克風關著：畫面角落標示
      }
    }
    // ---- 隨堂練習：老師發的答案卡。正確答案在老師那邊，這裡只有題號和題型；老師公布後才收到答案 ----
    const quiz = { id: null, items: [], answers: {}, state: null, star: true, marks: {}, key: {}, min: false, said: {}, doc: null };
    const qEl = $r("rmQuiz");

    // ---- 題目：學生自己翻考卷。頁面跟老師要（只會給「學生看的考卷」，詳解版老師那邊不會傳），收到的頁記著 ----
    const qv = { open: false, page: 0, zoom: 1, imgs: {}, parts: {}, asked: {}, mark: null, all: false };
    const qvEl = $r("rmQView");
    function qvAsk(p) {
      if (qv.imgs[p] || qv.asked[p]) return;
      if (dcSend({ t: "qpage", page: p })) { qv.asked[p] = 1; setTimeout(() => { if (qv.imgs[p]) return; delete qv.asked[p]; if (qv.open && qv.page === p) qvAsk(p); }, 8000); }   // 8 秒沒收到就再要一次
    }
    function qvShow(page, mark = null) {
      if (!quiz.doc) return;
      qv.open = true; qv.page = Math.max(0, Math.min(quiz.doc.pages - 1, page)); qv.mark = mark;
      qvAt();
      qvAsk(qv.page);
      if (qv.page + 1 < quiz.doc.pages) qvAsk(qv.page + 1);   // 先要下一頁，翻頁不用等
      qvRender();
    }
    function qvClose() { qv.open = false; qvEl.hidden = true; qvBtn(); qvAt(); qvFilter(); }
    // 告訴老師學生現在在看考卷第幾頁（null：在看老師的畫面）
    function qvAt() {
      const p = qv.open && quiz.doc ? qv.page : null;
      if (qvAt.last === p) return;
      if (dcSend({ t: "qat", id: quiz.id, page: p })) qvAt.last = p;
    }
    // 翻考卷時，答案卡只列這一頁的題目（翻頁就跟著換）；按「全部題目」可以看整張
    function qvFilter() {
      const body = qEl.querySelector(".qbody");
      if (!body) return;
      const onPage = qv.open && quiz.doc && !qv.all && quiz.items.some((it) => it.p != null);
      const show = new Set(quiz.items.filter((it) => !onPage || it.p == null || it.p === qv.page).map((it) => it.k));
      body.querySelectorAll(".qitem").forEach((row) => { row.hidden = !show.has(row.dataset.k); });
      body.querySelectorAll(".qsec").forEach((h) => {
        let el = h.nextElementSibling, any = false;
        while (el && !el.classList.contains("qsec")) { if (el.classList.contains("qitem") && !el.hidden) { any = true; break; } el = el.nextElementSibling; }
        h.hidden = !any;
      });
      const hint = body.querySelector(".qhint");
      if (!hint) return;
      const jump = quiz.doc && quiz.items.some((it) => it.p != null);
      if (!quiz.doc) { hint.textContent = "題目在老師的畫面上，看清楚題號再作答喔"; return; }
      if (!jump) { hint.textContent = "按上面「看題目」可以自己翻考卷"; return; }
      if (!qv.open) { hint.innerHTML = `點題號就會翻到那一題`; return; }
      if (qv.all) { hint.innerHTML = `全部題目（${quiz.items.length} 題），點題號就會翻到那一題 <button type="button" data-a="page">只列這一頁</button>`; }
      else {
        const here = quiz.items.filter((it) => it.p === qv.page).length;
        const pages = [...new Set(quiz.items.filter((it) => it.p != null).map((it) => it.p))].sort((a, b) => a - b);
        const next = pages.find((x) => x > qv.page), prev = [...pages].reverse().find((x) => x < qv.page);
        hint.innerHTML = here
          ? `第 ${qv.page + 1} 頁有 ${here} 題${next != null ? ` <button type="button" data-go="${next}">下一個有題目的頁（第 ${next + 1} 頁）</button>` : ""} <button type="button" data-a="all">全部題目</button>`
          : `這一頁沒有要寫的題目${next != null ? ` <button type="button" data-go="${next}">翻到第 ${next + 1} 頁</button>` : prev != null ? ` <button type="button" data-go="${prev}">回到第 ${prev + 1} 頁</button>` : ""} <button type="button" data-a="all">全部題目</button>`;
      }
      hint.querySelectorAll("button").forEach((b) => b.addEventListener("click", () => {
        if (b.dataset.go != null) qvShow(Number(b.dataset.go));
        else { qv.all = b.dataset.a === "all"; qvFilter(); }
      }));
    }
    function qvBtn() { const b = qEl.querySelector(".qsee"); if (b) b.textContent = qv.open ? "看老師畫面" : "看題目"; }
    function qvRender() {
      qvFilter();
      if (!qv.open || !quiz.doc) { qvEl.hidden = true; qvBtn(); return; }
      const n = quiz.doc.pages, src = qv.imgs[qv.page];
      qvEl.hidden = false;
      qvEl.innerHTML = `<div class="qvbar"><b>📄 題目・第 ${qv.page + 1} / ${n} 頁</b>
          <button type="button" data-a="prev"${qv.page ? "" : " disabled"}>‹ 上一頁</button><button type="button" data-a="next"${qv.page + 1 < n ? "" : " disabled"}>下一頁 ›</button>
          <button type="button" data-a="out" aria-label="縮小">－</button><button type="button" data-a="in" aria-label="放大">＋</button>
          <button type="button" data-a="close">看老師畫面</button></div>
        <div class="qvscroll">${src ? `<div class="qvpage" style="width:${Math.round(qv.zoom * 100)}%"><img alt="考卷第 ${qv.page + 1} 頁" src="${src}"></div>` : `<div class="qvmsg">${dc?.readyState === "open" ? "考卷載入中…" : "和老師斷線了，連回來就會出現"}</div>`}</div>`;
      qvEl.querySelectorAll(".qvbar button").forEach((b) => b.addEventListener("click", () => {
        const a = b.dataset.a;
        if (a === "prev") qvShow(qv.page - 1); else if (a === "next") qvShow(qv.page + 1);
        else if (a === "in" || a === "out") { qv.zoom = Math.max(1, Math.min(3, qv.zoom + (a === "in" ? 0.5 : -0.5))); qvRender(); }
        else qvClose();
      }));
      qvBtn();
      const img = qvEl.querySelector("img");
      if (!img) return;
      const place = () => {
        const box = qvEl.querySelector(".qvscroll"), pg = qvEl.querySelector(".qvpage"), W = pg.clientWidth;
        const m = qv.mark && qv.mark.page === qv.page ? qv.mark : null;
        if (!m) return;
        // 位置的單位是「頁寬 = 1」：標出題號，捲到那一題（直書的題目在右邊，所以也橫向捲）
        const tag = document.createElement("div");
        tag.className = "qmark"; tag.textContent = m.n; tag.style.left = `${Math.max(40, m.x * W)}px`; tag.style.top = `${m.y * W}px`;
        pg.appendChild(tag);
        box.scrollTop = Math.max(0, m.y * W - box.clientHeight * 0.2);
        box.scrollLeft = Math.max(0, m.x * W - box.clientWidth * 0.6);
      };
      if (img.complete) place(); else img.addEventListener("load", place, { once: true });
    }
    function onQImg(m) {
      const p = m.page;
      (qv.parts[p] ||= [])[m.i] = m.d;
      if (qv.parts[p].filter((x) => x != null).length !== m.n) return;
      qv.imgs[p] = qv.parts[p].join(""); delete qv.parts[p]; delete qv.asked[p];
      if (qv.open && qv.page === p) qvRender();
    }
    function qvGo(it) {
      if (!quiz.doc) return;
      if (it.p != null) qvShow(it.p, { page: it.p, x: it.x || 0, y: it.y || 0, n: it.n });
      else qvShow(qv.open ? qv.page : 0);
    }
    const STAR_LINES = {
      start: ["老師出題囉！一題一題慢慢寫，我陪你 ✨", "隨堂練習開始！先看清楚題目再作答喔"],
      some: ["寫得很順喔，繼續加油！", "好棒，又寫好一題了 💪", "慢慢來，看清楚題目就對了"],
      all: ["全部都寫好了！檢查一下，再按「寫完了」"],
      right: ["答對了！🎉", "太棒了，答對！"],
      wrong: ["沒關係，等一下老師會講解這題～", "這題再想想，錯了也是在學習喔"],
    };
    const pick = (a) => a[Math.floor(Math.random() * a.length)];
    function starSay(text) {
      if (!quiz.star) return;
      const b = qEl.querySelector(".bub"), img = qEl.querySelector(".qstar img");
      if (!b) return;
      b.textContent = text;
      img.src = "star-talk.png"; img.classList.add("hop");
      clearTimeout(starSay.t); starSay.t = setTimeout(() => { img.src = "star-idle.png"; img.classList.remove("hop"); }, 2200);
    }
    const filled = () => quiz.items.filter((it) => String(quiz.answers[it.k] ?? "").trim()).length;
    function quizLink(on) {
      const f = qEl.querySelector(".qlink");
      if (f) f.textContent = on ? "" : "（和老師斷線了，連回來會接著寫，答案不會不見）";
    }
    function sendAns(k) { dcSend({ t: "ans", id: quiz.id, k, v: quiz.answers[k] ?? "" }); }
    function afterAnswer(k) {
      sendAns(k);
      const n = filled();
      patchQuiz();
      if (n === quiz.items.length) { if (!quiz.said.all) { quiz.said.all = 1; starSay(pick(STAR_LINES.all)); } }
      else if (n % 3 === 0) starSay(pick(STAR_LINES.some));
    }
    function buildQuiz() {
      const locked = quiz.state !== "open";
      let html = `<div class="qhead">${quiz.star ? "" : "📝"}<b>${esc(quiz.title || "隨堂練習")}</b><span class="qprog"></span>${quiz.doc ? `<button type="button" class="qsee">看題目</button>` : ""}<button type="button" class="qmin">收起</button></div>`;
      if (quiz.star) html += `<div class="qstar"><img src="star-idle.png" alt="星星助教"><div class="bub">準備好了嗎？</div></div>`;
      html += `<div class="qbody">`;
      const jump = quiz.doc && quiz.items.some((it) => it.p != null);
      html += `<div class="qhint"></div>`;   // qvFilter 會填
      let sec = null;
      for (const it of quiz.items) {
        if (it.sec !== sec) { sec = it.sec; html += `<div class="qsec">${esc(sec)}</div>`; }
        const v = quiz.answers[it.k] ?? "";
        html += `<div class="qitem" data-k="${esc(it.k)}"><span class="n">${jump && it.p != null ? `<button type="button" title="翻到第 ${esc(it.n)} 題">${esc(it.n)}.</button>` : `${esc(it.n)}.`}</span>`;
        if (it.type === "choice") html += `<span class="opts">${["A", "B", "C", "D", "E"].map((L) => `<button type="button" data-v="${L}" aria-pressed="${v === L}"${locked ? " disabled" : ""}>${L}</button>`).join("")}</span><span style="flex:1"></span>`;
        else html += `<input type="text" value="${esc(v)}" placeholder="${it.type === "manual" ? "寫下你的答案（老師批改）" : "答案"}"${locked ? " disabled" : ""}>`;
        html += `<span class="key"></span><span class="mk"></span></div>`;
      }
      html += `</div><div class="qfoot"><span><span class="qcount"></span><span class="qlink"></span></span><button type="button" class="qdone">寫完了</button></div>`;
      qEl.innerHTML = html;
      qEl.classList.toggle("min", quiz.min);
      qEl.querySelector(".qmin").addEventListener("click", () => { quiz.min = !quiz.min; qEl.classList.toggle("min", quiz.min); qEl.querySelector(".qmin").textContent = quiz.min ? "答案卡" : "收起"; });
      qEl.querySelector(".qsee")?.addEventListener("click", () => (qv.open ? qvClose() : qvShow(qv.page)));
      qEl.querySelectorAll(".qitem").forEach((row) => {
        const k = row.dataset.k;
        row.querySelector(".n button")?.addEventListener("click", () => qvGo(quiz.items.find((it) => it.k === k)));
        row.querySelectorAll(".opts button").forEach((b) => b.addEventListener("click", () => {
          if (quiz.state !== "open") return;
          quiz.answers[k] = quiz.answers[k] === b.dataset.v ? "" : b.dataset.v;
          afterAnswer(k);
        }));
        const inp = row.querySelector("input");
        if (inp) {
          let t = 0;
          inp.addEventListener("input", () => { quiz.answers[k] = inp.value; clearTimeout(t); t = setTimeout(() => sendAns(k), 600); patchQuiz(); });
          inp.addEventListener("change", () => { clearTimeout(t); quiz.answers[k] = inp.value; afterAnswer(k); });
        }
      });
      qEl.querySelector(".qdone").addEventListener("click", () => {
        if (!dcSend({ t: "quizDone", id: quiz.id })) { starSay("現在和老師斷線了，連回來再按一次喔"); return; }
        qEl.querySelector(".qdone").textContent = "已告訴老師 ✓";
        starSay(filled() < quiz.items.length ? "好，已經告訴老師你寫完了（還有題目空著喔）" : "好，已經告訴老師你寫完了！");
      });
      patchQuiz();
      qvFilter();
    }
    // 只更新答案、對錯、進度（不重建：正在打字的格子才不會被打斷）
    function patchQuiz() {
      const locked = quiz.state !== "open";
      qEl.querySelectorAll(".qitem").forEach((row) => {
        const k = row.dataset.k, v = quiz.answers[k] ?? "", mk = quiz.marks[k];
        row.querySelectorAll(".opts button").forEach((b) => { b.setAttribute("aria-pressed", String(v === b.dataset.v)); b.disabled = locked; });
        const inp = row.querySelector("input");
        if (inp) { if (document.activeElement !== inp && inp.value !== v) inp.value = v; inp.disabled = locked; }
        row.classList.toggle("ok", mk === true); row.classList.toggle("no", mk === false);
        row.querySelector(".mk").textContent = mk === true ? "✓" : mk === false ? "✗" : "";
        row.querySelector(".key").textContent = mk === false && quiz.key[k] ? `答案 ${quiz.key[k]}` : "";
      });
      const n = filled();
      qEl.querySelector(".qprog").textContent = `${n}/${quiz.items.length}`;
      qEl.querySelector(".qcount").textContent = quiz.state === "revealed" ? "老師公布答案了" : `已寫 ${n} 題，共 ${quiz.items.length} 題`;
    }
    function onQuiz(m) {
      dcSend({ t: "quizAck", id: m.id, v: ROOM_VER });
      if (m.state === "closed") {
        if (quiz.id === m.id && !qEl.hidden) { starSay("老師收回題目了，辛苦了！"); setTimeout(() => { if (quiz.state === "closed") qEl.hidden = true; }, 2500); }
        qvClose();
        quiz.state = "closed";
        return;
      }
      const fresh = quiz.id !== m.id;
      const prevMarks = quiz.marks, prevState = quiz.state;
      if (fresh) Object.assign(quiz, { id: m.id, answers: {}, said: {}, min: false });
      // 考卷換了（頁數不同）就不能用之前收到的頁
      const docChanged = (quiz.doc?.pages || 0) !== (m.doc?.pages || 0);
      if (fresh || docChanged) Object.assign(qv, { imgs: {}, parts: {}, asked: {}, mark: null, page: 0, all: false });
      if (fresh) qvAt.last = undefined;
      // 老師那邊的答案是準的；這邊斷線時寫的（老師還沒收到）補傳過去
      const mine = quiz.answers;
      quiz.answers = { ...(m.answers || {}) };
      for (const [k, v] of Object.entries(mine)) if (String(v).trim() && quiz.answers[k] !== v) { quiz.answers[k] = v; sendAns(k); }
      const hadJump = quiz.items.some((it) => it.p != null);
      Object.assign(quiz, { items: m.items || [], state: m.state, star: m.star !== false, title: m.title, marks: m.marks || {}, key: m.key || {}, doc: m.doc || null });
      qEl.hidden = false;
      const jumpNow = quiz.items.some((it) => it.p != null);
      if (fresh || docChanged || hadJump !== jumpNow || !qEl.querySelector(".qitem")) buildQuiz(); else patchQuiz();
      // 一發題目就翻到第一題（考卷是後來才準備好的也一樣）
      if (quiz.doc && (fresh || docChanged || (!hadJump && jumpNow))) qvGo(quiz.items[0] || {});
      else if (!quiz.doc) qvClose();
      if (fresh) { starSay(pick(STAR_LINES.start)); return; }
      if (m.state === "revealed" && prevState !== "revealed") {
        const graded = Object.values(quiz.marks), ok = graded.filter((x) => x === true).length;
        starSay(graded.length ? (ok / graded.length >= 0.8 ? `太厲害了！答對 ${ok} 題 🌟` : `答對 ${ok} 題，錯的老師會帶你看，加油！`) : "老師公布答案了，對一下吧！");
        return;
      }
      // 剛對完答案的那一題（立刻對答案模式／老師按了對錯）
      for (const [k, v] of Object.entries(quiz.marks)) if (prevMarks[k] !== v) { starSay(pick(v ? STAR_LINES.right : STAR_LINES.wrong)); break; }
    }

    ch.onmessage = async ({ data }) => {
      if (data.role !== "teacher") return;
      if (data.type === "join") { send({ type: "join" }); status("老師在教室裡，連線中…"); }
      else if (data.type === "offer") {
        closePeer();
        cid = data.cid;
        const my = cid;
        await media;
        const iceList = await ice;
        if (my !== cid) return; // 等的時候老師又重新發起了一次
        pc = new RTCPeerConnection({ iceServers: iceList });
        pc.onicecandidate = (e) => { if (e.candidate) send({ type: "ice", cid: my, candidate: e.candidate.toJSON() }); };
        // 老師的畫面和聲音是分開的兩個 track：放進同一個 MediaStream（以前後到的聲音會把畫面換掉，畫面變黑）
        const remote = new MediaStream();
        pc.ontrack = (e) => {
          const v = $r("rmRemote");
          remote.getTracks().filter((t) => t.kind === e.track.kind).forEach((t) => remote.removeTrack(t));
          remote.addTrack(e.track);
          if (v.srcObject !== remote) v.srcObject = remote;
          v.play().catch(() => {});
          $r("rmVid").hidden = false; $r("rmWait").hidden = true;
        };
        pc.ondatachannel = (e) => {
          dc = e.channel;
          dc.onmessage = (msg) => { let m; try { m = JSON.parse(msg.data); } catch { return; /* 格式不對就略過 */ } if (m.t === "quiz") onQuiz(m); else if (m.t === "qimg") onQImg(m); else if (m.t === "hand") setHand(!!m.up); else onBoard(m); };
          dc.onclose = () => { quizLink(false); $r("rmHand").disabled = true; };
          dc.onopen = () => { quizLink(true); $r("rmHand").disabled = false; sendCam(); sendMic(); qv.asked = {}; qvAt.last = undefined; if (qv.open) qvShow(qv.page, qv.mark); };
        };
        const me = pc;
        pc.onconnectionstatechange = () => {
          if (pc !== me) return;
          const st = me.connectionState;
          status({ connected: "已連線", connecting: "連線中…", disconnected: "連線不穩，等一下…", failed: "連線失敗" }[st] || "");
          // 斷掉超過 6 秒、或失敗了：出現「重新連線」（老師那邊也會自動重連）
          clearTimeout(retryShow);
          if (st === "connected") $r("rmRetry").hidden = true;
          else if (st === "failed") $r("rmRetry").hidden = false;
          else if (st === "disconnected") retryShow = setTimeout(() => { if (pc === me) $r("rmRetry").hidden = false; }, 6000);
        };
        local?.getTracks().forEach((t) => pc.addTrack(t, local));
        await pc.setRemoteDescription(data.sdp);
        for (const c of pending.splice(0)) await pc.addIceCandidate(c).catch(() => {});
        const answer = await pc.createAnswer();
        await pc.setLocalDescription(answer);
        if (my !== cid) return;
        send({ type: "answer", cid: my, sdp: { type: answer.type, sdp: answer.sdp } });
      } else if (data.type === "ice") {
        if (data.cid !== undefined && data.cid !== cid) return; // 舊的那次連線的
        if (pc?.remoteDescription) await pc.addIceCandidate(data.candidate).catch(() => {});
        else pending.push(data.candidate);
      } else if (data.type === "leave") { if (!ended) { closePeer(); status("老師離開教室了"); } }
      else if (data.type === "end" && !ended) {
        ended = true;
        // 老師按了「下課」：關掉教室回首頁，重新讀課表（這堂會變成已下課，重疊的下一堂就能加入）
        closePeer(); status("老師下課了");
        $r("rmWait").innerHTML = `<img src="star-talk.png" alt="" style="width:80px">下課囉，辛苦了！<small>馬上回到首頁</small>`;
        setTimeout(() => { leave(); reload(); }, 2000);
      }
    };
    send({ type: "join", name: user.name });
    status("等老師開始上課");

    // ---- 上課時方便用的：舉手、重新連線、縮小自己的畫面、螢幕不要自己變暗 ----
    function setHand(up) {
      const b = $r("rmHand");
      b.setAttribute("aria-pressed", String(up));
      b.title = up ? "手放下" : "舉手（老師那邊會看到）";
    }
    $r("rmHand").addEventListener("click", (e) => {
      const up = e.currentTarget.getAttribute("aria-pressed") !== "true";
      if (dcSend({ t: "hand", up })) setHand(up);
    });
    $r("rmRetry").addEventListener("click", () => {
      $r("rmRetry").hidden = true;
      status("重新連線中…");
      send({ type: "join", retry: true });
    });
    $r("rmSelf").addEventListener("click", (e) => e.currentTarget.classList.toggle("mini"));
    const sendCam = () => dcSend({ t: "cam", on: !!local?.getVideoTracks().some((t) => t.enabled && t.readyState === "live") });
    const sendMic = () => dcSend({ t: "mic", on: !!local?.getAudioTracks().some((t) => t.enabled && t.readyState === "live") });
    let wake = null;
    const keepAwake = async () => { try { if (document.visibilityState === "visible" && !wake) { wake = await navigator.wakeLock?.request("screen"); wake?.addEventListener("release", () => { wake = null; }); } } catch { /* 不支援就算了 */ } };
    keepAwake();
    // 切到別的 APP 再回來：影片可能被暫停（一片黑）、手機可能把鏡頭收走了，接著播、重新開鏡頭
    async function onVisible() {
      if (document.visibilityState !== "visible" || left) return;
      keepAwake();
      room.querySelectorAll("video").forEach((v) => { if (v.srcObject && v.paused) v.play().catch(() => {}); });
      const old = local?.getVideoTracks()[0];
      if (!old || old.readyState !== "ended") return;
      try {
        const fresh = (await navigator.mediaDevices.getUserMedia({ video: true })).getVideoTracks()[0];
        fresh.enabled = old.enabled;
        local.removeTrack(old); local.addTrack(fresh);
        pc?.getSenders().find((x) => x.track === old || x.track?.kind === "video")?.replaceTrack(fresh);
        $r("rmSelf").srcObject = local;
        sendCam();
      } catch { /* 拿不回鏡頭：至少聲音和板面還在 */ }
    }
    document.addEventListener("visibilitychange", onVisible);

    const toggle = (btn, kind) => {
      const tracks = kind === "video" ? local?.getVideoTracks() : local?.getAudioTracks();
      if (!tracks?.length) return;
      const on = !tracks[0].enabled;
      tracks.forEach((t) => { t.enabled = on; });
      btn.setAttribute("aria-pressed", String(on));
      if (kind === "video") { sendCam(); $r("rmSelf").classList.toggle("off", !on); }
      else sendMic();
    };
    $r("rmCam").addEventListener("click", (e) => toggle(e.currentTarget, "video"));
    $r("rmMic").addEventListener("click", (e) => toggle(e.currentTarget, "audio"));
    let left = false;
    function leave() {
      if (left) return;
      left = true;
      send({ type: "leave" });
      ch.close(); closePeer(); ro.disconnect();
      clearTimeout(retryShow);
      document.removeEventListener("visibilitychange", onVisible);
      wake?.release().catch(() => {}); wake = null;
      local?.getTracks().forEach((t) => t.stop());
      room.remove();
      document.body.style.overflow = "";
      if (window.starUpdated) location.reload();   // 上課中有新版：離開教室後才更新，不打斷上課
    }
    $r("rmLeave").addEventListener("click", leave);
  }

  /* ======================= boot ======================= */
  function render() {
    const root = document.getElementById("starApp");
    if (!root) return;
    const user = store.get(K_USER, null);
    document.body.classList.toggle("st-in", !!user);
    if (!user) return renderAuth(root);
    // 用 Google 登入的學生：還沒確認過年級和學校就先問（第一次登入）
    if (!user.guest && !user.profileOk) return renderOnboarding(root, user);
    renderShell(root, user);
    if (data.key !== user.account && !data.loading) loadData(user);
  }

  function init() {
    const style = document.createElement("style");
    style.textContent = css;
    document.head.append(style);
    // theme.css（和老師端統一的外觀）要排在最後，才蓋得過上面的樣式
    const theme = document.querySelector('link[href="theme.css"]');
    if (theme) document.head.append(theme);
    document.addEventListener("click", () => { const m = document.getElementById("stMenu"); if (m) m.hidden = true; });
    // 切回 APP 時重新讀一次（老師可能剛寄了邀請、排了課）
    window.addEventListener("focus", softReload);
    // APP 開著時每分鐘整個重讀一次（上課中、首頁沒顯示時不打擾）
    setInterval(() => {
      const home = document.getElementById("v-home");
      if (document.visibilityState !== "visible" || (home && home.hidden)) return;
      softReload(); // 第一次登入填資料時、上課中不會重讀
    }, 60e3);
    // 每 15 秒看一下課表有沒有變（老師取消、新增課程），有變馬上更新
    setInterval(() => {
      const home = document.getElementById("v-home");
      if (document.visibilityState !== "visible" || (home && home.hidden)) return;
      checkClasses();
    }, 15e3);
    // 從星星助教回到首頁時，重新整理作業完成狀況
    const home = document.getElementById("v-home");
    if (home) new MutationObserver(() => { if (!home.hidden) render(); }).observe(home, { attributes: true, attributeFilter: ["hidden"] });
    render();
  }

  if ("serviceWorker" in navigator && (location.protocol === "https:" || location.hostname === "localhost" || location.hostname === "127.0.0.1")) {
    // 自動更新：裝在手機上的 APP 常常放在背景好幾天不會重新整理，改版後上課功能會和老師對不上。
    // 每次切回 APP 就檢查有沒有新版；有新版時，停在首頁才直接重新整理（上課、問問題、和星星聊天時不打斷，回到首頁再更新）
    const hadController = !!navigator.serviceWorker.controller;
    const idle = () => { const h = document.getElementById("v-home"); return !!h && !h.hidden && !document.querySelector(".st-room,.st-qroom"); };
    navigator.serviceWorker.register("sw.js").then((reg) => {
      document.addEventListener("visibilitychange", () => {
        if (document.visibilityState !== "visible") return;
        if (window.starUpdated && idle()) location.reload(); else reg.update().catch(() => {});
      });
    }).catch(() => { /* 本機預覽失敗不影響使用 */ });
    navigator.serviceWorker.addEventListener("controllerchange", () => {
      if (!hadController) return;   // 第一次安裝，不是改版
      window.starUpdated = true;
      if (idle()) location.reload();
    });
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
  else init();
})();
