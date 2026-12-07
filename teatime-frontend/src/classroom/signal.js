// ======================================================================
// 檔案：teatime-frontend/src/classroom/signal.js
// 這是什麼：線上上課的連線訊號（offer／answer／ICE）。透過後端 /api/rtc/<教室>/send、/poll 轉送，
//   老師和學生在不同裝置也能連上（以前用 BroadcastChannel，只能同一個瀏覽器）。
//   用法和 BroadcastChannel 一樣：ch.postMessage(m)、ch.onmessage = ({ data }) => ...、ch.close()。
//   星星助教（public/ai-tutor/home.js）有一份一樣的寫法。
// ======================================================================
import { getActor } from '../mcp/client';

function metaOf() {
    const { session, ...claimed } = getActor() || {};
    return { 'teatime/actor': claimed, ...(session && { 'teatime/session': session }) };
}

async function post(path, body) {
    const res = await fetch(`/api/rtc/${path}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ meta: metaOf(), ...body }),
    });
    if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw Object.assign(new Error(err.detail || `連線訊號 ${res.status}`), { status: res.status });
    }
    return res.json();
}

/** 連線要用的 STUN／TURN 伺服器（後端給；拿不到就用公開的 STUN） */
export async function iceServers() {
    try { return (await post('ice', {})).iceServers; }
    catch { return [{ urls: ['stun:stun.cloudflare.com:3478', 'stun:stun.l.google.com:19302'] }]; }
}

export function openSignal(room, { onError } = {}) {
    const sender = crypto.randomUUID();
    const path = encodeURIComponent(room);
    // after=-1：先問目前排到第幾號，之後只收「進教室之後」對方送的（不收之前那次連線留下的舊訊號）。
    // 問到之前先不送：對方回得快時才不會在我們開始收之前就送到、漏掉
    let closed = false, after = -1, ready;
    const started = new Promise(r => { ready = r; });
    const ch = {
        onmessage: null,
        sender,
        postMessage(msg) {
            started.then(() => post(`${path}/send`, { sender, msg })).catch(e => { if (!closed) onError?.(e); });
        },
        close() { closed = true; ready(); },
    };
    (async () => {
        let fails = 0;
        while (!closed && after < 0) {
            try { after = (await post(`${path}/poll`, { sender, after: -1 })).seq; }
            catch (e) {
                if (e.status === 401 || e.status === 403) { closed = true; onError?.(e); }
                else await new Promise(r => setTimeout(r, Math.min(10000, 1000 * ++fails)));
            }
        }
        ready();
        fails = 0;
        while (!closed) {
            try {
                const r = await post(`${path}/poll`, { sender, after });
                fails = 0;
                after = r.seq;
                for (const { msg } of r.msgs) {
                    if (closed) break;
                    try { await ch.onmessage?.({ data: msg }); }
                    catch (e) { console.warn('[上課連線] 處理訊號失敗', msg?.type, e); } // 一則壞掉不影響後面的
                }
            } catch (e) {
                if (closed) break;
                if (e.status === 401 || e.status === 403) { onError?.(e); break; }
                fails += 1; // 後端剛睡醒、網路斷一下：等一下再試
                await new Promise(r => setTimeout(r, Math.min(10000, 1000 * fails)));
            }
        }
    })();
    return ch;
}
