// 前端唯一的「MCP Client」入口。
//
// catalog.js 標 live: true 的 server（教材庫、題庫）會真的用 JSON-RPC 2.0 呼叫後端的 MCP server
// （Streamable HTTP，/api/mcp/<id>/mcp）；server 沒提供的工具和其他 server 還是用瀏覽器裡的假資料。
// 頁面上的程式碼不用管是哪一種。
//
// 這裡示範課堂上講的幾件事：
// - 第 6 週 P7：標準錯誤碼（-32602 參數錯誤、-32000~-32099 自訂錯誤）
// - 第 6 週 P18–P20：回傳結果附 _meta（資料時間、來源、可信度、隱私等級）
// - 第 9 週 P18／P21：依角色檢查能不能呼叫這個工具
// - 第 4 週 P22／第 6 週 P9：requiresApproval 的工具沒有老師核准就拒絕
// - 第 9 週 P36–P37：每次呼叫都寫進稽核紀錄（audit log）
// - 第 10 週 P31：唯讀工具做簡單快取（TTL），並記錄 cache hit / miss

import { findTool, MCP_SERVERS } from './catalog.js';
import * as db from './mockData.js';

export const MOCK_MODE = !MCP_SERVERS.some(s => s.live);

export const ERR = {
    INVALID_PARAMS: -32602,
    METHOD_NOT_FOUND: -32601,
    FORBIDDEN: -32002,
    APPROVAL_REQUIRED: -32003,
    NOT_FOUND: -32004,
};

export class McpError extends Error {
    constructor(code, message, data) {
        super(message);
        this.code = code;
        this.data = data;
    }
}

// ---------- 稽核紀錄 ----------
const auditLog = [];
const listeners = new Set();
export function getAuditLog() { return auditLog; }
export function subscribeAudit(fn) { listeners.add(fn); return () => listeners.delete(fn); }
function writeAudit(entry) {
    auditLog.unshift(entry);
    if (auditLog.length > 200) auditLog.pop();
    listeners.forEach(fn => fn(auditLog));
}

// ---------- 唯讀工具快取 ----------
const cache = new Map();
const CACHE_TTL_MS = 30_000;
// 別的視窗（例如星星助教）改了資料時，讓下一次讀取不要用快取
export function refreshServer(serverId) { invalidate(serverId); }
function invalidate(serverId) {
    for (const key of cache.keys()) if (key.startsWith(serverId + '/')) cache.delete(key);
}

// ---------- 目前登入的角色 ----------
let currentRole = 'teacher';
export function setRole(role) { currentRole = role; }

let seq = 0;

/**
 * 呼叫一個 MCP 工具。
 * @param {string} serverId   catalog.js 裡的 server id
 * @param {string} toolName   工具名稱
 * @param {object} args       參數
 * @param {object} [opts]     { approved: true } 表示老師已經按過核准
 */
export async function callTool(serverId, toolName, args = {}, opts = {}) {
    const id = ++seq;
    const started = performance.now();
    const tool = findTool(serverId, toolName);
    const base = { id, at: new Date().toISOString(), role: currentRole, server: serverId, tool: toolName, args };

    try {
        if (!tool) throw new McpError(ERR.METHOD_NOT_FOUND, `找不到工具 ${serverId}/${toolName}`);
        if (tool.planned) throw new McpError(ERR.METHOD_NOT_FOUND, `${toolName} 還沒實作（規劃中）`);
        if (!tool.allowedRoles.includes(currentRole)) {
            throw new McpError(ERR.FORBIDDEN, `角色「${currentRole}」不能呼叫 ${toolName}`);
        }
        for (const key of tool.inputSchema.required || []) {
            if (args[key] === undefined || args[key] === '') {
                throw new McpError(ERR.INVALID_PARAMS, `缺少必填參數 ${key}`, { hint: tool.inputSchema.properties[key]?.description });
            }
        }
        if (tool.requiresApproval && !opts.approved) {
            throw new McpError(ERR.APPROVAL_REQUIRED, `${toolName} 需要老師核准後才能執行`);
        }

        const cacheKey = `${serverId}/${toolName}/${JSON.stringify(args)}`;
        const readOnly = tool.annotations?.readOnlyHint;
        let result;
        let cacheHit = false;
        if (readOnly && cache.has(cacheKey) && Date.now() - cache.get(cacheKey).t < CACHE_TTL_MS) {
            result = cache.get(cacheKey).v;
            cacheHit = true;
        } else {
            result = await transport(serverId, toolName, args);
            if (readOnly) cache.set(cacheKey, { t: Date.now(), v: result });
            else invalidate(serverId);
        }

        writeAudit({ ...base, ok: true, cacheHit, approved: !!opts.approved, ms: Math.round(performance.now() - started) });
        return result;
    } catch (e) {
        const err = e instanceof McpError ? e : new McpError(-32603, e.message || '內部錯誤');
        writeAudit({ ...base, ok: false, code: err.code, error: err.message, ms: Math.round(performance.now() - started) });
        throw err;
    }
}

// ---------- transport：live 的 server 走真的 MCP，其他用假資料 ----------
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const meta = (source, extra = {}) => ({ _meta: { last_updated: new Date().toISOString(), source, mock: true, ...extra } });

let rpcSeq = 0;
async function rpc(serverId, method, params) {
    let res;
    try {
        res = await fetch(`/api/mcp/${serverId}/mcp`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
            body: JSON.stringify({ jsonrpc: '2.0', id: ++rpcSeq, method, params }),
        });
    } catch {
        throw new McpError(-32603, `連不到 MCP server「${serverId}」`, { hint: '確認後端（backend-py）有在執行' });
    }
    const body = await res.json().catch(() => null);
    if (!res.ok || !body) throw new McpError(-32603, `MCP server「${serverId}」回應錯誤（HTTP ${res.status}）`);
    if (body.error) throw new McpError(body.error.code, body.error.message, body.error.data);
    return body.result;
}

// 第 6 週 P4 可發現性：第一次用到某個 server 時先 tools/list，看它真的提供哪些工具
const remoteTools = new Map();
function toolsOf(serverId) {
    if (!remoteTools.has(serverId)) {
        const p = rpc(serverId, 'tools/list', {}).then(r => new Set(r.tools.map(t => t.name)));
        p.catch(() => remoteTools.delete(serverId)); // 連線失敗下次再試
        remoteTools.set(serverId, p);
    }
    return remoteTools.get(serverId);
}

async function callRemote(serverId, toolName, args) {
    const result = await rpc(serverId, 'tools/call', { name: toolName, arguments: args });
    const text = result.content?.find(c => c.type === 'text')?.text ?? '';
    if (result.isError) {
        // server 端的錯誤內容是 {"code", "message", "hint"}（見 backend-py/mcp_servers/common.py）
        const json = text.slice(text.indexOf('{'));
        const err = (() => { try { return JSON.parse(json); } catch { return null; } })();
        throw new McpError(err?.code ?? -32603, err?.message ?? text, err?.hint ? { hint: err.hint } : undefined);
    }
    return result.structuredContent ?? JSON.parse(text);
}

async function transport(serverId, toolName, args) {
    if (MCP_SERVERS.find(s => s.id === serverId)?.live && (await toolsOf(serverId)).has(toolName)) {
        return callRemote(serverId, toolName, args);
    }
    await sleep(120 + Math.random() * 250);
    const handler = HANDLERS[`${serverId}/${toolName}`];
    if (!handler) throw new McpError(ERR.METHOD_NOT_FOUND, `${toolName} 沒有實作`);
    return handler(args);
}

const studentOr404 = (id) => {
    const s = db.allStudents().find(x => x.id === id);
    if (!s) throw new McpError(ERR.NOT_FOUND, `找不到學生 ${id}`, { hint: '先呼叫 list_students 取得正確的 student_id' });
    return s;
};

function performance_of(studentId, subject) {
    const list = db.attempts
        .filter(a => a.studentId === studentId && (!subject || a.subject === subject))
        .sort((a, b) => a.date.localeCompare(b.date));
    if (list.length === 0) return { average: null, trend: 'unknown', weakTopics: [], history: [], ...meta('records', { confidence: 0 }) };
    const average = Math.round(list.reduce((s, a) => s + a.score, 0) / list.length);
    const first = list[0].score, last = list[list.length - 1].score;
    const trend = last - first >= 5 ? 'up' : first - last >= 5 ? 'down' : 'flat';
    const counts = {};
    list.forEach(a => a.wrongTopics.forEach(t => { counts[t] = (counts[t] || 0) + 1; }));
    const weakTopics = Object.entries(counts).sort((a, b) => b[1] - a[1]).map(([topic, count]) => ({ topic, count }));
    // 筆數少時可信度低（第 6 週 P25：附上不確定性）
    const confidence = Math.min(1, list.length / 5);
    return { average, trend, weakTopics, history: list.map(a => ({ date: a.date, unit: a.unit, subject: a.subject, score: a.score })), ...meta('records', { confidence, sample_size: list.length }) };
}

const HANDLERS = {
    // Calendar：已經是真的 MCP server（backend-py/mcp_servers/calendar_server.py）

    // Learning Records
    'records/list_students': () => ({
        students: db.allStudents().map(({ id, name, grade, school, subjects, link }) => ({ id, name, grade, school, subjects, link })),
        ...meta('records'),
    }),
    'records/get_student_profile': ({ student_id }) => ({
        student: studentOr404(student_id),
        ...meta('records', { privacy_level: 'restricted_pii', audience: 'teacher_only' }),
    }),
    'records/invite_student': ({ name, grade = '國一', school = '', subjects = [], parent_name = '', student_account, teacher_name = '老師' }) => {
        const account = String(student_account).trim().toLowerCase();
        if (!String(name).trim()) throw new McpError(ERR.INVALID_PARAMS, '缺少學生姓名');
        const invites = db.readInvites();
        if (invites.some(i => i.to === account && i.status === 'pending')) {
            throw new McpError(-32013, `已經邀請過 ${account}，還在等學生回覆`, { hint: '請學生打開星星助教的信箱，按「接受」' });
        }
        const invite = {
            id: 'inv' + Date.now(), studentId: 's' + Date.now(), to: account,
            studentName: String(name).trim(), grade, school, subjects, parentName: parent_name,
            teacherName: teacher_name, createdAt: new Date().toISOString(), status: 'pending',
        };
        db.writeInvites([...invites, invite]);
        return { invite, ...meta('records') };
    },
    'records/get_student_performance': ({ student_id, subject }) => {
        studentOr404(student_id);
        return performance_of(student_id, subject);
    },
    'records/list_attempts': ({ student_id, limit = 20 }) => ({
        attempts: db.attempts.filter(a => a.studentId === student_id).slice(-limit),
        ...meta('records'),
    }),
    'records/start_class_session': ({ class_id, student_id }) => {
        studentOr404(student_id);
        const existing = db.classSessions.find(s => s.classId === class_id && s.studentId === student_id && !s.endedAt && class_id);
        if (existing) return { session: existing, ...meta('records', { idempotent_replay: true }) };
        const session = { id: 'sess' + Date.now(), classId: class_id || null, studentId: student_id, startedAt: new Date().toISOString(), endedAt: null };
        db.classSessions.push(session);
        return { session, ...meta('records') };
    },
    'records/end_class_session': ({ session_id, note = '' }) => {
        const s = db.classSessions.find(x => x.id === session_id);
        if (!s) throw new McpError(ERR.NOT_FOUND, `找不到上課紀錄 ${session_id}`);
        if (!s.endedAt) { s.endedAt = new Date().toISOString(); s.note = note; }
        const minutes = Math.max(1, Math.round((new Date(s.endedAt) - new Date(s.startedAt)) / 60000));
        return { session: s, minutes, ...meta('records') };
    },

    // Textbook Library、generate_questions、validate_question：已經是真的 MCP server（backend-py/mcp_servers/）

    // Question Bank（recommend_practice 要等 Learning Records server 有作答紀錄才做）
    'questions/recommend_practice': ({ student_id, count = 3 }) => {
        const perf = performance_of(student_id);
        const topics = perf.weakTopics.slice(0, count).map(w => w.topic);
        return { topics, questions: topics.map((t, i) => ({ id: `q-${student_id}-${i}`, topic: t, stem: `（示範）針對「${t}」的練習題 ${i + 1}` })), ...meta('questions') };
    },

    // Notify
    'notify/list_parents': () => ({
        parents: db.allStudents().map(s => {
            const sent = db.sentMessages.filter(m => m.studentId === s.id).sort((a, b) => a.at.localeCompare(b.at));
            const unpaid = db.payments.find(p => p.studentId === s.id && p.status !== 'paid');
            return {
                studentId: s.id, studentName: s.name, grade: s.grade,
                parentName: s.parent.name, lineLinked: s.parent.lineLinked,
                lastMessage: sent[sent.length - 1] || null,
                unpaid: unpaid ? { id: unpaid.id, amount: unpaid.amount, due: unpaid.due, month: unpaid.month } : null,
            };
        }),
        ...meta('notify'),
    }),
    'notify/list_messages': ({ student_id }) => {
        studentOr404(student_id);
        return { messages: db.sentMessages.filter(m => m.studentId === student_id).sort((a, b) => a.at.localeCompare(b.at)), ...meta('notify') };
    },
    'notify/draft_parent_report': ({ student_id, period = 'week' }) => {
        const s = studentOr404(student_id);
        const p = performance_of(student_id);
        const trendText = { up: '持續進步', down: '最近有點退步，需要多練習', flat: '表現穩定', unknown: '還沒有足夠的紀錄' }[p.trend];
        const weak = p.weakTopics.slice(0, 2).map(w => w.topic).join('、');
        const text = `${s.parent.name}您好，這是${s.name}${period === 'week' ? '本週' : '本月'}的學習狀況：\n` +
            `・平均分數 ${p.average ?? '—'} 分，${trendText}。\n` +
            (weak ? `・接下來會加強：${weak}。\n` : '') +
            `・在家可以請孩子打開星星助教 APP 複習錯題。\n有任何問題歡迎回覆，謝謝！`;
        // 資料最小化：只帶這位學生自己的數字，不帶全班排名或其他學生
        return { student_id, to: s.parent.name, lineLinked: s.parent.lineLinked, text, ...meta('notify', { data_minimized: true }) };
    },
    'notify/list_payment_status': ({ month }) => ({
        payments: db.payments.filter(p => p.month === month).map(p => ({ ...p, studentName: db.students.find(s => s.id === p.studentId)?.name, lineLinked: db.students.find(s => s.id === p.studentId)?.parent.lineLinked })),
        ...meta('notify'),
    }),
    'notify/send_payment_reminder': ({ payment_id }) => {
        const p = db.payments.find(x => x.id === payment_id);
        if (!p) throw new McpError(ERR.NOT_FOUND, `找不到繳費紀錄 ${payment_id}`);
        if (p.status === 'paid') throw new McpError(-32011, '這筆已經繳過了，不需要提醒');
        const s = studentOr404(p.studentId);
        if (!s.parent.lineLinked) throw new McpError(-32012, `${s.parent.name}還沒綁定 LINE`, { hint: '請家長先加 TeaTime LINE 官方帳號' });
        p.remindedAt = new Date().toISOString();
        const text = `${s.parent.name}您好，提醒您${s.name} ${p.month.slice(5)} 月的學費 ${p.amount.toLocaleString()} 元，繳費期限是 ${new Date(p.due).toLocaleDateString('zh-TW')}。已繳費請忽略此訊息，謝謝！`;
        db.sentMessages.push({ at: p.remindedAt, studentId: s.id, kind: 'payment', text });
        return { sent: true, channel: 'LINE(mock)', text, ...meta('notify') };
    },
    'notify/send_line_message': ({ student_id, text }) => {
        const s = studentOr404(student_id);
        if (!s.parent.lineLinked) throw new McpError(-32012, `${s.parent.name}還沒綁定 LINE`);
        const at = new Date().toISOString();
        db.sentMessages.push({ at, studentId: s.id, kind: 'message', text });
        return { sent: true, channel: 'LINE(mock)', ...meta('notify') };
    },
};

export function getSentMessages(studentId) {
    return db.sentMessages.filter(m => !studentId || m.studentId === studentId);
}
