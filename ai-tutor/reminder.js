// 星星助教 APP：上課提醒＋我的成效
//
// 之後這兩塊資料會透過 MCP 拿（和 TeaTime 老師端用同一組 server）：
//   calendar/get_upcoming_reminders   → 下一堂課
//   records/get_student_performance   → 我的成效
// 現在先用假資料，畫面和流程先做好。換成真的時，只要改 fetchUpcoming() 和 fetchPerformance()。
(function () {
  "use strict";

  // 和 TeaTime 前端 src/mcp/mockData.js 一樣的示範學生
  const STUDENTS = [
    { id: "s01", name: "林小明" }, { id: "s02", name: "陳怡君" }, { id: "s03", name: "王大同" },
    { id: "s04", name: "張雅婷" }, { id: "s05", name: "李志豪" },
  ];
  const at = (days, h, m = 0) => { const d = new Date(); d.setDate(d.getDate() + days); d.setHours(h, m, 0, 0); return d; };
  const MOCK_CLASSES = [
    { studentId: "s01", subject: "數學", title: "分數的運算（續）", start: at(0, 19) },
    { studentId: "s03", subject: "數學", title: "二元一次方程式", start: at(1, 20) },
    { studentId: "s02", subject: "國文", title: "論語選 第二課", start: at(2, 18) },
    { studentId: "s04", subject: "社會", title: "臺灣的氣候", start: at(3, 17) },
    { studentId: "s05", subject: "社會", title: "臺灣的氣候 複習", start: at(4, 19) },
    { studentId: "s01", subject: "國文", title: "夏夜 修辭複習", start: at(6, 19) },
  ];
  const MOCK_PERF = {
    s01: { average: 76, trend: "up", weak: ["負數乘法", "括號"] },
    s02: { average: 92, trend: "up", weak: ["修辭：轉化"] },
    s03: { average: 58, trend: "flat", weak: ["移項", "去括號"] },
    s04: { average: 80, trend: "up", weak: ["等高線判讀"] },
    s05: { average: 69, trend: "flat", weak: ["應用題列式", "季風"] },
  };

  const K_ME = "star_student_id";
  const K_NOTIFIED = "star_notified";
  const REMIND_BEFORE_MIN = 10;

  const store = {
    get(k, d) { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : d; } catch { return d; } },
    set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* 無痕模式 */ } },
  };

  // ---- 之後換成 MCP ----
  async function fetchUpcoming(studentId, withinHours) {
    const now = Date.now(), until = now + withinHours * 3600e3;
    return MOCK_CLASSES.filter((c) => c.studentId === studentId && c.start.getTime() >= now && c.start.getTime() <= until)
      .sort((a, b) => a.start - b.start);
  }
  async function fetchPerformance(studentId) { return MOCK_PERF[studentId] || null; }

  // ---- 畫面 ----
  const css = `
  #starPlan{width:100%;display:grid;gap:12px;grid-template-columns:repeat(auto-fit,minmax(240px,1fr));text-align:left}
  #starPlan .card{display:block;background:var(--panel);border:1.5px solid var(--line);border-radius:18px;padding:14px 16px}
  #starPlan h3{margin:0 0 6px;font:800 13px var(--font-round);letter-spacing:.08em;color:var(--blue)}
  #starPlan .when{font-size:20px;font-weight:900}
  #starPlan .sub{color:var(--muted);font-size:13px}
  #starPlan .tag{display:inline-block;font-size:12px;border:1px solid var(--line);border-radius:999px;padding:1px 8px;margin:2px 4px 0 0}
  #starPlan button.pill{display:inline-block;margin-top:8px;font:700 13px var(--font-body);border:1.5px solid var(--line);background:var(--soft);border-radius:999px;padding:5px 12px;cursor:pointer}
  #starPlan .me{grid-column:1/-1;display:flex;gap:8px;align-items:center;justify-content:center;color:var(--muted);font-size:13px;flex-wrap:wrap}
  #starPlan select{font:inherit;border:1.5px solid var(--line);border-radius:999px;padding:3px 10px;background:var(--panel)}
  #starPlan .me select,#starPlan .me span,#starPlan button.pill,#starPlan .tag{width:auto;flex:none}
  #starPlan .tag{display:inline-block;background:none}
  #starPlan .src{grid-column:1/-1;text-align:center;color:var(--muted);font-size:11px}
  `;

  function fmtWhen(d) {
    const today = new Date(); today.setHours(0, 0, 0, 0);
    const diff = Math.round((new Date(d).setHours(0, 0, 0, 0) - today) / 86400e3);
    const day = diff === 0 ? "今天" : diff === 1 ? "明天" : diff === 2 ? "後天" : `${d.getMonth() + 1}/${d.getDate()}`;
    return `${day} ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  }

  async function render(box) {
    const me = store.get(K_ME, "s01");
    const [next] = await fetchUpcoming(me, 24 * 7);
    const perf = await fetchPerformance(me);
    const trend = { up: "進步中 ↗", down: "要加油 ↘", flat: "持平 →" }[perf?.trend] || "";
    const canNotify = "Notification" in window;
    const granted = canNotify && Notification.permission === "granted";

    box.innerHTML = `
      <div class="me">我是
        <select id="starMe">${STUDENTS.map((s) => `<option value="${s.id}"${s.id === me ? " selected" : ""}>${s.name}</option>`).join("")}</select>
        <span>（示範用，之後改成登入）</span>
      </div>
      <div class="card">
        <h3>下一堂課</h3>
        ${next ? `<div class="when">${fmtWhen(next.start)}</div><div class="sub">${next.subject}・${next.title}</div>`
               : `<div class="sub">這週沒有排課</div>`}
        ${canNotify ? `<button type="button" class="pill" id="starNotify">${granted ? "✓ 上課前 " + REMIND_BEFORE_MIN + " 分鐘會提醒你" : "開啟上課提醒"}</button>` : ""}
      </div>
      <div class="card">
        <h3>我的成效</h3>
        ${perf ? `<div class="when">${perf.average} 分 <span class="sub">${trend}</span></div>
                  <div class="sub">要再練習：</div>${perf.weak.map((w) => `<span class="tag">${w}</span>`).join("")}`
               : `<div class="sub">還沒有成績</div>`}
      </div>
      <div class="src">資料來源：MCP calendar／records server（目前為示範資料）</div>`;

    box.querySelector("#starMe").addEventListener("change", (e) => { store.set(K_ME, e.target.value); render(box); });
    const btn = box.querySelector("#starNotify");
    if (btn && !granted) btn.addEventListener("click", async () => { await Notification.requestPermission(); render(box); });
    if (granted && next) schedule(next);
  }

  // App 開著的時候，上課前 N 分鐘跳通知（正式版會改成伺服器推播 Web Push）
  let timer = null;
  function schedule(c) {
    clearTimeout(timer);
    const fireAt = c.start.getTime() - REMIND_BEFORE_MIN * 60e3;
    const key = `${c.studentId}-${c.start.toISOString()}`;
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

  function init() {
    const hero = document.querySelector("#v-home .hero");
    if (!hero) return;
    const style = document.createElement("style");
    style.textContent = css;
    document.head.append(style);
    const box = document.createElement("section");
    box.id = "starPlan";
    const bigs = hero.querySelector(".bigs");
    if (bigs) hero.insertBefore(box, bigs); else hero.append(box);
    render(box);
  }

  if ("serviceWorker" in navigator && (location.protocol === "https:" || location.hostname === "localhost" || location.hostname === "127.0.0.1")) {
    navigator.serviceWorker.register("sw.js").catch(() => { /* 本機預覽失敗不影響使用 */ });
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
  else init();
})();
