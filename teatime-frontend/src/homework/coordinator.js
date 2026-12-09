// ======================================================================
// 檔案：teatime-frontend/src/homework/coordinator.js
// 這是什麼：課後複習出題的「代理協調器」（System 2）。
//          出題代理（AI）出 5 題 → 交給 Question Bank MCP 的 review_questions 審查
//          （程式規則：計算題驗算、選項／解析一致、題目不重複；驗證代理：另一個 AI 看不到答案，獨立解題）
//          → 沒過的題目退回出題代理重出，最多 MAX_ROUNDS 輪 → 還是沒過就標紅，老師修正前不能發布。
// 為什麼：Verification Log「下課自動出題把 (−3)+(−2) 的答案標成 −7」：AI 不會真的算，改 prompt 只能降低機率，
//          要由 AI 以外的角色檢查才擋得住。sys1 模式不跑這裡（照舊直接用 AI 的題目），方便 demo 兩者差別。
// 用到的 MCP 工具：questions/review_questions
// 對應課程（PPT）：【第 11 週 P41 協調者】【第 11 週 P44 專業團隊：出題和審查分開】【期末 System 2 驗證流程】
// ======================================================================
import { callTool, refreshServer } from '../mcp/client.js';
import { generateQuestions } from './ai.js';

export const MAX_ROUNDS = 2;

/** 請 Question Bank MCP 審查一份題目（程式規則＋驗證代理）。回傳 { results:[{index, valid, checks}], passed, failed } */
export async function reviewQuestions({ subject, materialId, questions, useAgent = true }) {
    const qs = questions.map(q => ({ type: q.type, q: q.q, options: q.options, answer: q.answer, accept: q.accept, explain: q.explain, point: q.point }));
    refreshServer('questions'); // 每次都重新審查，不用 30 秒內的快取結果（規則或驗證代理的判斷可能已經不同）
    return callTool('questions', 'review_questions', { questions: qs, subject: subject || '', material_id: materialId || null, use_agent: useAgent });
}

/** 一題沒過的原因（只列 error） */
export const errorsOf = (r) => (r?.checks || []).filter(c => c.level === 'error').map(c => c.detail || c.rule);
/** 一題要注意的地方（warning） */
export const warningsOf = (r) => (r?.checks || []).filter(c => c.level === 'warning').map(c => c.detail || c.rule);

// 給反思日誌用：每一輪擋下了哪幾題、為什麼
const snapshot = (round, questions, review) => ({
    round, at: Date.now(), passed: review.passed, failed: review.failed, agent: !!review.agent?.ran,
    rejected: review.results.filter(r => !r.valid).map(r => {
        const q = questions[r.index];
        const ans = q.type === 'choice' ? `${'ABCD'[q.answer] ?? '?'}. ${q.options[q.answer] ?? ''}` : q.accept.join(' 或 ');
        return { index: r.index, q: q.q, answer: ans, reasons: errorsOf(r) };
    }),
});

/**
 * 出題 → 審查 → 退回重出。onStep(訊息) 用來在畫面上顯示目前在哪一步。
 * 回傳 { title, questions, review（最後一次審查結果）, log（每一輪的紀錄） }
 */
export async function coordinateQuestions({ subject, focus, material, materialId, avoid }, onStep) {
    onStep?.('出題代理出題中…');
    const first = await generateQuestions({ subject, focus, material, avoid });
    let questions = first.questions;
    onStep?.('驗證中（程式驗算＋驗證代理獨立解題）…');
    let review = await reviewQuestions({ subject, materialId, questions });
    const log = [snapshot(0, questions, review)];

    for (let round = 1; round <= MAX_ROUNDS && review.failed > 0; round++) {
        const bad = review.results.filter(r => !r.valid).map(r => r.index);
        onStep?.(`第 ${round} 輪：${bad.length} 題沒通過，退回出題代理重出…`);
        let fresh;
        // 告訴出題代理上一輪為什麼被退回，不然它常常再犯一樣的錯
        const feedback = review.results.filter(r => !r.valid).map(r => `「${questions[r.index].q}」：${errorsOf(r).join('；')}`);
        try { fresh = (await generateQuestions({ subject, focus, material, avoid, feedback })).questions; }
        catch { break; } // 重出失敗就停在這裡，沒過的題目照樣標紅給老師看
        // 新題和留下來的好題一起審查（才查得到「新題和舊題重複」）
        const kept = questions.filter((_, i) => !bad.includes(i));
        const cand = await reviewQuestions({ subject, materialId, questions: [...kept, ...fresh] });
        const good = fresh.filter((_, k) => cand.results[kept.length + k]?.valid);
        if (!good.length) continue;
        const next = [...questions];
        bad.forEach((i, k) => { if (good[k]) next[i] = good[k]; });
        questions = next;
        onStep?.('重新驗證整份題目…');
        review = await reviewQuestions({ subject, materialId, questions });
        log.push(snapshot(round, questions, review));
    }
    return { title: first.title, questions, review, log };
}
