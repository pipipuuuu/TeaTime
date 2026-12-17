// ======================================================================
// 檔案：teatime-frontend/src/views/teacher/newStudentText.js
// 這是什麼：AI 助理「接新學生」用的文字判斷：老師說的是不是接新學生、話裡已經講了每堂多久／時段／地點／怎麼過去。
//   給 AssistantView（要不要開表單）和 SlotFinderCard 的 NewStudentCard（先幫老師填好）用。
// ======================================================================
const WD = '一二三四五六日';
const hm = (m) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;

// 「接新學生」「新的學生」：開接新學生的表單（不經過 AI）
export const isNewStudentRequest = (q) => /新學生|新的學生|新家教|接.{0,6}學生/.test(q) && !/(成績|作業|表現|繳費|邀請|名單)/.test(q);

// 從老師的話先抓出講了的部分；抓不到的留空讓老師選
export function parseNewStudentText(q) {
    const out = {};
    let m;
    if (/一個半小時|1\.5\s*(個)?\s*小|一點五\s*(個)?\s*小/.test(q)) out.minutes = 90;
    else if (/兩個半小時|2\.5\s*(個)?\s*小/.test(q)) out.minutes = 150;
    else if ((m = q.match(/(\d{2,3})\s*分鐘/))) out.minutes = Math.round(+m[1] / 30) * 30 || 30;
    else if ((m = q.match(/(\d|[一兩二三])\s*(個)?\s*小時/))) out.minutes = ({ 一: 1, 兩: 2, 二: 2, 三: 3 }[m[1]] || +m[1]) * 60;
    if (/線上|視訊|遠距|在家(裡)?(上|開電腦)|開電腦/.test(q)) out.mode = 'online';
    else {
        m = q.match(/(?:地點|地址)\s*(?:是|在|：|:)?\s*([^，,。！？?\n]{2,40})/) || q.match(/(?:去|到|(?<![現正還實存自所好])在)\s*([^，,。！？?\n]{2,40}?)\s*(?:上課|教課|上|$|(?=[，,。！？?\n]))/);
        // 地點後面用空白接著講別的（「新莊路易莎 一次1.5小時 騎機車」）：遇到時間、交通的字就停
        const words = [];
        for (const w of (m?.[1] || '').trim().split(/\s+/)) {
            if (/\d+(\.\d+)?\s*個?\s*(小|分|點)|小時|分鐘|一次|每|機車|騎車|開車|捷運|公車|走路|腳踏車|週|周|星期|禮拜|早上|上午|中午|下午|晚上|平日|假日/.test(w)) break;
            words.push(w);
        }
        const loc = words.join(' ');
        if (loc.length >= 2 && !/[接哪]|時段|學生$/.test(loc)) { out.location = loc; out.mode = 'offline'; }
    }
    if (/機車|騎車|摩托/.test(q)) out.travel = 'scooter';
    else if (/開車|汽車/.test(q)) out.travel = 'drive';
    else if (/捷運|公車|大眾運輸/.test(q)) out.travel = 'transit';
    else if (/走路|步行/.test(q)) out.travel = 'walk';
    else if (/腳踏車|單車/.test(q)) out.travel = 'bicycle';
    const days = new Set();
    for (const x of q.matchAll(/(?:週|周|星期|禮拜)([一二三四五六日天](?:\s*[、,，和跟及與/]\s*(?:週|周|星期|禮拜)?\s*[一二三四五六日天])*)/g)) {
        for (const c of x[1].match(/[一二三四五六日天]/g)) days.add(WD.indexOf(c === '天' ? '日' : c) + 1);
    }
    if (/週末|周末|假日/.test(q)) { days.add(6); days.add(7); }
    if (/平日/.test(q)) [1, 2, 3, 4, 5].forEach(d => days.add(d));
    if (days.size) out.weekdays = [...days].sort();
    if ((m = q.match(/(早上|上午|中午|下午|晚上)?\s*(\d{1,2})\s*點\s*(半)?\s*(以後|之後|後|起|開始)/))) {
        let h = +m[2];
        if (/下午|晚上/.test(m[1] || '') && h < 12) h += 12;
        if (h >= 6 && h <= 22) out.wdFrom = hm(h * 60 + (m[3] ? 30 : 0));
    } else if (/晚上/.test(q)) out.wdFrom = '18:00';
    return out;
}
