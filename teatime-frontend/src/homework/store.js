// ======================================================================
// 檔案：teatime-frontend/src/homework/store.js
// 這是什麼：作業和學生交卷紀錄的存取。存在後端資料庫（records server 的 publish_assignment／list_assignments），
//          學生用自己的手機打開星星助教也收得到。
// 用到的 MCP 工具：records/list_assignments、publish_assignment、delete_assignment
// 以前存在瀏覽器的 localStorage（tutor2.assignments），換一台裝置就看不到；現在只在記憶體留一份讀過的，畫面可以直接讀。
// ======================================================================
import { useEffect, useState } from 'react';
import { callTool } from '../mcp/client.js';
import { cleanQuestion } from './prompts.js';

// 舊作業的選項可能是「A. 問號」：讀進來時整理掉，畫面才不會出現「A. A. 問號」
const tidy = (a) => (a && Array.isArray(a.questions) ? { ...a, questions: a.questions.map(cleanQuestion) } : a);

export const ASSIGNMENTS_EVENT = 'teatime:assignments'; // 讀到新的資料時通知畫面重畫

let cache = { assignments: [], submissions: [] };
const changed = () => window.dispatchEvent(new Event(ASSIGNMENTS_EVENT));

// 從後端讀這位學生（不填＝全部學生）的作業和交卷紀錄，合併進記憶體
export async function loadAssignments(studentId) {
    const r = await callTool('records', 'list_assignments', studentId ? { student_id: studentId } : {});
    const ids = new Set(r.assignments.map(a => a.id));
    const keep = (a) => (studentId ? a.studentId !== studentId : false); // 只換掉這次讀的範圍
    cache = {
        assignments: [...cache.assignments.filter(keep), ...r.assignments.map(tidy)],
        submissions: [...cache.submissions.filter(s => !ids.has(s.assignmentId) && cache.assignments.some(a => a.id === s.assignmentId && keep(a))),
                      ...r.submissions],
    };
    changed();
    return r;
}

export const allAssignments = () => cache.assignments;
export const submissions = () => cache.submissions;
export const assignmentsOf = (studentId) => allAssignments().filter(a => a.studentId === studentId).sort((a, b) => b.start - a.start);
export const submissionOf = (id) => submissions().find(s => s.assignmentId === id) || null;

// 發布（或修改還沒開始的）作業：後端存成功才算數，失敗會丟錯讓頁面顯示
export async function saveAssignment(a) {
    const r = await callTool('records', 'publish_assignment', { assignment: a });
    cache = { ...cache, assignments: [...cache.assignments.filter(x => x.id !== a.id), tidy(r.assignment)] };
    changed();
    return tidy(r.assignment);
}
export async function deleteAssignment(id) {
    await callTool('records', 'delete_assignment', { assignment_id: id });
    cache = { ...cache, assignments: cache.assignments.filter(x => x.id !== id) };
    changed();
}

// 畫面用：這位學生的作業（打開時從後端讀一次；切回視窗時再讀，學生剛交卷就會看到）
export function useAssignments(studentId) {
    const [, redraw] = useState(0);
    const [state, setState] = useState({ loading: true, error: null });
    useEffect(() => {
        let alive = true;
        const load = () => loadAssignments(studentId)
            .then(() => alive && setState({ loading: false, error: null }))
            .catch(error => alive && setState({ loading: false, error }));
        const on = () => redraw(n => n + 1);
        load();
        window.addEventListener(ASSIGNMENTS_EVENT, on);
        window.addEventListener('focus', load);
        return () => { alive = false; window.removeEventListener(ASSIGNMENTS_EVENT, on); window.removeEventListener('focus', load); };
    }, [studentId]);
    return { list: assignmentsOf(studentId), ...state };
}

export const statusOf = (a, now = Date.now()) => (now < a.start ? 'upcoming' : now <= a.end ? 'active' : 'ended');
export const STATUS = {
    upcoming: ['還沒開始', 'bg-[#8299A8]/15 text-[#8299A8]'],
    active: ['進行中', 'bg-[#9CB39E]/20 text-[#5E8A62]'],
    ended: ['已結束', 'bg-[#F4F4F1] text-[#B3B0A6]'],
};
