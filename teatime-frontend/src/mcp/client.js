// ======================================================================
// 檔案：teatime-frontend/src/mcp/client.js
// 這是什麼：老師端網頁的「MCP Client」。所有頁面要資料，都是 callTool(server, tool, args) 經過這裡，
//          用 JSON-RPC 2.0 打到後端的 MCP server（/api/mcp/<server>/mcp）。
// 這個檔案的區塊（往下依序）：
//   1. 錯誤碼 ERR、McpError
//   2. 目前登入的人（actor）：每次呼叫都放進 _meta
//   3. 瀏覽器端稽核紀錄
//   4. 唯讀工具快取
//   5. rpc()：真正送出 JSON-RPC 請求
//   6. listTools()：tools/list 能力探索
//   7. callTool()：先在 client 端檢查權限 → 查快取 → 呼叫 → 寫稽核
//   8. listCapabilities()：tools／resources／prompts 三種能力（AI 助理頁的「工具清單」用）
// 對應課程（PPT）：
//   【第 7 週 P5–P7】Client 的角色：能力探索、呼叫工具、管理結果
//   【第 5 週 P8–P9】tools/list、tools/call 的 JSON-RPC 格式
//   【第 5 週 P31】身分放在 _meta 傳給 server
//   【第 9 週 P39–P40】Client 端安全：client 先擋一次（UX），server 一定會再檢查一次（真正的安全）
//   【第 10 週 P31】快取；【第 9 週 P36】稽核
// ======================================================================
// 前端唯一的「MCP Client」入口：用 JSON-RPC 2.0 呼叫後端的 MCP server（Streamable HTTP，/api/mcp/<id>/mcp）。
// 頁面只要 callTool(server, tool, args)，不用管連線細節。
//
// 課堂上講的幾件事：
// - 第 6 週 P4：工具清單、schema、誰能用都從 server 的 tools/list 拿（_meta 裡的 teatime/roles、teatime/requiresApproval）
// - 第 5 週 P31：呼叫者是誰（actor）、老師按過核准沒有，放在請求的 _meta 帶給 server；server 會再檢查一次
// - 第 6 週 P7：標準錯誤碼，錯誤附 hint
// - 第 9 週 P36–P37：每次呼叫都寫稽核紀錄（這裡是瀏覽器這邊的紀錄；server 那邊另有一份，存在資料庫）
// - 第 10 週 P31：唯讀工具快取 30 秒，寫入後清掉同一個 server 的快取

import { PLANNED_TOOLS } from './catalog.js';

export const ERR = {
    INVALID_PARAMS: -32602,
    METHOD_NOT_FOUND: -32601,
    INTERNAL: -32603,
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

// ---------- 目前登入的人 ----------
// teacher: { role, id: 't01' }；parent: { role, id, student_id }（家長只看自己的孩子）
// 用 Google 登入的人多一個 session（後端簽名的登入憑證），server 以憑證裡的身分為準
let actor = { role: 'teacher', id: 't01' };
export function setActor(a) { actor = a; cache.clear(); }
export function getActor() { return actor; }

// ---------- 稽核紀錄（瀏覽器端） ----------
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
export function refreshServer(serverId) {
    for (const key of cache.keys()) if (key.startsWith(serverId + '/')) cache.delete(key);
}

// ---------- JSON-RPC ----------
let rpcSeq = 0;
// 【第 5 週 P8–P9】送出一個 JSON-RPC 2.0 請求：{ jsonrpc: '2.0', id, method, params }
async function rpc(serverId, method, params) {
    let res;
    try {
        res = await fetch(`/api/mcp/${serverId}/mcp`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
            body: JSON.stringify({ jsonrpc: '2.0', id: ++rpcSeq, method, params }),
        });
    } catch {
        console.warn('[TeaTime] 連不到 MCP server', serverId);
        throw new McpError(ERR.INTERNAL, '連不到伺服器，請稍後再試。');
    }
    const body = await res.json().catch(() => null);
    if (!res.ok || !body) { console.warn('[TeaTime] MCP server 回應錯誤', serverId, res.status); throw new McpError(ERR.INTERNAL, '系統發生問題，請稍後再試。'); }
    if (body.error) throw new McpError(body.error.code, body.error.message, body.error.data);
    return body.result;
}

// ---------- 可發現性：tools/list ----------
const toolLists = new Map();
/** 某個 server 提供的工具（含 schema、誰能用、要不要核准）。同一個 server 只問一次。 */
// 【第 7 週 P7 能力探索、第 6 週 P4 可發現性】工具清單從 server 問來，不寫死在前端
export function listTools(serverId) {
    if (!toolLists.has(serverId)) {
        const p = rpc(serverId, 'tools/list', {}).then(r => r.tools.map(t => ({
            server: serverId,
            name: t.name,
            description: t.description,
            inputSchema: t.inputSchema,
            annotations: t.annotations || {},
            roles: t._meta?.['teatime/roles'] || [],
            requiresApproval: !!t._meta?.['teatime/requiresApproval'],
        })));
        p.catch(() => toolLists.delete(serverId)); // 連線失敗下次再試
        toolLists.set(serverId, p);
    }
    return toolLists.get(serverId);
}

/**
 * 呼叫一個 MCP 工具。
 * @param {string} serverId   server id（calendar、records、library、questions、notify）
 * @param {string} toolName   工具名稱
 * @param {object} args       參數
 * @param {object} [opts]     { approved: true } 表示老師已經按過核准
 */
// 【第 7 週 P20】頁面呼叫工具的唯一入口
export async function callTool(serverId, toolName, args = {}, opts = {}) {
    const started = performance.now();
    const base = { id: ++rpcSeq, at: new Date().toISOString(), role: actor.role, server: serverId, tool: toolName, args };
    try {
        if (PLANNED_TOOLS.some(t => t.server === serverId && t.name === toolName)) {
            throw new McpError(ERR.METHOD_NOT_FOUND, `${toolName} 還沒實作（規劃中）`, { hint: '這個功能還在準備中' });
        }
        const tool = (await listTools(serverId)).find(t => t.name === toolName);
        if (!tool) throw new McpError(ERR.METHOD_NOT_FOUND, `找不到工具 ${serverId}/${toolName}`);
        // 先在瀏覽器擋一次（畫面反應比較快），server 還會再檢查一次，所以改這裡也繞不過去
        if (!tool.roles.includes(actor.role)) throw new McpError(ERR.FORBIDDEN, `角色「${actor.role}」不能呼叫 ${toolName}`);
        if (tool.requiresApproval && !opts.approved) throw new McpError(ERR.APPROVAL_REQUIRED, `${toolName} 需要老師核准後才能執行`);

        const readOnly = tool.annotations.readOnlyHint;
        const cacheKey = `${serverId}/${toolName}/${JSON.stringify(args)}`;
        const hit = readOnly && cache.get(cacheKey);
        const cacheHit = !!hit && Date.now() - hit.t < CACHE_TTL_MS;
        let result;
        if (cacheHit) {
            result = hit.v;
        } else {
            result = await callRemote(serverId, toolName, args, opts);
            if (readOnly) cache.set(cacheKey, { t: Date.now(), v: result });
            else refreshServer(serverId);
        }
        writeAudit({ ...base, ok: true, cacheHit, approved: !!opts.approved, ms: Math.round(performance.now() - started) });
        return result;
    } catch (e) {
        const err = e instanceof McpError ? e : new McpError(ERR.INTERNAL, e.message || '內部錯誤');
        writeAudit({ ...base, ok: false, code: err.code, error: err.message, ms: Math.round(performance.now() - started) });
        throw err;
    }
}

// 【第 5 週 P31】_meta 帶身分（actor）、核准（approved）、Google 登入憑證（session）
async function callRemote(serverId, toolName, args, opts) {
    const { session, ...claimed } = actor;
    const _meta = { 'teatime/actor': claimed, 'teatime/approved': !!opts.approved, ...(session && { 'teatime/session': session }) };
    const result = await rpc(serverId, 'tools/call', { name: toolName, arguments: args, _meta });
    const text = result.content?.find(c => c.type === 'text')?.text ?? '';
    if (result.isError) {
        // server 的錯誤內容是 {"code", "message", "hint"}（backend-py/mcp_servers/common.py 的 fail()）
        const err = (() => { try { return JSON.parse(text.slice(text.indexOf('{'))); } catch { return null; } })();
        throw new McpError(err?.code ?? ERR.INTERNAL, err?.message ?? text, err?.hint ? { hint: err.hint } : undefined);
    }
    return result.structuredContent ?? JSON.parse(text);
}

/** 某個 server 的三種能力（第 5 週）：tools、resources（含範本）、prompts。給「工具清單」頁用。 */
// 【第 5 週 P18】一個 server 的三種能力：tools、resources、prompts
export async function listCapabilities(serverId) {
    const safe = (p, key) => p.then(r => r[key] || []).catch(() => []);
    const [tools, resources, templates, prompts] = await Promise.all([
        listTools(serverId),
        safe(rpc(serverId, 'resources/list', {}), 'resources'),
        safe(rpc(serverId, 'resources/templates/list', {}), 'resourceTemplates'),
        safe(rpc(serverId, 'prompts/list', {}), 'prompts'),
    ]);
    return { tools, resources: [...resources.map(r => r.uri), ...templates.map(t => t.uriTemplate)], prompts };
}
