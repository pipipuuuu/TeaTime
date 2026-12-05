// ======================================================================
// 檔案：teatime-frontend/src/homework/store.js
// 這是什麼：作業和學生交卷紀錄的存取（存在瀏覽器 localStorage 的 tutor2.assignments／tutor2.submissions）。
//          星星助教和老師端在同一個網址，所以兩邊讀得到同一份。
// 注意：這部分還沒搬到 MCP server（換電腦就看不到），見報告的「之後可以做」。
// ======================================================================
// 作業存在這個瀏覽器的 localStorage（和星星助教同一個網址，所以學生端讀得到）。
// 每份作業記著是發給哪位學生的（studentId），學生端只會看到發給自己的。
const K_ASSIGN = 'tutor2.assignments';
const K_SUB = 'tutor2.submissions';

const read = (k) => { try { return JSON.parse(localStorage.getItem(k)) || []; } catch { return []; } };

export const allAssignments = () => read(K_ASSIGN);
export const submissions = () => read(K_SUB);
export const assignmentsOf = (studentId) => allAssignments().filter(a => a.studentId === studentId).sort((a, b) => b.start - a.start);
export const submissionOf = (id) => submissions().find(s => s.assignmentId === id) || null;

export function saveAssignment(a) {
    const all = allAssignments().filter(x => x.id !== a.id);
    all.push(a);
    localStorage.setItem(K_ASSIGN, JSON.stringify(all)); // 存不進去（無痕模式、空間滿）會丟錯，讓頁面顯示
}
export function deleteAssignment(id) {
    try { localStorage.setItem(K_ASSIGN, JSON.stringify(allAssignments().filter(x => x.id !== id))); } catch { /* 無痕模式 */ }
}

export const statusOf = (a, now = Date.now()) => (now < a.start ? 'upcoming' : now <= a.end ? 'active' : 'ended');
export const STATUS = {
    upcoming: ['還沒開始', 'bg-[#8299A8]/15 text-[#8299A8]'],
    active: ['進行中', 'bg-[#9CB39E]/20 text-[#5E8A62]'],
    ended: ['已結束', 'bg-[#F4F4F1] text-[#B3B0A6]'],
};
