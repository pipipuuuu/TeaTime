// 星星助教 APP 的學生端外框：登入／註冊／訪客、上方導覽列、個人檔案，以及三個頁面：
//   首頁：問候、下一堂課（加入視訊）、尚未完成的作業、隨時問星星助教
//   學習分析：成績、完成率、要再練習的觀念、作業與發問紀錄
//   行事曆：月曆、連接 Google 日曆、上課提醒
//
// 資料都透過 MCP 拿（和 TeaTime 老師端、家長頁用同一組 server，見 backend-py/mcp_servers/）：
//   calendar/list_classes            → 首頁下一堂課、行事曆、上課提醒（所有老師的課）
//   records/get_student_performance  → 學習分析
//   records/list_my_invites、answer_invite → 信箱：老師的課程邀請
//   records/list_my_teachers         → 我的老師（一個學生可以有好幾位家教）
//   records/record_attempt           → 作業交卷後把分數寫回去，老師端看得到
// 每次呼叫都在 _meta 帶「我是誰」（學生帳號），server 只回這位學生自己的資料。
// 帳號之後改接 Google 登入；現在先存在這台裝置的瀏覽器裡（示範用）。
// 連不到 TeaTime 後端時（例如 APP 單獨部署），訪客會看到示範資料。
// 作業和發問紀錄讀的是星星助教本身存的資料（tutor2.assignments／tutor2.submissions／tutor2.asks）。
(function () {
  "use strict";
  if (new URLSearchParams(location.search).get("mode") === "teacher") return;

  // 訪客 = 後端示範資料裡的林小明（帳號 xiaoming，見 backend-py/mcp_servers/seed.py）
  const GUEST = { id: "guest", name: "林小明", grade: "國一", school: "輔大附中", account: "xiaoming", guest: true };
  // 連不到後端時給訪客看的示範資料（課程 id 和後端一樣，視訊才會進到同一間教室）
  const at = (days, h, m = 0) => { const d = new Date(); d.setDate(d.getDate() + days); d.setHours(h, m, 0, 0); return d; };
  const OFFLINE_DEMO = {
    classes: [
      { id: "c01", teacherName: "王老師", subject: "數學", title: "分數的運算（續）", start: at(0, 19), minutes: 90, mode: "online" },
      { id: "c07", teacherName: "陳老師", subject: "英文", title: "Unit 3 現在進行式", start: at(2, 20), minutes: 60, mode: "online" },
      { id: "c06", teacherName: "王老師", subject: "國文", title: "夏夜 修辭複習", start: at(6, 19), minutes: 60, mode: "online" },
    ],
    perf: { average: 77, trend: "up", weak: ["負數乘法", "括號"], history: [["整數的運算", 60], ["整數的運算", 72], ["Unit 2 be 動詞", 85], ["分數的運算", 80], ["夏夜", 90]] },
    teachers: [{ teacherName: "王老師", subjects: ["數學", "國文"] }, { teacherName: "陳老師", subjects: ["英文"] }],
  };
  const SUBJECT_COLOR = { 數學: "#3b5bdb", 國文: "#e5484d", 社會: "#2f9e5b", 英文: "#b7791f" };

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
  function fmtWhen(d) {
    const today = new Date(); today.setHours(0, 0, 0, 0);
    const diff = Math.round((new Date(d).setHours(0, 0, 0, 0) - today) / 86400e3);
    const day = diff === 0 ? "今天" : diff === 1 ? "明天" : diff === 2 ? "後天" : `${d.getMonth() + 1}/${d.getDate()}`;
    return `${day} ${hhmm(d)}`;
  }
  const greeting = () => { const h = new Date().getHours(); return h >= 5 && h < 11 ? "早安" : h >= 11 && h < 18 ? "午安" : "晚安"; };
  async function hash(text) {
    const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
    return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
  }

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
    start: new Date(c.start), minutes: Math.round((new Date(c.end) - new Date(c.start)) / 60e3) });
  const toPerf = (p) => p.average == null ? null : {
    average: p.average, trend: p.trend, weak: p.weakTopics.map((w) => w.topic), history: p.history.map((h) => [h.unit, h.score]) };

  async function loadData(user) {
    const key = user.account;
    data = { ...data, key, loading: true };
    window.starStudentId = null; // 換帳號時先清掉，讀到成效後再設定（作業只顯示發給自己的）
    const [cal, perf, inv, tea] = await Promise.allSettled([
      mcp(user, "calendar", "list_classes", {
        date_from: new Date(Date.now() - 31 * 86400e3).toISOString(), date_to: new Date(Date.now() + 62 * 86400e3).toISOString() }),
      mcp(user, "records", "get_student_performance"),
      mcp(user, "records", "list_my_invites"),
      mcp(user, "records", "list_my_teachers"),
    ]);
    if (data.key !== key) return; // 等待中換了帳號
    // 老師發布作業時會記學生 ID；index.html 的作業畫面也用這個篩選
    window.starStudentId = perf.status === "fulfilled" ? perf.value.student_id || null : null;
    const online = inv.status === "fulfilled";
    const demo = !online && user.guest ? OFFLINE_DEMO : null;
    data = {
      key, loading: false, online,
      classes: cal.status === "fulfilled" ? cal.value.classes.map(toClass) : demo?.classes || [],
      perf: perf.status === "fulfilled" ? toPerf(perf.value) : demo?.perf || null,
      invites: online ? inv.value.invites : [],
      teachers: tea.status === "fulfilled" ? tea.value.teachers : demo?.teachers || [],
    };
    render();
  }
  const reload = () => { data.key = null; render(); };
  const myClasses = () => [...data.classes].sort((a, b) => a.start - b.start);

  // 作業交卷時（index.html 的 submitHomework 會發這個事件），把分數和錯的觀念寫回 records server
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
  #starApp{width:min(920px,100%)}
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
  .st-guest{border-top:1px solid var(--line);padding-top:14px;display:grid;gap:8px;text-align:center}
  .st-guest small{color:var(--muted);font-size:13px;text-align:center}
  .st-nav{position:sticky;top:0;z-index:15;display:flex;align-items:center;justify-content:space-between;gap:8px;margin:0 -16px 18px;padding:10px 16px;background:rgba(233,230,220,.92);backdrop-filter:blur(8px);border-bottom:1px solid var(--line)}
  .st-tabs{display:flex;gap:4px;overflow-x:auto}
  .st-tabs button{border:0;background:none;padding:8px 14px;border-radius:999px;font-weight:700;white-space:nowrap;color:var(--muted)}
  .st-tabs button[aria-current="page"]{background:var(--ink);color:#fff}
  .st-right{display:flex;align-items:center;gap:8px;flex:none}
  .st-mail{position:relative;width:40px;height:40px;padding:0;border-radius:50%;display:grid;place-items:center;background:var(--panel)}
  .st-mail svg{width:20px;height:20px}
  .st-mail[aria-current="page"]{background:var(--ink);color:#fff;border-color:var(--ink)}
  .st-mail .badge{position:absolute;top:-4px;right:-4px;min-width:18px;height:18px;border-radius:999px;background:var(--accent);color:#fff;font:800 11px/18px var(--font-round);padding:0 5px}
  .st-invite-note{display:flex;align-items:center;gap:12px;text-align:left;border-radius:18px;padding:14px 16px;background:#e5ebff;border-color:#b5c3f5;color:#2f46a8}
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
  .st-stat .big-num{font:900 32px var(--font-round);line-height:1.1}
  .st-stat .sub{color:var(--muted);font-size:13px}
  .st-bar{height:10px;border-radius:999px;background:var(--soft);border:1px solid var(--line);overflow:hidden}
  .st-bar span{display:block;height:100%;background:var(--green);border-radius:999px}
  .st-tags{display:flex;flex-wrap:wrap;gap:6px}
  .st-chart{display:grid;gap:8px}
  .st-chart .r{display:grid;grid-template-columns:7em 1fr 2.5em;gap:8px;align-items:center;font-size:13px}
  .st-chart .r .n{color:var(--muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
  .st-chart .r .v{text-align:right;font-weight:800;font-variant-numeric:tabular-nums}
  .st-cal-head{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap}
  .st-cal-head .nav{display:flex;align-items:center;gap:6px}
  .st-cal-head .nav button{padding:4px 10px}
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
  .st-room .page canvas{position:absolute;inset:0;width:100%;height:100%;pointer-events:none}
  .st-room .vid{position:relative;width:100%;height:100%}
  .st-room .vid canvas{position:absolute;inset:0;width:100%;height:100%;pointer-events:none}
  .st-room .vid.tile{position:absolute;left:22px;bottom:22px;width:min(32vw,200px);height:auto;aspect-ratio:4/3;z-index:2}
  .st-room .vid.tile video.remote{object-fit:cover;border:2px solid rgba(255,255,255,.3);border-radius:12px}
  .st-room .vid.tile canvas{display:none}
  .st-room .self{position:absolute;right:22px;bottom:22px;width:min(32vw,200px);aspect-ratio:4/3;border-radius:12px;background:#000;object-fit:cover;border:2px solid rgba(255,255,255,.3)}
  .st-room footer{display:flex;justify-content:center;gap:12px;padding:12px;border-top:1px solid rgba(255,255,255,.12)}
  .st-room footer button{background:rgba(255,255,255,.12);border-color:transparent;color:#fff;min-width:84px}
  .st-room footer button[aria-pressed="true"]{background:var(--blue)}
  .st-room footer .icon{width:52px;min-width:0;height:52px;padding:0;border-radius:50%;display:grid;place-items:center}
  .st-room footer .icon svg{width:22px;height:22px}
  .st-room footer .icon[aria-pressed="true"] .off,.st-room footer .icon[aria-pressed="false"] .on{display:none}
  .st-room footer .leave{background:var(--accent)}
  `;

  /* ======================= auth ======================= */
  const ICON = (paths) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths}</svg>`;
  const CAM_ON_SVG = ICON('<path d="m16 13 5.2 3.5a.5.5 0 0 0 .8-.4V7.9a.5.5 0 0 0-.8-.4L16 10.5"/><rect x="2" y="6" width="14" height="12" rx="2"/>');
  const CAM_OFF_SVG = ICON('<path d="M10.7 6H14a2 2 0 0 1 2 2v2.5l5.2-3.1a.5.5 0 0 1 .8.5v8.2"/><path d="M16 16a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h2"/><path d="m2 2 20 20"/>');
  const MIC_ON_SVG = ICON('<path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3Z"/><path d="M19 10v2a7 7 0 0 1-14 0v-2"/><path d="M12 19v3"/>');
  const MIC_OFF_SVG = ICON('<path d="m2 2 20 20"/><path d="M18.9 13.2A7 7 0 0 0 19 12v-2"/><path d="M5 10v2a7 7 0 0 0 12 5"/><path d="M15 9.3V5a3 3 0 0 0-5.7-1.3"/><path d="M9 9v3a3 3 0 0 0 5.1 2.1"/><path d="M12 19v3"/>');
  const STAR_SVG = '<svg viewBox="0 0 48 48" fill="currentColor" aria-hidden="true"><path d="M24 5l5.9 12 13.2 1.9-9.6 9.3 2.3 13.1L24 35.1l-11.8 6.2 2.3-13.1-9.6-9.3L18.1 17z"/></svg>';

  // 登入只用 Google：選好 Gmail 帳號就登入，第一次登入自動建帳號，不用另外註冊或設密碼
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
            <button type="button" id="stGuest">以訪客身分進入（林小明）</button>
          </div>
        </div>
      </div>`;

    mountGoogleButton(root.querySelector("#stGoogleBtn"), root.querySelector("#stGoogleErr"));
    root.querySelector("#stGuest").addEventListener("click", () => signIn(GUEST));
  }

  /* ---- 用 Google 登入：選好 Gmail 帳號，後端驗證後回傳學生資料和登入憑證 ---- */
  async function googleLoginClientId() {
    const fromConfig = (window.TUTOR_CONFIG || {}).googleClientId;
    if (fromConfig) return fromConfig;
    const res = await fetch("/api/auth/config").catch(() => null);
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
        showErr("連不到 TeaTime 後端，3 秒後自動重試…");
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

  function signIn(user) { store.set(K_USER, user); page = "home"; data.key = null; render(); }
  function signOut() { store.del(K_USER); data.key = null; render(); }

  /* ======================= shell: nav + profile ======================= */
  const PAGES = [["home", "首頁"], ["stats", "學習分析"], ["calendar", "行事曆"]];
  const MAIL_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2" y="4" width="20" height="16" rx="2"/><path d="m22 7-10 6L2 7"/></svg>';

  /* ---- 信箱：老師的課程邀請（records server） ---- */
  const invitesFor = () => data.invites;
  async function answerInvite(user, id, accept) {
    try { await mcp(user, "records", "answer_invite", { invite_id: id, accept }); }
    catch (e) { note = "沒有送出：" + e.message; }
    reload();
  }
  let page = "home";
  let month = new Date(); month.setDate(1);
  let picked = new Date();
  let note = "";

  function renderShell(root, user) {
    const pendingCount = invitesFor().filter((i) => i.status === "pending").length;
    root.innerHTML = `
      <nav class="st-nav" aria-label="星星助教">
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
    root.querySelector("#stMail").addEventListener("click", () => { page = "inbox"; render(); window.scrollTo(0, 0); });

    const body = root.querySelector("#stPage");
    ({ home: renderHome, stats: renderStats, calendar: renderCalendar, inbox: renderInbox })[page](body, user);
  }

  /* ======================= page 1: home ======================= */
  function renderHome(body, user) {
    const now = new Date();
    const next = myClasses().find((c) => endOf(c) > now);
    const joinable = next && next.mode === "online" && sameDay(next.start, now);
    const todo = homework().filter((h) => h.state === "todo" || h.state === "review");
    const first = user.name.length > 2 ? user.name.slice(-2) : user.name;
    const newInvites = invitesFor().filter((i) => i.status === "pending");

    body.innerHTML = `
      <div class="st-hello"><h2>${greeting()}，${esc(first)}！</h2></div>
      ${newInvites.length ? `
        <button type="button" class="st-invite-note" id="stOpenInbox">${MAIL_SVG}
          <span><b>${esc(newInvites[0].teacherName)}邀請你加入課程</b><small>${newInvites.length > 1 ? `還有 ${newInvites.length - 1} 封邀請・` : ""}打開信箱看看</small></span></button>` : ""}

      <section class="card">
        <h3>下一堂課</h3>
        ${next ? `
          <div class="st-next">
            <div>
              <div class="when">${fmtWhen(next.start)}–${hhmm(endOf(next))}</div>
              <div class="sub">${esc(next.teacherName || "")} ${esc(next.subject)}・${esc(next.title)}・${next.mode === "online" ? "線上" : "實體"}</div>
            </div>
            ${next.mode === "online" ? `<button type="button" class="primary" id="stJoin"${joinable ? "" : " disabled"}>加入視訊</button>` : ""}
          </div>
          ${next.mode === "online" && !joinable ? `<div class="hint">上課當天就可以加入視訊</div>` : ""}`
          : `<div class="hint">最近沒有排課，好好休息～</div>`}
      </section>

      <section class="card">
        <h3>我的老師</h3>
        ${data.teachers.length ? `<ul class="st-list">${data.teachers.map((t) => `
          <li><span><span class="t">${esc(t.teacherName)}</span><span class="m">${t.subjects.map(esc).join("、")}</span></span></li>`).join("")}</ul>`
          : `<div class="hint">還沒有加入老師的課程。老師寄邀請給你之後，打開右上角的信箱按「接受」就可以了。</div>`}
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
      </div>`;

    body.querySelector("#stJoin")?.addEventListener("click", () => openClassroom(next, user));
    body.querySelector("#stOpenInbox")?.addEventListener("click", () => { page = "inbox"; render(); window.scrollTo(0, 0); });
    body.querySelectorAll("[data-hw]").forEach((b) => b.addEventListener("click", () => window.tutorOpenHomework?.(b.dataset.hw)));
    body.querySelector("#stAsk").addEventListener("click", () => { if (!window.tutorOpenAsk?.()) body.querySelector("#stAskHint").hidden = false; });
  }

  /* ======================= inbox ======================= */
  function renderInbox(body, user) {
    const list = invitesFor();
    const fmtDate = (iso) => { const d = new Date(iso); return `${d.getMonth() + 1}/${d.getDate()} ${hhmm(d)}`; };
    body.innerHTML = `
      <div class="st-hello"><h2>信箱</h2></div>
      ${list.length ? list.map((i) => `
        <section class="card st-letter${i.status === "pending" ? " new" : ""}">
          <div class="from">${MAIL_SVG}<span>${esc(i.teacherName)}</span><span class="when">${fmtDate(i.createdAt)}</span></div>
          <h3>嗨～我是${esc(i.teacherName)}！請加入我的課程</h3>
          <p>${esc(i.studentName)}你好！${i.subjects?.length ? `我們要一起上${esc(i.subjects.join("、"))}，` : ""}加入後就可以在星星助教看到上課時間、寫我出的作業，上課時按「加入視訊」就能上課。</p>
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
  function renderStats(body, user) {
    const perf = data.perf;
    const hw = homework();
    const counted = hw.filter((h) => h.state !== "upcoming");
    const done = counted.filter((h) => h.state === "done").length;
    const pct = counted.length ? Math.round(done / counted.length * 100) : 0;
    const trend = { up: "進步中 ↗", down: "要加油 ↘", flat: "持平 →" }[perf?.trend] || "";
    const asks = store.get("tutor2.asks", []).flatMap((s) => s.messages.filter((m) => m.role === "student").map((m) => ({ text: m.text, at: s.startedAt }))).reverse().slice(0, 5);
    const color = (s) => s >= 85 ? "var(--green)" : s >= 70 ? "var(--amber)" : "var(--accent)";

    body.innerHTML = `
      <div class="st-hello"><h2>學習分析</h2></div>
      <div class="st-grid">
        <section class="card st-stat">
          <h3>平均分數</h3>
          ${perf ? `<div class="big-num">${perf.average} <span class="sub">分・${trend}</span></div>
            <div class="sub">最近 ${perf.history.length} 次作業</div>` : `<div class="sub">還沒有成績紀錄</div>`}
        </section>
        <section class="card st-stat">
          <h3>作業完成率</h3>
          <div class="big-num">${pct}%</div>
          <div class="st-bar"><span style="width:${pct}%"></span></div>
          <div class="sub">${counted.length ? `完成 ${done} / ${counted.length} 份` : "老師還沒有指派作業"}</div>
        </section>
        <section class="card st-stat">
          <h3>要再練習</h3>
          ${perf?.weak?.length ? `<div class="st-tags">${perf.weak.map((w) => `<span class="chip low">${esc(w)}</span>`).join("")}</div>
            <div class="sub">星星助教會陪你複習這些觀念</div>` : `<div class="sub">目前沒有需要加強的觀念</div>`}
        </section>
      </div>

      <section class="card">
        <h3>成績紀錄</h3>
        ${perf ? `<div class="st-chart">${perf.history.map(([unit, s]) => `
          <div class="r"><span class="n">${esc(unit)}</span><div class="st-bar"><span style="width:${s}%;background:${color(s)}"></span></div><span class="v">${s}</span></div>`).join("")}</div>`
          : `<div class="hint">寫完第一份作業就會出現喔！</div>`}
      </section>

      <section class="card">
        <h3>作業紀錄</h3>
        ${hw.length ? `<ul class="st-list">${hw.map(({ a, sub, state }) => {
          const [label, cls] = STATE_LABEL[state];
          return `<li><span><span class="t">${esc(a.subject)}｜${esc(a.title)}</span>
            <span class="m">${state === "upcoming" ? `${fmtWhen(new Date(a.start))} 開放` : `${fmtWhen(new Date(a.end))} 截止`}${sub ? `・答對 ${sub.score} / ${sub.results.length} 題` : ""}</span></span>
            <span class="chip ${cls}">${label}</span></li>`;
        }).join("")}</ul>` : `<div class="hint">老師還沒有指派作業</div>`}
      </section>

      <section class="card">
        <h3>最近問星星助教的問題</h3>
        ${asks.length ? `<ul class="st-list">${asks.map((q) => `<li><span><span class="t">${esc(q.text)}</span><span class="m">${fmtWhen(new Date(q.at))}</span></span></li>`).join("")}</ul>`
          : `<div class="hint">還沒有問過問題</div>`}
      </section>
      <div class="hint" style="text-align:center">${data.online ? "成績來自 MCP records server，老師端看到的是同一份" : "連不到 TeaTime 後端，目前顯示示範資料"}</div>`;
  }

  /* ---- Google 日曆：學生用自己的 Google 帳號授權，程式把課表寫進他的日曆 ---- */
  // 用戶端 ID 填在 config.js 的 googleClientId（申請步驟見 README「Google 日曆」）
  const GCAL_SCOPE = "https://www.googleapis.com/auth/calendar.events";
  const GCAL_API = "https://www.googleapis.com/calendar/v3/calendars/primary/events";
  const gcalClientId = () => (window.TUTOR_CONFIG || {}).googleClientId || "";
  let gcalToken = null; // { value, exp }：只放在記憶體，大約一小時後失效，不存進 localStorage
  let gcalBusy = false;

  function loadGis() {
    if (window.google?.accounts?.oauth2) return Promise.resolve();
    return new Promise((resolve, reject) => {
      const s = document.createElement("script");
      s.src = "https://accounts.google.com/gsi/client";
      s.onload = resolve;
      s.onerror = () => reject(new Error("載入 Google 登入元件失敗，請確認網路連線。"));
      document.head.append(s);
    });
  }

  async function gcalAuth(firstTime) {
    if (gcalToken && gcalToken.exp > Date.now()) return gcalToken.value;
    await loadGis();
    return new Promise((resolve, reject) => {
      const client = window.google.accounts.oauth2.initTokenClient({
        client_id: gcalClientId(),
        scope: GCAL_SCOPE,
        callback: (r) => {
          if (r.error) return reject(new Error(r.error === "access_denied" ? "你沒有同意存取 Google 日曆。" : "Google 授權失敗：" + r.error));
          if (!window.google.accounts.oauth2.hasGrantedAllScopes(r, GCAL_SCOPE)) return reject(new Error("需要勾選「查看及編輯日曆中的活動」才能同步。"));
          gcalToken = { value: r.access_token, exp: Date.now() + (Number(r.expires_in) - 60) * 1000 };
          resolve(gcalToken.value);
        },
        error_callback: (e) => reject(new Error(e.type === "popup_closed" ? "授權視窗被關掉了，請再按一次。" : e.type === "popup_failed_to_open" ? "授權視窗被瀏覽器擋住了，請允許這個網站開啟彈出式視窗。" : "Google 授權失敗。")),
      });
      client.requestAccessToken({ prompt: firstTime ? "consent" : "" });
    });
  }

  // 每堂課用固定的活動 ID，重複同步只會更新，不會在日曆裡多出一份
  // （Google 日曆的 ID 只能用 0-9 和 a-v，SHA-256 的十六進位剛好符合）
  const gcalEventId = async (user, c) => "teatime" + (await hash(user.id + ":" + c.id)).slice(0, 32);

  function gcalEvent(c) {
    return {
      summary: `${c.subject}・${c.title}`,
      description: `TeaTime 星星助教同步的課程（${c.mode === "online" ? "線上課，時間到了在星星助教按「加入視訊」" : "實體課"}）`,
      location: c.mode === "online" ? "線上（星星助教）" : "教室",
      start: { dateTime: c.start.toISOString() },
      end: { dateTime: endOf(c).toISOString() },
      status: "confirmed",
      reminders: { useDefault: false, overrides: [{ method: "popup", minutes: REMIND_BEFORE_MIN }] },
    };
  }

  async function gcalSync(user, classes) {
    const key = "tutor2.gcal." + user.id;
    const token = await gcalAuth(!store.get(key, null));
    const headers = { Authorization: "Bearer " + token, "Content-Type": "application/json" };
    const upcoming = classes.filter((c) => endOf(c) > new Date());
    for (const c of upcoming) {
      const id = await gcalEventId(user, c), body = gcalEvent(c);
      let res = await fetch(`${GCAL_API}/${id}`, { method: "PUT", headers, body: JSON.stringify(body) });
      if (res.status === 404) res = await fetch(GCAL_API, { method: "POST", headers, body: JSON.stringify({ id, ...body }) });
      if (res.status === 401) { gcalToken = null; throw new Error("Google 授權過期了，請再按一次同步。"); }
      if (!res.ok) {
        const err = await res.json().catch(() => null);
        throw new Error("寫入 Google 日曆失敗：" + (err?.error?.message || res.status));
      }
    }
    store.set(key, { at: Date.now(), count: upcoming.length });
    return upcoming.length;
  }

  /* ======================= page 3: calendar ======================= */
  function renderCalendar(body, user) {
    const classes = myClasses();
    const canNotify = "Notification" in window;
    const granted = canNotify && Notification.permission === "granted";
    const next = classes.find((c) => endOf(c) > new Date());
    const synced = store.get("tutor2.gcal." + user.id, null);

    body.innerHTML = `
      <div class="st-hello"><h2>行事曆</h2></div>
      <section class="card">
        <div class="st-cal-head">
          <div class="nav">
            <button type="button" id="stPrev" aria-label="上個月">‹</button>
            <b>${month.getFullYear()} 年 ${month.getMonth() + 1} 月</b>
            <button type="button" id="stNext" aria-label="下個月">›</button>
          </div>
          <button type="button" id="stToday" style="font-size:13px;padding:4px 12px">回到今天</button>
        </div>
        <div class="st-cal">${calendarCells(classes)}</div>
        <div style="display:grid;gap:8px">${dayList(classes, user)}</div>
        <div class="st-actions">
          <button type="button" id="stGoogle"${gcalBusy ? " disabled" : ""}>${gcalBusy ? "同步中…" : synced ? "✓ 已同步 Google 日曆（重新同步）" : "連接 Google 日曆"}</button>
          ${canNotify ? `<button type="button" id="stNotify">${granted ? `✓ 上課前 ${REMIND_BEFORE_MIN} 分鐘會提醒你` : "開啟上課提醒"}</button>` : ""}
        </div>
        ${note ? `<div class="st-note">${esc(note)}</div>` : ""}
      </section>
      <div class="hint" style="text-align:center">${data.online ? "課表來自 MCP calendar server，和老師的行事曆同一份（所有老師的課都在這裡）" : "連不到 TeaTime 後端，目前顯示示範課表"}</div>`;

    body.querySelector("#stPrev").addEventListener("click", () => { month = new Date(month.getFullYear(), month.getMonth() - 1, 1); render(); });
    body.querySelector("#stNext").addEventListener("click", () => { month = new Date(month.getFullYear(), month.getMonth() + 1, 1); render(); });
    body.querySelector("#stToday").addEventListener("click", () => { month = new Date(); month.setDate(1); picked = new Date(); render(); });
    body.querySelectorAll(".st-cal button[data-day]").forEach((b) => b.addEventListener("click", () => { picked = new Date(+b.dataset.day); render(); }));
    body.querySelectorAll("[data-join]").forEach((b) => b.addEventListener("click", () => openClassroom(classes.find((c) => c.id === b.dataset.join), user)));
    body.querySelector("#stGoogle").addEventListener("click", async () => {
      if (!gcalClientId()) { note = "還沒設定 Google 用戶端 ID：請在 config.js 填入 googleClientId，設定步驟見 README 的「Google 日曆」。"; return render(); }
      gcalBusy = true; note = ""; render();
      try {
        const n = await gcalSync(user, classes);
        note = n ? `已把接下來的 ${n} 堂課加進你的 Google 日曆，上課前 ${REMIND_BEFORE_MIN} 分鐘 Google 也會提醒你。課表有變動時，再按一次就會更新。` : "目前沒有接下來的課，不需要同步。";
      } catch (e) { note = e.message; }
      gcalBusy = false; render();
    });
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
      const cls = [d.getMonth() !== month.getMonth() && "out", sameDay(d, today) && "today", sameDay(d, picked) && "sel"].filter(Boolean).join(" ");
      html += `<button type="button" class="${cls}" data-day="${d.getTime()}" aria-label="${d.getMonth() + 1} 月 ${d.getDate()} 日${list.length ? `，${list.length} 堂課` : ""}">${d.getDate()}
        <span class="dots">${list.map((c) => `<i style="background:${SUBJECT_COLOR[c.subject] || "#888"}"></i>`).join("")}</span></button>`;
    }
    return html;
  }

  function dayList(classes) {
    const now = new Date();
    const list = classes.filter((c) => sameDay(c.start, picked));
    const label = `${picked.getMonth() + 1}/${picked.getDate()}`;
    if (!list.length) return `<div class="hint">${label} 沒有課</div>`;
    return list.map((c) => {
      const joinable = c.mode === "online" && sameDay(c.start, now) && endOf(c) > now;
      return `<div class="st-class"><span class="bar" style="background:${SUBJECT_COLOR[c.subject] || "#888"}"></span>
        <span style="flex:1"><span class="t">${esc(c.subject)}・${esc(c.title)}</span>
        <span class="m">${label} ${hhmm(c.start)}–${hhmm(endOf(c))}・${c.mode === "online" ? "線上" : "實體"}</span></span>
        ${joinable ? `<button type="button" class="primary" data-join="${c.id}" style="font-size:13px;padding:6px 12px">加入視訊</button>` : ""}</div>`;
    }).join("");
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
  // 連線訊號（offer／answer／ICE）目前用 BroadcastChannel 傳，所以老師和學生要在同一台電腦、同一個瀏覽器開兩個視窗；
  // 之後換成 Cloudflare Worker 之類的伺服器轉送，就能跨裝置上課。
  function openClassroom(cls, user) {
    if (!cls) return;
    const room = document.createElement("div");
    room.className = "st-room";
    room.innerHTML = `
      <header><span class="live">上課</span><b>${esc(cls.subject)}・${esc(cls.title)}</b><span id="rmStatus" style="margin-left:auto;opacity:.75">連線中…</span></header>
      <div class="stage">
        <div class="wait" id="rmWait"><img src="star-idle.png" alt="" style="width:80px">等老師開始上課…<small>老師在 TeaTime 按「上課」後，就會自動連上</small></div>
        <div class="board" id="rmBoard" hidden><div class="page" id="rmPage"><h3 id="rmTitle"></h3><pre id="rmText"></pre><canvas id="rmInk"></canvas></div></div>
        <div class="vid" id="rmVid" hidden><video class="remote" id="rmRemote" autoplay playsinline></video><canvas id="rmScreenInk"></canvas></div>
        <video class="self" id="rmSelf" autoplay playsinline muted></video>
      </div>
      <footer>
        <button type="button" class="icon" id="rmCam" aria-pressed="true" aria-label="鏡頭" title="鏡頭"><span class="on">${CAM_ON_SVG}</span><span class="off">${CAM_OFF_SVG}</span></button>
        <button type="button" class="icon" id="rmMic" aria-pressed="false" aria-label="麥克風" title="麥克風"><span class="on">${MIC_ON_SVG}</span><span class="off">${MIC_OFF_SVG}</span></button>
        <button type="button" class="leave" id="rmLeave">離開</button>
      </footer>`;
    document.body.append(room);
    document.body.style.overflow = "hidden";
    const $r = (id) => room.querySelector("#" + id);
    const status = (t) => { $r("rmStatus").textContent = t; };

    const ch = new BroadcastChannel("teatime-class-" + cls.id);
    let pc = null, local = null, pending = [];
    const send = (m) => ch.postMessage({ ...m, role: "student" });

    const media = navigator.mediaDevices?.getUserMedia({ video: true, audio: true })
      .catch(() => navigator.mediaDevices.getUserMedia({ video: true }).catch(() => null))
      .then((s) => {
        local = s;
        if (s) { $r("rmSelf").srcObject = s; s.getAudioTracks().forEach((t) => { t.enabled = false; }); }
        else { $r("rmSelf").hidden = true; $r("rmCam").disabled = true; $r("rmMic").disabled = true; }
        return s;
      }) || Promise.resolve(null);

    function closePeer() {
      pc?.close(); pc = null; pending = [];
      $r("rmVid").hidden = true; $r("rmBoard").hidden = true; $r("rmWait").hidden = false;
      board.stage = null;
    }

    // ---- 老師的板面：教材（和老師一樣用 720px 寬排版再縮放）、分享的畫面，加上老師的筆跡 ----
    const PAGE_W = 720;
    const board = { stage: null, strokes: { material: [], screen: [] }, zoom: 1 };
    function drawStroke(ctx, st, map) {
      if (!st.pts.length) return;
      ctx.strokeStyle = st.color; ctx.lineWidth = st.size; ctx.lineCap = "round"; ctx.lineJoin = "round";
      ctx.beginPath();
      st.pts.forEach(([x, y], i) => { const [px, py] = map(x, y); i ? ctx.lineTo(px, py) : ctx.moveTo(px, py); });
      if (st.pts.length === 1) { const [px, py] = map(...st.pts[0]); ctx.lineTo(px + 0.1, py); }
      ctx.stroke();
    }
    function redraw() {
      if (board.stage === "material") {
        const c = $r("rmInk"), page = $r("rmPage");
        c.width = PAGE_W; c.height = page.offsetHeight;
        const ctx = c.getContext("2d");
        board.strokes.material.forEach((st) => drawStroke(ctx, st, (x, y) => [x, y]));
      } else if (board.stage === "screen") {
        const c = $r("rmScreenInk"), v = $r("rmRemote");
        c.width = c.clientWidth; c.height = c.clientHeight;
        const vw = v.videoWidth || c.width, vh = v.videoHeight || c.height, k = Math.min(c.width / vw, c.height / vh);
        const box = { x: (c.width - vw * k) / 2, y: (c.height - vh * k) / 2, w: vw * k, h: vh * k };
        const ctx = c.getContext("2d");
        board.strokes.screen.forEach((st) => drawStroke(ctx, { ...st, size: st.size * box.w / 1000 }, (x, y) => [box.x + x * box.w, box.y + y * box.h]));
      }
    }
    function fitPage() {
      board.zoom = Math.max(0.3, $r("rmBoard").clientWidth / PAGE_W);
      $r("rmPage").style.zoom = board.zoom;
      redraw();
    }
    const ro = new ResizeObserver(() => (board.stage === "material" ? fitPage() : redraw()));
    ro.observe($r("rmBoard")); ro.observe($r("rmVid"));
    $r("rmRemote").addEventListener("loadedmetadata", redraw);
    function onBoard(m) {
      if (m.t === "stage") {
        board.stage = m.stage;
        board.strokes[m.stage] = m.strokes || [];
        const material = m.stage === "material";
        $r("rmBoard").hidden = !material;
        $r("rmVid").classList.toggle("tile", material);
        if (material) { $r("rmTitle").textContent = m.title; $r("rmText").textContent = m.text; fitPage(); }
        else redraw();
      } else if (m.t === "start") {
        board.strokes[m.stage].push({ id: m.id, color: m.color, size: m.size, pts: [[m.x, m.y]] });
        if (m.stage === board.stage) redraw();
      } else if (m.t === "pt") {
        const st = board.strokes[m.stage].find((x) => x.id === m.id);
        if (st) { st.pts.push([m.x, m.y]); if (m.stage === board.stage) redraw(); }
      } else if (m.t === "clear") {
        board.strokes[m.stage] = [];
        if (m.stage === board.stage) redraw();
      } else if (m.t === "scroll") {
        $r("rmBoard").scrollTop = m.y * board.zoom;
      }
    }
    ch.onmessage = async ({ data }) => {
      if (data.role !== "teacher") return;
      if (data.type === "join") { send({ type: "join" }); status("老師在教室裡"); }
      else if (data.type === "offer") {
        closePeer();
        await media;
        pc = new RTCPeerConnection();
        pc.onicecandidate = (e) => { if (e.candidate) send({ type: "ice", candidate: e.candidate.toJSON() }); };
        pc.ontrack = (e) => { const v = $r("rmRemote"); v.srcObject = e.streams[0] || new MediaStream([e.track]); $r("rmVid").hidden = false; $r("rmWait").hidden = true; };
        pc.ondatachannel = (e) => { e.channel.onmessage = (msg) => { try { onBoard(JSON.parse(msg.data)); } catch { /* 格式不對就略過 */ } }; };
        pc.onconnectionstatechange = () => { if (pc) status({ connected: "已連線", connecting: "連線中…", disconnected: "連線中斷", failed: "連線失敗" }[pc.connectionState] || ""); };
        local?.getTracks().forEach((t) => pc.addTrack(t, local));
        await pc.setRemoteDescription(data.sdp);
        for (const c of pending.splice(0)) await pc.addIceCandidate(c).catch(() => {});
        const answer = await pc.createAnswer();
        await pc.setLocalDescription(answer);
        send({ type: "answer", sdp: { type: answer.type, sdp: answer.sdp } });
      } else if (data.type === "ice") {
        if (pc?.remoteDescription) await pc.addIceCandidate(data.candidate).catch(() => {});
        else pending.push(data.candidate);
      } else if (data.type === "leave") { closePeer(); status("老師離開教室了"); }
    };
    send({ type: "join", name: user.name });
    status("等老師開始上課");

    const toggle = (btn, kind) => {
      const tracks = kind === "video" ? local?.getVideoTracks() : local?.getAudioTracks();
      if (!tracks?.length) return;
      const on = !tracks[0].enabled;
      tracks.forEach((t) => { t.enabled = on; });
      btn.setAttribute("aria-pressed", String(on));
    };
    $r("rmCam").addEventListener("click", (e) => toggle(e.currentTarget, "video"));
    $r("rmMic").addEventListener("click", (e) => toggle(e.currentTarget, "audio"));
    $r("rmLeave").addEventListener("click", () => {
      send({ type: "leave" });
      ch.close(); closePeer(); ro.disconnect();
      local?.getTracks().forEach((t) => t.stop());
      room.remove();
      document.body.style.overflow = "";
    });
  }

  /* ======================= boot ======================= */
  function render() {
    const root = document.getElementById("starApp");
    if (!root) return;
    const user = store.get(K_USER, null);
    document.body.classList.toggle("st-in", !!user);
    if (user) renderShell(root, user); else renderAuth(root);
    if (user && data.key !== user.account && !data.loading) loadData(user);
  }

  function init() {
    const style = document.createElement("style");
    style.textContent = css;
    document.head.append(style);
    document.addEventListener("click", () => { const m = document.getElementById("stMenu"); if (m) m.hidden = true; });
    // 切回 APP 時重新讀一次（老師可能剛寄了邀請、排了課）
    window.addEventListener("focus", () => { if (store.get(K_USER, null)) reload(); });
    // 從星星助教回到首頁時，重新整理作業完成狀況
    const home = document.getElementById("v-home");
    if (home) new MutationObserver(() => { if (!home.hidden) render(); }).observe(home, { attributes: true, attributeFilter: ["hidden"] });
    render();
  }

  if ("serviceWorker" in navigator && (location.protocol === "https:" || location.hostname === "localhost" || location.hostname === "127.0.0.1")) {
    navigator.serviceWorker.register("sw.js").catch(() => { /* 本機預覽失敗不影響使用 */ });
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
  else init();
})();
