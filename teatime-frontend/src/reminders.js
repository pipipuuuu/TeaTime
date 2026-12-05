// ======================================================================
// 檔案：teatime-frontend/src/reminders.js
// 這是什麼：老師端的上課提醒。每分鐘用 MCP 查一次接下來的課（calendar/list_classes），
//          到了提醒時間就在畫面上跳提醒，也送瀏覽器通知。提醒設定存在這台電腦（localStorage）。
// ======================================================================
// 上課提醒：老師在「個人檔案」開啟後，開課前 10 分鐘一定會提醒；也可以再多設一個自己想要的時間。
// 提醒在 TeaTime 開著的時候跳出（畫面右上角＋瀏覽器通知），設定存在這台電腦的瀏覽器裡。
import { useEffect, useRef, useState } from 'react';
import { callTool } from './mcp/client.js';

export const FIXED_LEAD = 10; // 分鐘：開啟提醒後一定有的那一次
export const EXTRA_CHOICES = [15, 30, 60, 120];

const keyOf = (user) => `teatime_reminders_${user?.id || 'guest'}`;
const DEFAULTS = { enabled: false, extraMinutes: null };

export function loadReminderSettings(user) {
    try { return { ...DEFAULTS, ...JSON.parse(localStorage.getItem(keyOf(user))) }; } catch { return { ...DEFAULTS }; }
}
export function saveReminderSettings(user, s) {
    try { localStorage.setItem(keyOf(user), JSON.stringify(s)); } catch { /* 無痕模式 */ }
}

/** 這次要提醒的時間點（分鐘，從大到小）：一定有 10 分鐘，另外加老師自己設的 */
export const leadsOf = (s) => [...new Set([FIXED_LEAD, Number(s.extraMinutes) || 0].filter(n => n > 0))].sort((a, b) => b - a);

const SENT_KEY = 'teatime_reminded';
const sentSet = () => { try { return new Set(JSON.parse(localStorage.getItem(SENT_KEY)) || []); } catch { return new Set(); } };
const remember = (set) => { try { localStorage.setItem(SENT_KEY, JSON.stringify([...set].slice(-200))); } catch { /* 無痕模式 */ } };

/** 每分鐘看一次接下來的課，到了提醒時間就回傳一則提醒（畫面上顯示），也送瀏覽器通知 */
export function useClassReminders(user, settings) {
    const [alerts, setAlerts] = useState([]);
    const settingsRef = useRef(settings);
    settingsRef.current = settings;

    useEffect(() => {
        if (!user || user.role !== 'teacher' || !settings.enabled) return undefined;
        let alive = true;
        const check = async () => {
            const leads = leadsOf(settingsRef.current);
            const now = Date.now();
            let classes = [];
            try {
                const r = await callTool('calendar', 'list_classes', {
                    date_from: new Date(now).toISOString(),
                    date_to: new Date(now + (leads[0] + 1) * 60000).toISOString(),
                });
                classes = r.classes || [];
            } catch { return; }
            if (!alive) return;
            const sent = sentSet();
            const fresh = [];
            for (const c of classes) {
                const start = new Date(c.start).getTime();
                // 只提醒「最近的那一個時間點」：例如 30 分鐘前那次錯過了、已經剩 8 分鐘，就只提醒 10 分鐘那次
                const lead = leads.filter(m => now >= start - m * 60000 && now < start).pop();
                if (!lead) continue;
                const key = `${c.id}:${lead}`;
                if (sent.has(key)) continue;
                sent.add(key);
                fresh.push({ key, cls: c, minutes: Math.max(1, Math.round((start - now) / 60000)) });
            }
            if (!fresh.length) return;
            remember(sent);
            setAlerts(a => [...a, ...fresh]);
            if ('Notification' in window && Notification.permission === 'granted') {
                for (const f of fresh) {
                    try {
                        new Notification(`${f.minutes} 分鐘後上課：${f.cls.studentName}`, { body: `${f.cls.subject}・${f.cls.title}`, tag: f.key });
                    } catch { /* 有些瀏覽器不支援 */ }
                }
            }
        };
        check();
        const t = setInterval(check, 60000);
        return () => { alive = false; clearInterval(t); };
    }, [user, settings.enabled]);

    const dismiss = (key) => setAlerts(a => a.filter(x => x.key !== key));
    return { alerts, dismiss };
}
