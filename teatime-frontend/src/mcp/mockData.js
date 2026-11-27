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

// Calendar server 管的資料
export const classes = [
    { id: 'c01', studentId: 's01', subject: '數學', title: '分數的運算（續）', start: iso(0, 19), end: iso(0, 20, 30), mode: 'online', materialId: 'm02' },
    { id: 'c02', studentId: 's03', subject: '數學', title: '二元一次方程式', start: iso(1, 20), end: iso(1, 21, 30), mode: 'online', materialId: 'm03' },
    { id: 'c03', studentId: 's02', subject: '國文', title: '論語選 第二課', start: iso(2, 18), end: iso(2, 19, 30), mode: 'offline', materialId: 'm01' },
    { id: 'c04', studentId: 's04', subject: '社會', title: '臺灣的氣候', start: iso(3, 17), end: iso(3, 18), mode: 'online', materialId: 'm04' },
    { id: 'c05', studentId: 's05', subject: '社會', title: '臺灣的氣候 複習', start: iso(4, 19), end: iso(4, 20), mode: 'online', materialId: 'm04' },
    { id: 'c06', studentId: 's01', subject: '國文', title: '夏夜 修辭複習', start: iso(6, 19), end: iso(6, 20), mode: 'online', materialId: 'm01' },
];

// Textbook Library server 管的資料（之後可再接 Google Drive）
export const materials = [
    { id: 'm01', title: '國一上 第一課 夏夜（康軒）', subject: '國文', source: 'local',
      content: '夏夜\n\n蝴蝶和蜜蜂們帶著花朵的蜜糖回家了，\n羊隊和牛群告別了田野回家了，\n火紅的太陽也滾著火輪子回家了，\n當街燈亮起來向村莊道過晚安，\n夏夜就輕輕地來了。\n\n重點：轉化（擬人）修辭、類疊、時間順序。' },
    { id: 'm02', title: '國一上 數學 2-3 分數的運算', subject: '數學', source: 'local',
      content: '分數的加減\n\n1. 異分母相加減，先通分：\n   1/3 + 1/4 = 4/12 + 3/12 = 7/12\n2. 負分數：-2/5 - 1/5 = -3/5\n3. 帶分數先化成假分數再計算。\n\n練習：(-3/4) + 5/6 = ?' },
    { id: 'm03', title: '國二上 數學 1-2 二元一次方程式解法', subject: '數學', source: 'drive',
      content: '代入消去法\n\nx + y = 7\nx - y = 1\n\n由第二式 x = y + 1，代入第一式：(y + 1) + y = 7 → y = 3，x = 4。' },
    { id: 'm04', title: '國一上 社會 臺灣的氣候', subject: '社會', source: 'drive',
      content: '臺灣的氣候\n\n北回歸線通過嘉義、花蓮。\n冬季吹東北季風，北部與東北部多雨；夏季吹西南季風，南部多雨。\n颱風多集中在 7–9 月。' },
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
