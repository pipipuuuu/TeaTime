import React, { useRef, useState, useEffect } from 'react';
import { Send, Bot, Wrench, ScrollText, ListTree, CheckCircle2, XCircle, Zap, ShieldCheck, Sparkles } from 'lucide-react';
import { callTool } from '../../mcp/client.js';
import { MCP_SERVERS, listToolsForRole } from '../../mcp/catalog.js';
import { useAuditLog } from '../../mcp/useTool.js';
import { PageHeader, Btn, ApprovalDialog, fmtDate, fmtTime } from './ui.jsx';

// 老師的 AI 助理：MCP 整合的核心。
// 流程：tools/list 探索 → 選工具 → tools/call → 整理回答；
// 會改資料或對外送出的工具，執行前一定先問老師（Elicitation）。
//
// 現在是「示範模式」：用簡單的規則代替 LLM 選工具，讓前端流程先跑起來。
// 之後把 planWithRules() 換成 LLM（Cloudflare Llama 3.3 70B / Claude）回傳的 tool_calls 即可。

const EXAMPLES = [
    '誰最需要加強？',
    '王大同最近的弱點是什麼？',
    '這週有哪些課？',
    '哪些家長還沒繳費？',
    '幫林小明排明天晚上 6 點的數學補課',
];

export default function AssistantView() {
    const [tab, setTab] = useState('chat');
    return (
        <div className="max-w-5xl mx-auto h-full flex flex-col">
            <PageHeader title="AI 助理" desc="用說的請 AI 查學生、排課、通知家長；AI 透過 MCP 工具做事，你可以看到每一步">
                <div className="flex gap-1 bg-white border border-[#B3B0A6] rounded-full p-1">
                    {[['chat', Bot, '對話'], ['tools', ListTree, '工具清單'], ['audit', ScrollText, '稽核紀錄']].map(([id, Icon, label]) => (
                        <button key={id} onClick={() => setTab(id)}
                                className={`flex items-center gap-1 px-3 py-1.5 rounded-full text-xs font-sans ${tab === id ? 'bg-[#8299A8] text-white' : 'text-[#5D5963]'}`}>
                            <Icon className="w-3.5 h-3.5" />{label}
                        </button>
                    ))}
                </div>
            </PageHeader>
            {tab === 'chat' && <Chat />}
            {tab === 'tools' && <ToolCatalog />}
            {tab === 'audit' && <AuditLog />}
        </div>
    );
}

// ---------------- 對話 ----------------
function Chat() {
    const [messages, setMessages] = useState([
        { role: 'assistant', text: '老師好！我可以幫你查學生成效、看課表、排課、整理繳費狀況。下面有幾個範例可以點。' },
    ]);
    const [input, setInput] = useState('');
    const [busy, setBusy] = useState(false);
    const [approval, setApproval] = useState(null);
    const endRef = useRef(null);

    useEffect(() => { endRef.current?.scrollIntoView({ behavior: 'smooth' }); }, [messages]);

    const askApproval = (req) => new Promise(resolve => setApproval({ ...req, resolve }));

    const send = async (text) => {
        const q = (text ?? input).trim();
        if (!q || busy) return;
        setInput('');
        setBusy(true);
        const trace = [];
        const turnId = Date.now();
        setMessages(m => [...m, { role: 'user', text: q }, { role: 'assistant', id: turnId, text: '', trace, pending: true }]);
        const update = (patch) => setMessages(m => m.map(x => x.id === turnId ? { ...x, ...patch, trace: [...trace] } : x));
        const step = (s) => { trace.push(s); update({}); };

        try {
            const answer = await runAgent(q, { step, askApproval });
            update({ text: answer, pending: false });
        } catch (e) {
            update({ text: `抱歉，執行時發生錯誤：${e.message}`, pending: false });
        } finally {
            setBusy(false);
        }
    };

    return (
        <div className="flex-1 min-h-0 morandi-card flex flex-col">
            <div className="flex-1 overflow-auto p-4 space-y-4">
                {messages.map((m, i) => (
                    <div key={i} className={`flex ${m.role === 'user' ? 'justify-end' : 'justify-start'}`}>
                        <div className={`max-w-[85%] ${m.role === 'user' ? 'bg-[#8299A8] text-white' : 'bg-[#F4F4F1] text-[#5D5963]'} rounded-2xl px-4 py-2.5`}>
                            {m.trace?.length > 0 && <Trace steps={m.trace} />}
                            {m.pending && !m.text ? <span className="text-sm font-sans text-[#B3B0A6]">思考中…</span> : (
                                <div className="text-sm font-sans whitespace-pre-wrap leading-relaxed">{m.text}</div>
                            )}
                        </div>
                    </div>
                ))}
                <div ref={endRef} />
            </div>
            <div className="border-t border-[#E8E6E1] p-3">
                <div className="flex flex-wrap gap-1.5 mb-2">
                    {EXAMPLES.map(e => (
                        <button key={e} onClick={() => send(e)} disabled={busy}
                                className="text-xs font-sans border border-[#B3B0A6] rounded-full px-2.5 py-1 text-[#5D5963] hover:bg-[#F4F4F1] disabled:opacity-50">{e}</button>
                    ))}
                </div>
                <form className="flex gap-2" onSubmit={e => { e.preventDefault(); send(); }}>
                    <input value={input} onChange={e => setInput(e.target.value)} placeholder="例如：陳怡君最近表現怎麼樣？"
                           className="flex-1 border border-[#B3B0A6] rounded-lg px-3 py-2 text-sm font-sans focus:outline-none focus:border-[#8299A8]" />
                    <Btn type="submit" disabled={busy}><Send className="w-4 h-4" /></Btn>
                </form>
                <div className="text-[11px] font-sans text-[#B3B0A6] mt-1.5 flex items-center gap-1">
                    <Sparkles className="w-3 h-3" />示範模式：目前用規則選工具，之後換成 LLM 決定要呼叫哪些 MCP 工具。
                </div>
            </div>
            <ApprovalDialog
                request={approval}
                onApprove={() => { approval.resolve(true); setApproval(null); }}
                onCancel={() => { approval.resolve(false); setApproval(null); }}
            />
        </div>
    );
}

function Trace({ steps }) {
    return (
        <div className="mb-2 space-y-1">
            {steps.map((s, i) => (
                <div key={i} className="flex items-start gap-1.5 text-[11px] font-mono text-[#8299A8]">
                    {s.kind === 'discover' && <ListTree className="w-3 h-3 mt-0.5 flex-shrink-0" />}
                    {s.kind === 'call' && (s.ok === false ? <XCircle className="w-3 h-3 mt-0.5 flex-shrink-0 text-[#BA8781]" /> : s.ok ? <CheckCircle2 className="w-3 h-3 mt-0.5 flex-shrink-0 text-[#9CB39E]" /> : <Wrench className="w-3 h-3 mt-0.5 flex-shrink-0 animate-pulse" />)}
                    {s.kind === 'approval' && <ShieldCheck className="w-3 h-3 mt-0.5 flex-shrink-0" />}
                    {s.kind === 'verify' && <Zap className="w-3 h-3 mt-0.5 flex-shrink-0" />}
                    <span className="break-all">{s.text}</span>
                </div>
            ))}
        </div>
    );
}

// ---------------- Agent ----------------
async function runAgent(q, { step, askApproval }) {
    const tools = listToolsForRole('teacher');
    step({ kind: 'discover', text: `tools/list → 老師可用 ${tools.length} 個工具（${MCP_SERVERS.length} 個 server）` });

    const call = async (server, tool, args, opts) => {
        const s = { kind: 'call', text: `tools/call ${server}/${tool} ${JSON.stringify(args)}` };
        step(s);
        try {
            const r = await callTool(server, tool, args, opts);
            s.ok = true;
            step({ kind: 'verify', text: `  ↳ 成功（資料時間 ${r._meta?.last_updated?.slice(11, 19) || '—'}）` });
            return r;
        } catch (e) {
            s.ok = false;
            step({ kind: 'verify', text: `  ↳ 錯誤 ${e.code}：${e.message}` });
            throw e;
        }
    };

    const { students } = await call('records', 'list_students', {});
    const named = students.find(s => q.includes(s.name) || q.includes(s.name.slice(1)));

    // 排課（會改資料 → 要核准）
    if (/排|補課|加課|約/.test(q)) {
        if (!named) return '要幫哪一位學生排課呢？請說出學生的名字。';
        const start = parseWhen(q);
        const end = new Date(start.getTime() + 90 * 60000);
        const subject = ['數學', '國文', '社會', '英文'].find(s => q.includes(s)) || named.subjects[0];
        const args = { student_id: named.id, subject, title: `${subject}補課`, start: start.toISOString(), end: end.toISOString(), mode: 'online' };
        step({ kind: 'approval', text: 'create_class 會修改課表 → 先詢問老師（Elicitation）' });
        const ok = await askApproval({ server: 'calendar', tool: 'create_class', args,
            summary: `AI 想幫 ${named.name} 新增一堂課，要執行嗎？`,
            preview: `${subject}補課\n${start.toLocaleString('zh-TW', { dateStyle: 'medium', timeStyle: 'short' })}（90 分鐘，線上）` });
        if (!ok) { step({ kind: 'approval', text: '老師取消 → 不執行' }); return '好的，先不排。'; }
        try {
            await call('calendar', 'create_class', args, { approved: true });
            return `已經幫 ${named.name} 排好 ${fmtDate(args.start)} ${fmtTime(args.start)} 的${subject}補課，星星助教 APP 會提醒他。`;
        } catch (e) {
            return `沒有排成功：${e.message}${e.data?.hint ? `\n建議：${e.data.hint}` : ''}`;
        }
    }

    // 某位學生的弱點／表現
    if (named) {
        const p = await call('records', 'get_student_performance', { student_id: named.id });
        const r = await call('questions', 'recommend_practice', { student_id: named.id, count: 3 });
        const trend = { up: '最近在進步', down: '最近有退步', flat: '表現持平', unknown: '紀錄還不夠多' }[p.trend];
        const weak = p.weakTopics.slice(0, 3).map(w => `${w.topic}（錯 ${w.count} 次）`).join('、') || '沒有明顯的弱點';
        const lowConf = p._meta.confidence < 0.6 ? `\n（只有 ${p._meta.sample_size} 筆紀錄，判斷僅供參考）` : '';
        return `${named.name} 平均 ${p.average} 分，${trend}。\n最常錯：${weak}。\n建議下次練習：${r.topics.join('、') || '—'}。${lowConf}`;
    }

    // 全班誰最需要加強
    if (/誰|哪位|最需要|加強|全班/.test(q) && !/繳|錢|學費/.test(q)) {
        const rows = [];
        for (const s of students) {
            const p = await call('records', 'get_student_performance', { student_id: s.id });
            rows.push({ name: s.name, avg: p.average ?? 0, trend: p.trend, top: p.weakTopics[0]?.topic });
        }
        rows.sort((a, b) => a.avg - b.avg);
        const top = rows.slice(0, 2);
        return `最需要加強的是：\n` + top.map(r => `・${r.name}：平均 ${r.avg} 分，最常錯「${r.top || '—'}」`).join('\n') +
            `\n\n要我幫他們排補課，或草擬家長報告嗎？`;
    }

    // 課表
    if (/課|行事曆|今天|明天|這週|本週/.test(q)) {
        const from = new Date(); from.setHours(0, 0, 0, 0);
        const to = new Date(from); to.setDate(to.getDate() + (/今天/.test(q) ? 1 : 7));
        const { classes } = await call('calendar', 'list_classes', { date_from: from.toISOString(), date_to: to.toISOString() });
        if (classes.length === 0) return '這段時間沒有排課。';
        return `共有 ${classes.length} 堂課：\n` + classes.map(c => `・${fmtDate(c.start)} ${fmtTime(c.start)} ${c.studentName}｜${c.subject}・${c.title}`).join('\n');
    }

    // 繳費
    if (/繳|錢|學費|費用/.test(q)) {
        const nm = new Date(); nm.setMonth(nm.getMonth() + 1, 1);
        const month = `${nm.getFullYear()}-${String(nm.getMonth() + 1).padStart(2, '0')}`;
        const { payments } = await call('notify', 'list_payment_status', { month });
        const unpaid = payments.filter(p => p.status !== 'paid');
        if (unpaid.length === 0) return '大家都繳了！';
        return `${month} 還沒繳的有 ${unpaid.length} 位：\n` + unpaid.map(p => `・${p.studentName} ${p.amount.toLocaleString()} 元${p.lineLinked ? '' : '（家長未綁 LINE）'}`).join('\n') +
            '\n\n要提醒的話，到「家長通知 → 繳費提醒」按「傳提醒」，送出前會再請你確認。';
    }

    return '這個問題我還不知道要用哪個工具。可以問我學生成效、課表、排課或繳費狀況。';
}

// 很簡單的時間解析（示範用）
function parseWhen(q) {
    const d = new Date();
    if (q.includes('後天')) d.setDate(d.getDate() + 2);
    else if (q.includes('明天')) d.setDate(d.getDate() + 1);
    const m = q.match(/(\d{1,2})\s*點/);
    let h = m ? Number(m[1]) : 19;
    if (/晚上|下午/.test(q) && h < 12) h += 12;
    d.setHours(h, 0, 0, 0);
    return d;
}

// ---------------- 工具清單 ----------------
function ToolCatalog() {
    return (
        <div className="flex-1 min-h-0 overflow-auto space-y-4 pb-4">
            <div className="text-sm font-sans text-[#8299A8]">
                這是 TeaTime 規劃的 {MCP_SERVERS.length} 個 MCP Server。每個工具都有 JSON Schema 和 annotations，
                AI 用 <code className="font-mono">tools/list</code> 就能自己找到（可發現性，第 6 週）。
            </div>
            {MCP_SERVERS.map(s => (
                <div key={s.id} className="morandi-card p-4">
                    <div className="flex flex-wrap items-center gap-2 mb-1">
                        <span className="w-2.5 h-2.5 rounded-full" style={{ backgroundColor: s.color }} />
                        <span className="font-bold text-[#5D5963]">{s.name}</span>
                        <span className="text-sm text-[#8299A8]">{s.zh}</span>
                    </div>
                    <div className="text-xs font-sans text-[#B3B0A6] mb-3">{s.purpose}｜給：{s.clients.join('、')}</div>
                    <div className="space-y-1.5">
                        {s.tools.map(t => (
                            <div key={t.name} className="flex flex-wrap items-center gap-1.5 text-sm font-sans">
                                <code className="font-mono text-[#5D5963] bg-[#F4F4F1] rounded px-1.5">{t.name}</code>
                                <span className="text-[#5D5963]/80">{t.description}</span>
                                {t.annotations?.readOnlyHint && <Tag color="#9CB39E">唯讀</Tag>}
                                {t.requiresApproval && <Tag color="#BA8781">需核准</Tag>}
                                {t.planned && <Tag color="#B3B0A6">規劃中</Tag>}
                                <Tag color="#8299A8">{t.allowedRoles.map(r => ({ teacher: '老師', student: '學生', parent: '家長' }[r])).join('/')}</Tag>
                            </div>
                        ))}
                        {s.resources.map(r => (
                            <div key={r.uri} className="flex flex-wrap items-center gap-1.5 text-sm font-sans">
                                <Tag color="#E5D298">resource</Tag><code className="font-mono text-xs text-[#5D5963]">{r.uri}</code><span className="text-[#5D5963]/80">{r.name}</span>
                            </div>
                        ))}
                        {s.prompts.map(p => (
                            <div key={p.name} className="flex flex-wrap items-center gap-1.5 text-sm font-sans">
                                <Tag color="#A89BB0">prompt</Tag><code className="font-mono text-xs text-[#5D5963]">{p.name}</code><span className="text-[#5D5963]/80">{p.description}</span>
                            </div>
                        ))}
                    </div>
                </div>
            ))}
        </div>
    );
}

function Tag({ color, children }) {
    return <span className="text-[10px] font-sans rounded-full px-1.5 py-0.5 border" style={{ color, borderColor: color + '66', backgroundColor: color + '14' }}>{children}</span>;
}

// ---------------- 稽核紀錄 ----------------
function AuditLog() {
    const log = useAuditLog();
    const hits = log.filter(l => l.cacheHit).length;
    return (
        <div className="flex-1 min-h-0 morandi-card p-4 overflow-auto">
            <div className="text-sm font-sans text-[#8299A8] mb-3">
                每一次 MCP 工具呼叫都會留下紀錄：誰、什麼時候、呼叫什麼、有沒有核准、花多久（第 9 週稽核日誌）。
                目前共 {log.length} 筆，快取命中 {hits} 筆（第 10 週快取）。
            </div>
            {log.length === 0 ? <div className="text-sm text-[#B3B0A6] font-sans">還沒有紀錄，到其他頁面操作看看。</div> : (
                <table className="w-full text-xs font-mono">
                    <thead>
                        <tr className="text-left text-[#8299A8] border-b border-[#E8E6E1]">
                            <th className="py-1.5">時間</th><th>角色</th><th>工具</th><th>結果</th><th>ms</th>
                        </tr>
                    </thead>
                    <tbody>
                        {log.map(l => (
                            <tr key={l.id} className="border-b border-[#F4F4F1] text-[#5D5963]">
                                <td className="py-1.5">{l.at.slice(11, 19)}</td>
                                <td>{l.role}</td>
                                <td className="break-all">{l.server}/{l.tool}</td>
                                <td>
                                    {l.ok ? <span className="text-[#9CB39E]">ok{l.cacheHit ? ' (cache)' : ''}{l.approved ? ' ✔核准' : ''}</span>
                                        : <span className="text-[#BA8781]">{l.code} {l.error}</span>}
                                </td>
                                <td>{l.ms}</td>
                            </tr>
                        ))}
                    </tbody>
                </table>
            )}
        </div>
    );
}
