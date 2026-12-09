// ======================================================================
// 檔案：teatime-frontend/src/homework/coordinator.js
// 這是什麼：課後複習出題的「代理協調器」（System 2）。
//          出題代理（AI）出 5 題 → 交給 Question Bank MCP 的 review_questions 審查
//          （程式規則：計算題驗算、選項／解析一致、題目不重複；驗證代理：另一個 AI 看不到答案，獨立解題）
//          → 有錯的題目照問題清單請出題代理直接改一次（不是整題重出）→ 再驗證一次 → 改不掉的標紅，老師修正前不能發布。
//          以前是「退回重出兩輪＋再改兩輪」，最多要呼叫十幾次 AI，太慢；出題時已經照出題表分好每題考哪一項，改一次就夠。
// 為什麼：Verification Log「下課自動出題把 (−3)+(−2) 的答案標成 −7」：AI 不會真的算，改 prompt 只能降低機率，
//          要由 AI 以外的角色檢查才擋得住。sys1 模式不跑這裡（照舊直接用 AI 的題目），方便 demo 兩者差別。
// 用到的 MCP 工具：questions/review_questions
// 對應課程（PPT）：【第 11 週 P41 協調者】【第 11 週 P44 專業團隊：出題和審查分開】【期末 System 2 驗證流程】
// ======================================================================
import { callTool, refreshServer } from '../mcp/client.js';
import { generateQuestions, repairQuestions, lastMadeBy } from './ai.js';
import { checkQuestions } from './prompts.js';

// 只有這些「提醒」也交給出題代理改（其他提醒多半是程式比對的猜測，留給老師看就好，不另外花一次 AI）
const FIXABLE_WARN = /和標示的答案|沒有正確|都不對|不屬於|相反詞|只差一個字母|洩漏答案|拆開的字母|資訊不足|沒有提供足夠|無法判斷|條件不足|沒有交代|看不出|看圖|不只一個|兩個以上|也正確|也可以是|也說得通|同一種考法|幾乎一樣|四個選項完全相同|有中文也有英文|題目裡就寫了正確答案|簡體字|外文字/;

/** 請 Question Bank MCP 審查一份題目（程式規則＋驗證代理）。回傳 { results:[{index, valid, checks}], passed, failed } */
export async function reviewQuestions({ subject, materialId, questions, useAgent = true, noFix = [], madeBy = '' }) {
    // noFix[i] 為 true：老師按過「還原」的題目，不要再自動修正
    const qs = questions.map((q, i) => ({ type: q.type, q: q.q, options: q.options, answer: q.answer, accept: q.accept, explain: q.explain, point: q.point,
        ...(noFix[i] ? { no_fix: true } : {}) }));
    refreshServer('questions'); // 每次都重新審查，不用 30 秒內的快取結果（規則或驗證代理的判斷可能已經不同）
    // made_by：出題的 AI，驗證代理會用另一個 AI 驗（交叉驗證）
    return callTool('questions', 'review_questions', { questions: qs, subject: subject || '', material_id: materialId || null, use_agent: useAgent, made_by: madeBy || '' });
}

/**
 * 把 MCP 自動修正的結果套到題目上（計算題答案標錯、解析算錯：程式有把握的才會修）。
 * 回傳 { questions（修正後）, fixes：每題 null 或 { changes（改了什麼）, before（修正前的題目，給「還原」用） } }
 */
export function applyFixes(questions, review) {
    const fixes = questions.map(() => null);
    const out = questions.map((q, i) => {
        const f = review?.results?.[i]?.fixed;
        if (!f) return q;
        fixes[i] = { changes: f.changes, before: q };
        return { ...q, ...f.question };
    });
    return { questions: out, fixes };
}
// 同一題修了兩次（例如退回重出後又修一次）：說明接起來，「還原」回到最早的版本
const mergeFix = (a, b) => (!b ? a : !a ? b : { changes: [...a.changes, ...b.changes], before: a.before });

/** 一題沒過的原因（只列 error） */
export const errorsOf = (r) => (r?.checks || []).filter(c => c.level === 'error').map(c => c.detail || c.rule);
/** 一題要注意的地方（warning） */
export const warningsOf = (r) => (r?.checks || []).filter(c => c.level === 'warning').map(c => c.detail || c.rule);

// 給反思日誌用：每一輪擋下了哪幾題、為什麼
const snapshot = (round, questions, review) => ({
    round, at: Date.now(), passed: review.passed, failed: review.failed, fixed: review.fixed || 0, agent: !!review.agent?.ran,
    rejected: review.results.filter(r => !r.valid).map(r => {
        const q = questions[r.index];
        const ans = q.type === 'choice' ? `${'ABCD'[q.answer] ?? '?'}. ${q.options[q.answer] ?? ''}` : q.accept.join(' 或 ');
        return { index: r.index, q: q.q, answer: ans, reasons: errorsOf(r) };
    }),
});

/** 每一題的問題清單：前端程式檢查（checkQuestions）＋ MCP 審查的錯誤和提醒。「第 2 題和第 4 題幾乎一樣」算在後面那題 */
export function issuesOf(questions, review, focus) {
    const out = questions.map(() => []);
    const base = checkQuestions(questions, true, focus);
    for (const t of [...base.blocks, ...base.warns.filter(w => FIXABLE_WARN.test(w))]) {
        const m = String(t).match(/^第\s*(\d+)\s*題(?:和第\s*(\d+)\s*題)?/);
        if (m) out[Number(m[2] || m[1]) - 1]?.push(t);
    }
    (review?.results || []).forEach(r => out[r.index]?.push(...errorsOf(r), ...warningsOf(r).filter(w => FIXABLE_WARN.test(w))));
    return out.map(list => [...new Set(list)]);
}

/**
 * 出題（照出題表）→ 審查 → 有問題的直接改一次 → 再審查。onStep(訊息) 用來在畫面上顯示目前在哪一步。
 * 程式有把握的錯（計算題答案、解析）MCP 會直接修好，不用退回；修不了的才退回出題代理重出。
 * 回傳 { title, questions, review（最後一次審查結果）, fixes（每題自動修正了什麼）, log（每一輪的紀錄） }
 */
export async function coordinateQuestions({ subject, focus, material, materialId, avoid }, onStep) {
    onStep?.('出題代理照出題表出題中…');
    const first = await generateQuestions({ subject, focus, material, avoid });
    let questions = first.questions;
    onStep?.('驗證中（程式驗算＋驗證代理獨立解題）…');
    const madeBy = first.madeBy || '';
    let review = await reviewQuestions({ subject, materialId, questions, madeBy });
    let fixes;
    ({ questions, fixes } = applyFixes(questions, review));
    const log = [snapshot(0, questions, review)];

    // 系統已經知道哪裡不對，就不要丟給老師自己改：把有錯的題目和問題清單交給出題代理改一次，改完再驗證一次。
    // 問題變少的題目才換上（標綠色「已自動修正」，老師可以還原）；沒變好的換回原本的，改不掉的才留給老師
    const issues = issuesOf(questions, review, focus);
    const bad = issues.map((list, i) => (list.length ? i : -1)).filter(i => i >= 0);
    if (bad.length) {
        onStep?.(`系統檢查找到 ${bad.length} 題有問題，請出題代理直接改…`);
        let repaired = null;
        try { repaired = await repairQuestions({ subject, focus, material, items: bad.map(i => ({ q: questions[i], issues: issues[i] })) }); }
        catch { /* 改失敗：問題照樣列給老師看 */ }
        if (repaired?.some(Boolean)) {
            const cand = questions.map((q, i) => (bad.includes(i) && repaired[bad.indexOf(i)]) || q);
            onStep?.('驗證改過的題目…');
            const rv = await reviewQuestions({ subject, materialId, questions: cand, madeBy: lastMadeBy() || madeBy });
            const cf = applyFixes(cand, rv);
            const after = issuesOf(cf.questions, rv, focus);
            const better = bad.filter(i => cand[i] !== questions[i] && rv.results[i]?.valid !== false && after[i].length < issues[i].length);
            if (better.length) {
                // 沒變好的換回原本的題目，驗證結果也用原本那一份（不用再驗證一次）
                const results = rv.results.map((r, i) => (bad.includes(i) && !better.includes(i) ? { ...review.results[i], index: i } : r));
                review = { ...rv, results, passed: results.filter(r => r.valid).length, failed: results.filter(r => !r.valid).length };
                fixes = fixes.map((f, i) => {
                    if (!better.includes(i)) return f;
                    const auto = { changes: [`依系統檢查自動改寫（原本的問題：${issues[i].map(t => String(t).replace(/^第\s*\d+\s*題[：:]?/, '')).join('；')}）`], before: questions[i] };
                    return mergeFix(mergeFix(f, auto), cf.fixes[i]);
                });
                questions = cf.questions.map((q, i) => (bad.includes(i) && !better.includes(i) ? questions[i] : q));
                log.push(snapshot(1, questions, review));
            }
        }
    }
    return { title: first.title, questions, review, fixes, log, madeBy };
}
