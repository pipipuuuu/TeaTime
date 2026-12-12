// ======================================================================
// 檔案：teatime-frontend/src/mcp/generateExam.js
// 這是什麼：呼叫 questions 的 generate_exam（出整份考卷），連線斷掉也拿得到結果。
//   出題常要好幾分鐘。線上實測：題組出題跑了 5 分 40 秒，瀏覽器的連線在 4 分半被中間的 Cloudflare 切斷，
//   後端其實照樣出完、存好，畫面卻只顯示「連線中斷了」。
//   做法：每次出題帶一個 job_id；串流斷了（不是老師按取消）就改成每 5 秒用 get_exam_job 查進度，出完拿結果。
//   等的時候按取消 → cancel_exam_job（後端做完手上這批就停，這次存的題目會刪掉）。
//   智能出題（UploadView）、學生頁的針對弱點出題（WeakPractice）都用這個。
// ======================================================================
import { callTool, ERR, McpError } from './client.js';

const POLL_MS = 5000;
const MAX_WAIT_MS = 30 * 60 * 1000;   // 最多再等 30 分鐘（後端最長 1 小時）

const newJobId = () => (crypto.randomUUID ? crypto.randomUUID() : `job-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`);

const isCancel = (e) => e?.cancelled || e?.code === ERR.CANCELLED || e?.name === 'AbortError';

const pause = (ms, signal) => new Promise((resolve, reject) => {
    const t = setTimeout(resolve, ms);
    signal?.addEventListener('abort', () => { clearTimeout(t); reject(new McpError(ERR.CANCELLED, '已取消')); }, { once: true });
});

/** 和 callTool('questions', 'generate_exam', args, opts) 一樣，回傳 generate_exam 的結果 */
export async function generateExam(args, { signal, onProgress } = {}) {
    const jobId = newJobId();
    try {
        return await callTool('questions', 'generate_exam', { ...args, job_id: jobId }, { signal, onProgress });
    } catch (e) {
        if (isCancel(e) || !e?.data?.disconnected) throw e;
        console.warn('[TeaTime] 出題的連線斷了，改成查進度接著等', jobId);
        return waitForJob(jobId, { signal, onProgress });
    }
}

async function waitForJob(jobId, { signal, onProgress }) {
    const until = Date.now() + MAX_WAIT_MS;
    let misses = 0;
    let last = null;
    while (Date.now() < until) {
        try {
            await pause(POLL_MS, signal);
        } catch (e) {
            // 老師在等的時候按取消：請後端停下來（已存的題目會刪掉）
            await callTool('questions', 'cancel_exam_job', { job_id: jobId }).catch(() => {});
            throw e;
        }
        let job;
        try {
            job = await callTool('questions', 'get_exam_job', { job_id: jobId }, { noCache: true });
            misses = 0;
        } catch (e) {
            if (e?.code === ERR.NOT_FOUND) throw e;   // 後端重新啟動了，這次出題找不到（錯誤訊息裡有怎麼辦）
            if (++misses >= 6) throw new McpError(ERR.INTERNAL, '一直連不到伺服器，題目可能已經存進題庫了，請到題庫看一下再決定要不要重出。');
            continue;   // 暫時連不到：下一輪再問
        }
        if (job.status === 'done') return job.result;
        if (job.status === 'error') throw new McpError(ERR.INTERNAL, job.message || '出題失敗，請稍後再試。');
        if (job.status === 'cancelled') throw new McpError(ERR.CANCELLED, job.message || '已取消');
        last = job;
        onProgress?.({ progress: job.current, total: job.total, message: `${job.message || '出題中'}（連線重新接上了，繼續等）` });
    }
    throw new McpError(ERR.INTERNAL, `等了 30 分鐘還沒出完（${last?.message || '出題中'}），題目可能還在存，請稍後到題庫看一下。`);
}
