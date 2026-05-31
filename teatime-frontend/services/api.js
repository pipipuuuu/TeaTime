const API_BASE_URL = (import.meta.env.VITE_API_BASE_URL ?? '/api').replace(/\/$/, '');

const getToken = () => localStorage.getItem('teatime_token');

const authHeaders = (extra = {}) => ({
    ...extra,
    ...(getToken() ? { Authorization: `Bearer ${getToken()}` } : {}),
});

const handleResponse = async (res) => {
    if (res.status === 401) {
        localStorage.removeItem('teatime_token');
        localStorage.removeItem('teatime_user');
        window.dispatchEvent(new CustomEvent('auth:expired'));
        throw new Error('登入已過期，請重新登入');
    }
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

export const AuthService = {
    login: async ({ username, password }) => {
        const res = await fetch(`${API_BASE_URL}/auth/login`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ username, password }),
        });
        await handleResponse(res);
        return res.json();
    },

    register: async (data) => {
        const res = await fetch(`${API_BASE_URL}/auth/register`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(data),
        });
        await handleResponse(res);
        return res.json();
    },

    me: async () => {
        const res = await fetch(`${API_BASE_URL}/auth/me`, {
            headers: authHeaders(),
        });
        await handleResponse(res);
        return res.json();
    },

    updateProfile: async (data) => {
        const res = await fetch(`${API_BASE_URL}/auth/profile`, {
            method: 'PUT',
            headers: authHeaders({ 'Content-Type': 'application/json' }),
            body: JSON.stringify(data),
        });
        await handleResponse(res);
        return res.json();
    },
};

export const ExamService = {
    getAllExams: async () => {
        const res = await fetch(`${API_BASE_URL}/exams`, {
            headers: authHeaders(),
        });
        await handleResponse(res);
        return res.json();
    },

    getExam: async (id) => {
        const res = await fetch(`${API_BASE_URL}/exams/${id}`, {
            headers: authHeaders(),
        });
        await handleResponse(res);
        return res.json();
    },

    uploadDocument: async (file) => {
        const formData = new FormData();
        formData.append('file', file);
        const res = await fetch(`${API_BASE_URL}/documents/upload`, {
            method: 'POST',
            headers: authHeaders(),
            body: formData,
        });
        await handleResponse(res);
        return res.text();
    },

    generateExam: async (req) => {
        const res = await fetch(`${API_BASE_URL}/exams/generate`, {
            method: 'POST',
            headers: authHeaders({ 'Content-Type': 'application/json' }),
            body: JSON.stringify(req),
        });
        await handleResponse(res);
        return res.json();
    },

    updateExam: async (id, data) => {
        const res = await fetch(`${API_BASE_URL}/exams/${id}`, {
            method: 'PUT',
            headers: authHeaders({ 'Content-Type': 'application/json' }),
            body: JSON.stringify(data),
        });
        await handleResponse(res);
        return res.json();
    },

    deleteExam: async (id) => {
        const res = await fetch(`${API_BASE_URL}/exams/${id}`, {
            method: 'DELETE',
            headers: authHeaders(),
        });
        await handleResponse(res);
    },

    compileTypst: async (typstCode) => {
        const res = await fetch(`${API_BASE_URL}/typst/compile`, {
            method: 'POST',
            headers: authHeaders({ 'Content-Type': 'text/plain' }),
            body: typstCode,
        });
        await handleResponse(res);
        return res.blob();
    },

    generateExamStream: async (payload, onProgress, onDone) => {
        const res = await fetch(`${API_BASE_URL}/exams/generate-stream`, {
            method: 'POST',
            headers: authHeaders({ 'Content-Type': 'application/json' }),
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
            headers: authHeaders({ 'Content-Type': 'application/json' }),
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
            headers: authHeaders(),
            body: formData,
        });
        await handleResponse(res);
        return res.text();
    },

    // #8 AI 修題建議
    improveExam: async (id) => {
        const res = await fetch(`${API_BASE_URL}/exams/${id}/improve`, {
            method: 'POST',
            headers: authHeaders(),
        });
        await handleResponse(res);
        return res.json();
    },
};
