// ======================================================================
// 檔案：teatime-frontend/services/api.js
// 這是什麼：呼叫後端一般 REST API 的地方（不是 MCP）：出題 ExamService、教材 MaterialService。
//          MCP 的呼叫在 src/mcp/client.js。
// ======================================================================
import { safeFetch as fetch } from '../src/errors.js';
import { getActor } from '../src/mcp/client.js';
import { getAiFirst } from '../src/aiFirst.js';

// 教材、智能出題的題庫是每位老師自己的：呼叫時帶上「我是誰」（Google 登入憑證；訪客示範帶老師 id）
const who = () => {
    const a = getActor() || {};
    return a.session ? { 'X-TeaTime-Session': a.session } : { 'X-TeaTime-Teacher': String(a.id || '') };
};
const mfetch = (url, opts = {}) => fetch(url, { ...opts, headers: { ...(opts.headers || {}), ...who() } });

const API_BASE_URL = (import.meta.env.VITE_API_BASE_URL ?? '/api').replace(/\/$/, '');

const handleResponse = async (res) => {
    if (!res.ok) {
        let msg = '系統發生問題，請稍後再試。';
        try {
            const data = await res.json();
            msg = data.message || data.detail || msg;
        } catch (_) {}
        throw new Error(msg);
    }
    return res;
};

export const ExamService = {
    getAllExams: async () => {
        const res = await mfetch(`${API_BASE_URL}/exams`);
        await handleResponse(res);
        return res.json();
    },

    getExam: async (id) => {
        const res = await mfetch(`${API_BASE_URL}/exams/${id}`);
        await handleResponse(res);
        return res.json();
    },

    uploadDocument: async (file) => {
        const formData = new FormData();
        formData.append('file', file);
        const res = await fetch(`${API_BASE_URL}/documents/upload`, {
            method: 'POST',
            body: formData,
        });
        await handleResponse(res);
        return res.text();
    },

    generateExam: async (req) => {
        const res = await mfetch(`${API_BASE_URL}/exams/generate`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ aiFirst: getAiFirst(), ...req }),
        });
        await handleResponse(res);
        return res.json();
    },

    updateExam: async (id, data) => {
        const res = await mfetch(`${API_BASE_URL}/exams/${id}`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(data),
        });
        await handleResponse(res);
        return res.json();
    },

    deleteExam: async (id) => {
        const res = await mfetch(`${API_BASE_URL}/exams/${id}`, {
            method: 'DELETE',
        });
        await handleResponse(res);
    },

    compileTypst: async (typstCode) => {
        const res = await fetch(`${API_BASE_URL}/typst/compile`, {
            method: 'POST',
            headers: { 'Content-Type': 'text/plain' },
            body: typstCode,
        });
        await handleResponse(res);
        return res.blob();
    },

    // signal：AbortController 的 signal，按「取消出題」時中斷連線，後端收到就停止出題
    generateExamStream: async (payload, onProgress, onDone, signal) => {
        const res = await mfetch(`${API_BASE_URL}/exams/generate-stream`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ aiFirst: getAiFirst(), ...payload }),
            signal,
        });
        await handleResponse(res);

        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';
        let currentEvent = '';

        try {
            while (true) {
                const { done, value } = await reader.read();
                if (done) break;
                buffer += decoder.decode(value, { stream: true });

                const lines = buffer.split('\n');
                buffer = lines.pop() ?? '';

                for (const line of lines) {
                    if (line.startsWith('event:')) {
                        currentEvent = line.slice(6).trim();
                    } else if (line.startsWith('data:')) {
                        const dataStr = line.slice(5).trim();
                        if (!dataStr) { currentEvent = ''; continue; }

                        // done 事件：解析 {saved: N} 並回呼，然後結束
                        if (currentEvent === 'done') {
                            try {
                                const doneData = JSON.parse(dataStr);
                                onDone?.(doneData);
                            } catch (_) {}
                            return;
                        }

                        try {
                            const data = JSON.parse(dataStr);
                            if (currentEvent === 'progress') onProgress(data);
                            if (currentEvent === 'error') throw new Error(data.message || '出題失敗');
                        } catch (e) {
                            if (currentEvent === 'error') throw e; // 真正的錯誤往上拋
                            // progress JSON 解析失敗：忽略這一筆，繼續
                        }
                        currentEvent = '';
                    }
                }
            }
        } finally {
            reader.cancel().catch(() => {});
        }
    },

    exportDocx: async (payload) => {
        const res = await fetch(`${API_BASE_URL}/export/docx`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload),
        });
        await handleResponse(res);
        return res.blob();
    },

    // #6/#7 圖片 / 截圖上傳
    uploadImage: async (file) => {
        const formData = new FormData();
        formData.append('file', file);
        const res = await fetch(`${API_BASE_URL}/documents/upload-image`, {
            method: 'POST',
            body: formData,
        });
        await handleResponse(res);
        return res.text();
    },

    // 出題範圍：即時檢查找到哪幾課；parts（英文課本只用課文／單字／文法…）有給時也回傳每段幾字（不呼叫 AI）
    previewRange: async (text, range, parts) => {
        const res = await fetch(`${API_BASE_URL}/documents/range-preview`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ text, range, ...(parts ? { parts } : {}) }),
        });
        await handleResponse(res);
        return res.json();
    },

    // #8 AI 修題建議
    improveExam: async (id) => {
        const res = await mfetch(`${API_BASE_URL}/exams/${id}/improve`, {
            method: 'POST',
        });
        await handleResponse(res);
        return res.json();
    },
};

const driveTextCache = new Map();
const curriculumFileCache = new Map();   // 課本單元 ID → 下載課本 PDF 的 Promise（getCurriculumFile）
const driveBlobCache = new Map();

// 雲端教材下載一次就留在這個分頁的記憶體裡（轉文字和上課顯示共用）
function driveDownload(id, m) {
    if (!driveBlobCache.has(id)) {
        const p = import('../src/auth/google.js').then(({ downloadDriveFile }) =>
            downloadDriveFile({ driveFileId: m.driveFileId, mimeType: m.mimeType, filename: m.filename || m.title || '' }));
        driveBlobCache.set(id, p);
        p.catch(() => driveBlobCache.delete(id));
    }
    return driveBlobCache.get(id);
}

export const MaterialService = {
    listMaterials: async () => {
        const res = await mfetch(`${API_BASE_URL}/materials`);
        await handleResponse(res);
        return res.json();
    },

    // kind：'material'（教材）或 'exam'（考卷）；不給就由後端從檔名判斷
    uploadMaterial: async (file, subject = '', grade = '', kind = '') => {
        const fd = new FormData();
        fd.append('file', file);
        fd.append('subject', subject);
        fd.append('grade', grade);
        fd.append('kind', kind);
        const res = await mfetch(`${API_BASE_URL}/materials/upload`, {
            method: 'POST',
            body: fd,
        });
        await handleResponse(res);
        return res.json();
    },

    // Google 雲端的教材：後端只有檔案 ID，內容由瀏覽器用老師的授權下載、交給後端轉成文字（不存），
    // 讀過的放在這個分頁的記憶體裡，關掉分頁就沒了
    getMaterialContent: async (id) => {
        const res = await mfetch(`${API_BASE_URL}/materials/${id}/content`);
        await handleResponse(res);
        const m = await res.json();
        if (m.source !== 'drive') return m;
        if (!driveTextCache.has(id)) {
            const { blob, filename } = await driveDownload(id, m);
            // 轉文字失敗（例如檔案超過後端的 20 MB 上限）不要整個失敗：上課照樣可以一頁一頁顯示 PDF，
            // 只是沒有文字（出題、作業這些要用文字的地方會用 textError 告訴老師原因）
            let text = '', textError = '';
            if (blob.size > 20 * 1024 * 1024) {
                textError = `這份教材超過 20 MB（${(blob.size / 1048576).toFixed(0)} MB），讀不到文字。上課可以照常顯示；要出題或出作業，請換成 20 MB 以內的檔案（例如只留這一課的頁面）。`;
            } else {
                try {
                    const fd = new FormData();
                    fd.append('file', blob, filename);
                    const r = await mfetch(`${API_BASE_URL}/materials/extract`, { method: 'POST', body: fd });
                    await handleResponse(r);
                    text = (await r.json()).content || '';
                } catch (e) {
                    textError = e.message || '這份教材讀不到文字';
                }
            }
            driveTextCache.set(id, { text, textError });
        }
        const t = driveTextCache.get(id);
        return { ...m, content: t.text, textError: t.textError };
    },

    // 原始檔（PDF／圖片），上課時照原本的版面一頁一頁顯示。沒有原始檔（舊教材、Word、文字檔）回傳 null。
    // 雲端教材用老師的授權從 Google 下載；上傳的教材從後端拿。
    getMaterialFile: async (id, meta = {}) => {
        if (meta.source === 'drive') {
            const { blob, filename } = await driveDownload(id, meta);
            return { blob, filename, mimeType: meta.mimeType || blob.type };
        }
        const res = await mfetch(`${API_BASE_URL}/materials/${id}/file`);
        if (res.status === 404) return null;
        await handleResponse(res);
        const blob = await res.blob();
        return { blob, filename: meta.filename || '', mimeType: blob.type };
    },

    // 課本單元的原始 PDF（後端從出版社公開雲端下載後轉過來）：「預覽課本」和讀圖出題用課本裡的圖。
    // 一章常常 50MB 以上，下載過的留在記憶體，預覽完再讀圖不用再下載一次（失敗的不留，下次重試）
    getCurriculumFile: (unitId) => {
        if (!curriculumFileCache.has(unitId)) {
            const p = (async () => {
                const res = await mfetch(`${API_BASE_URL}/materials/curriculum/${encodeURIComponent(unitId)}/file`);
                await handleResponse(res);
                const blob = await res.blob();
                return { blob, filename: `${unitId}.pdf`, mimeType: 'application/pdf' };
            })();
            p.catch(() => curriculumFileCache.delete(unitId));
            curriculumFileCache.set(unitId, p);
        }
        return curriculumFileCache.get(unitId);
    },

    // 舊教材只有文字：補上原始 PDF／圖片
    attachMaterialFile: async (id, file) => {
        const fd = new FormData();
        fd.append('file', file);
        const res = await mfetch(`${API_BASE_URL}/materials/${id}/file`, { method: 'POST', body: fd });
        await handleResponse(res);
        return res.json();
    },

    // 從 Google 雲端匯入：只把檔名和檔案 ID 記到教材庫
    addDriveMaterial: async (file, subject = '', grade = '', kind = '') => {
        const res = await mfetch(`${API_BASE_URL}/materials/drive`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ fileId: file.id, name: file.name, mimeType: file.mimeType, sizeBytes: file.sizeBytes, subject, grade, kind }),
        });
        await handleResponse(res);
        return res.json();
    },

    // 改教材的科目、年級（檔名猜錯時）
    updateMaterial: async (id, patch) => {
        const res = await mfetch(`${API_BASE_URL}/materials/${id}`, {
            method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(patch),
        });
        await handleResponse(res);
        return res.json();
    },

    // 題庫裡的題目存成一份考卷（教材庫的「考卷」），附答案卡；備課選它就直接帶入答案
    saveExamsAsPaper: async (examIds, title = '') => {
        const res = await mfetch(`${API_BASE_URL}/materials/from-exams`, {
            method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ examIds, title }),
        });
        await handleResponse(res);
        return res.json();
    },

    deleteMaterial: async (id) => {
        const res = await mfetch(`${API_BASE_URL}/materials/${id}`, { method: 'DELETE' });
        await handleResponse(res);
    },
};

