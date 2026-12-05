const API_BASE_URL = (import.meta.env.VITE_API_BASE_URL ?? '/api').replace(/\/$/, '');

const handleResponse = async (res) => {
    if (!res.ok) {
        let msg = `請求失敗 (${res.status})`;
        try {
            const data = await res.json();
            msg = data.message || msg;
        } catch (_) {}
        throw new Error(msg);
    }
    return res;
};

export const ExamService = {
    getAllExams: async () => {
        const res = await fetch(`${API_BASE_URL}/exams`);
        await handleResponse(res);
        return res.json();
    },

    getExam: async (id) => {
        const res = await fetch(`${API_BASE_URL}/exams/${id}`);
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
        const res = await fetch(`${API_BASE_URL}/exams/generate`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(req),
        });
        await handleResponse(res);
        return res.json();
    },

    updateExam: async (id, data) => {
        const res = await fetch(`${API_BASE_URL}/exams/${id}`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(data),
        });
        await handleResponse(res);
        return res.json();
    },

    deleteExam: async (id) => {
        const res = await fetch(`${API_BASE_URL}/exams/${id}`, {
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

    generateExamStream: async (payload, onProgress, onDone) => {
        const res = await fetch(`${API_BASE_URL}/exams/generate-stream`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload),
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

    // 出題範圍：即時檢查找到哪幾課（不呼叫 AI）
    previewRange: async (text, range) => {
        const res = await fetch(`${API_BASE_URL}/documents/range-preview`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ text, range }),
        });
        await handleResponse(res);
        return res.json();
    },

    // #8 AI 修題建議
    improveExam: async (id) => {
        const res = await fetch(`${API_BASE_URL}/exams/${id}/improve`, {
            method: 'POST',
        });
        await handleResponse(res);
        return res.json();
    },
};

const driveTextCache = new Map();

export const MaterialService = {
    listMaterials: async () => {
        const res = await fetch(`${API_BASE_URL}/materials`);
        await handleResponse(res);
        return res.json();
    },

    uploadMaterial: async (file, subject = '', grade = '') => {
        const fd = new FormData();
        fd.append('file', file);
        fd.append('subject', subject);
        fd.append('grade', grade);
        const res = await fetch(`${API_BASE_URL}/materials/upload`, {
            method: 'POST',
            body: fd,
        });
        await handleResponse(res);
        return res.json();
    },

    // Google 雲端的教材：後端只有檔案 ID，內容由瀏覽器用老師的授權下載、交給後端轉成文字（不存），
    // 讀過的放在這個分頁的記憶體裡，關掉分頁就沒了
    getMaterialContent: async (id) => {
        const res = await fetch(`${API_BASE_URL}/materials/${id}/content`);
        await handleResponse(res);
        const m = await res.json();
        if (m.source !== 'drive') return m;
        if (!driveTextCache.has(id)) {
            const { downloadDriveFile } = await import('../src/auth/google.js');
            const { blob, filename } = await downloadDriveFile(m);
            const fd = new FormData();
            fd.append('file', blob, filename);
            const r = await fetch(`${API_BASE_URL}/materials/extract`, { method: 'POST', body: fd });
            await handleResponse(r);
            driveTextCache.set(id, (await r.json()).content || '');
        }
        return { ...m, content: driveTextCache.get(id) };
    },

    // 從 Google 雲端匯入：只把檔名和檔案 ID 記到教材庫
    addDriveMaterial: async (file, subject = '', grade = '') => {
        const res = await fetch(`${API_BASE_URL}/materials/drive`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ fileId: file.id, name: file.name, mimeType: file.mimeType, sizeBytes: file.sizeBytes, subject, grade }),
        });
        await handleResponse(res);
        return res.json();
    },

    // 改教材的科目、年級（檔名猜錯時）
    updateMaterial: async (id, patch) => {
        const res = await fetch(`${API_BASE_URL}/materials/${id}`, {
            method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(patch),
        });
        await handleResponse(res);
        return res.json();
    },

    deleteMaterial: async (id) => {
        const res = await fetch(`${API_BASE_URL}/materials/${id}`, { method: 'DELETE' });
        await handleResponse(res);
    },
};

// 帳號登入（Python 後端還沒有 /auth，失敗時請先用訪客登入）
export const AuthService = {
    login: async (form) => {
        let res;
        try {
            res = await fetch(`${API_BASE_URL}/auth/login`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(form),
            });
        } catch {
            throw new Error('連不到後端，請先用下方的訪客登入');
        }
        if (res.status === 404) throw new Error('帳號系統還沒接上，請先用下方的訪客登入');
        await handleResponse(res);
        return res.json();
    },
    register: async (form) => {
        let res;
        try {
            res = await fetch(`${API_BASE_URL}/auth/register`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(form),
            });
        } catch {
            throw new Error('連不到後端，請先用訪客登入');
        }
        if (res.status === 404) throw new Error('帳號系統還沒接上，請先用訪客登入');
        await handleResponse(res);
        return res.json();
    },
};
