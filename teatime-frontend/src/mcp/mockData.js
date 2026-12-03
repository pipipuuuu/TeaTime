// 示範用的假資料。
// 之後每一塊會搬到對應的 MCP server（見 catalog.js），前端頁面不用改，
// 只要把 client.js 裡的 mock 換成真的 MCP 呼叫即可。

const today = new Date();
const iso = (offsetDays, hh, mm = 0) => {
    const d = new Date(today);
    d.setDate(d.getDate() + offsetDays);
    d.setHours(hh, mm, 0, 0);
    return d.toISOString();
};

// Learning Records server 管的資料
export const students = [
    { id: 's01', name: '林小明', grade: '國一', school: '輔大附中', subjects: ['數學', '國文'],
      parent: { name: '林媽媽', lineLinked: true }, note: '計算細心度要加強' },
    { id: 's02', name: '陳怡君', grade: '國一', school: '新莊國中', subjects: ['國文'],
      parent: { name: '陳爸爸', lineLinked: true }, note: '文言文理解很好' },
    { id: 's03', name: '王大同', grade: '國二', school: '泰山國中', subjects: ['數學'],
      parent: { name: '王媽媽', lineLinked: false }, note: '一元一次方程式移項常錯' },
    { id: 's04', name: '張雅婷', grade: '國一', school: '輔大附中', subjects: ['社會', '國文'],
      parent: { name: '張爸爸', lineLinked: true }, note: '' },
    { id: 's05', name: '李志豪', grade: '國二', school: '新莊國中', subjects: ['數學', '社會'],
      parent: { name: '李媽媽', lineLinked: false }, note: '上課容易分心，作業準時' },
];

// 老師用「新增學生」送出的邀請。存在瀏覽器的 localStorage（和星星助教 APP 同一個網址，所以學生那邊讀得到），
// 學生在星星助教的信箱按「接受」後 status 會變成 accepted，兩邊才算連在一起。
// 之後改成 Learning Records server 的資料表。
export const INVITES_KEY = 'teatime_invites';
export function readInvites() {
    try { return JSON.parse(localStorage.getItem(INVITES_KEY)) || []; } catch { return []; }
}
export function writeInvites(list) {
    try { localStorage.setItem(INVITES_KEY, JSON.stringify(list)); } catch { /* 無痕模式 */ }
}

// 示範學生（已經連結）加上老師邀請的學生
export function allStudents() {
    const invited = readInvites().map(inv => ({
        id: inv.studentId, name: inv.studentName, grade: inv.grade, school: inv.school || '', subjects: inv.subjects,
        parent: { name: inv.parentName || '家長', lineLinked: false }, note: '',
        link: inv.status, invite: inv,
    }));
    return [...students.map(s => ({ ...s, link: 'accepted' })), ...invited];
}

// 每次作業／測驗的紀錄（星星助教寫完會呼叫 record_attempt 寫進來）
export const attempts = [
    { studentId: 's01', date: iso(-21, 19), subject: '數學', unit: '整數的運算', score: 60, wrongTopics: ['負數乘法'] },
    { studentId: 's01', date: iso(-14, 19), subject: '數學', unit: '整數的運算', score: 72, wrongTopics: ['負數乘法', '括號'] },
    { studentId: 's01', date: iso(-7, 19), subject: '數學', unit: '分數的運算', score: 80, wrongTopics: ['通分'] },
    { studentId: 's01', date: iso(-2, 19), subject: '國文', unit: '夏夜', score: 90, wrongTopics: [] },
    { studentId: 's02', date: iso(-20, 18), subject: '國文', unit: '夏夜', score: 88, wrongTopics: ['修辭：轉化'] },
    { studentId: 's02', date: iso(-6, 18), subject: '國文', unit: '論語選', score: 95, wrongTopics: [] },
    { studentId: 's03', date: iso(-18, 20), subject: '數學', unit: '一元一次方程式', score: 55, wrongTopics: ['移項', '去括號'] },
    { studentId: 's03', date: iso(-10, 20), subject: '數學', unit: '一元一次方程式', score: 62, wrongTopics: ['移項'] },
    { studentId: 's03', date: iso(-3, 20), subject: '數學', unit: '二元一次方程式', score: 58, wrongTopics: ['代入消去法', '移項'] },
    { studentId: 's04', date: iso(-12, 17), subject: '社會', unit: '臺灣的地形', score: 76, wrongTopics: ['等高線判讀'] },
    { studentId: 's04', date: iso(-4, 17), subject: '國文', unit: '夏夜', score: 84, wrongTopics: ['修辭：轉化'] },
    { studentId: 's05', date: iso(-15, 19), subject: '數學', unit: '一元一次方程式', score: 70, wrongTopics: ['應用題列式'] },
    { studentId: 's05', date: iso(-5, 19), subject: '社會', unit: '臺灣的氣候', score: 68, wrongTopics: ['季風', '氣候圖判讀'] },
];

// Notify server 管的資料（繳費只做提醒，不經手金流）
const nm = new Date(today.getFullYear(), today.getMonth() + 1, 1);
export const NEXT_MONTH = `${nm.getFullYear()}-${String(nm.getMonth() + 1).padStart(2, '0')}`;

export const payments = [
    { id: 'p01', studentId: 's01', month: NEXT_MONTH, amount: 4800, due: iso(5, 23, 59), status: 'unpaid', remindedAt: null },
    { id: 'p02', studentId: 's02', month: NEXT_MONTH, amount: 3200, due: iso(5, 23, 59), status: 'paid', remindedAt: null },
    { id: 'p03', studentId: 's03', month: NEXT_MONTH, amount: 4800, due: iso(2, 23, 59), status: 'unpaid', remindedAt: iso(-3, 10) },
    { id: 'p04', studentId: 's04', month: NEXT_MONTH, amount: 6400, due: iso(5, 23, 59), status: 'unpaid', remindedAt: null },
    { id: 'p05', studentId: 's05', month: NEXT_MONTH, amount: 6400, due: iso(-1, 23, 59), status: 'unpaid', remindedAt: iso(-8, 10) },
];

// 以前傳過的家長訊息（kind：message 一般訊息、payment 繳費提醒）
export const sentMessages = [
    { at: iso(-7, 21, 10), studentId: 's01', kind: 'message', text: '林媽媽您好，小明這週分數的運算進步很多，通分還要再熟練，下堂課會多練習。謝謝！' },
    { at: iso(-6, 20, 30), studentId: 's02', kind: 'message', text: '陳爸爸您好，怡君論語選的測驗拿到 95 分，文言文理解很好，繼續保持！' },
    { at: iso(-4, 10), studentId: 's04', kind: 'payment', text: '張爸爸您好，提醒您雅婷下個月的學費 6,400 元，已繳費請忽略此訊息，謝謝！' },
    { at: iso(-2, 21), studentId: 's01', kind: 'message', text: '林媽媽您好，小明夏夜的修辭練習拿到 90 分，很棒！' },
];
export const classSessions = [];
