// ======================================================================
// 檔案：teatime-frontend/src/views/teacher/cancelClass.js
// 這是什麼：老師取消一堂課（calendar/cancel_class）。先跳確認框，老師按「取消這堂課」才送出；
//          老師自己按的就等於核准（核准是給 AI 要動手時用的），所以帶 approved。
// 用在：管理學生的「排課」、行事曆的「今日課程」和點某一天跳出的視窗。
// ======================================================================
import { callTool } from '../../mcp/client.js';
import { confirmDialog } from '../../../components/ConfirmDialog.jsx';
import { fmtDate, fmtTime } from './ui.jsx';

/** 還沒開始的課才能取消（上過的課要留著當上課紀錄） */
export const canCancel = (c, now = Date.now()) => new Date(c.start).getTime() > now;
// 這堂課上完了嗎：老師按過「下課」（後端回傳 endedAt），或課表上的結束時間已經過了。
// 「接下來的課」「今天還有幾堂」都用這個判斷，提早下課的課就不會一直留在列表上
export const classIsOver = (c, now = Date.now()) => !!c.endedAt || new Date(c.end).getTime() <= now;

/** 問過老師後取消；老師按「先不要」回傳 false，取消成功回傳 true，失敗丟錯 */
export async function cancelClass(c, studentName = c.studentName) {
    const ok = await confirmDialog(`取消${studentName ? ` ${studentName} ` : ''}${fmtDate(c.start)} ${fmtTime(c.start)} 的${c.subject}課？`, {
        detail: '這堂課會從你和學生的課表上拿掉，備課資料也會一起刪除，不能復原。',
        okText: '取消這堂課', cancelText: '先不要',
    });
    if (!ok) return false;
    await callTool('calendar', 'cancel_class', { class_id: c.id }, { approved: true });
    return true;
}
