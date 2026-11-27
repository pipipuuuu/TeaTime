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

    getMaterialContent: async (id) => {
        const res = await fetch(`${API_BASE_URL}/materials/${id}/content`);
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
