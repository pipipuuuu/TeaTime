// ======================================================================
// 檔案：teatime-frontend/src/demoReset.js
// 這是什麼：重設訪客「王老師」的示範資料（後端 POST /api/demo/reset，劇本在 backend-py/services/demo_story.py）。
//   - 訪客王老師登入時自動呼叫（force=false）：距上次重設超過 10 分鐘才會重設，開好幾個分頁不會互相洗掉
//   - 個人檔案的「重設示範資料」按鈕（force=true）：馬上重設
// ======================================================================

export const isDemoTeacher = (u) => !!u?.guest && u.role === 'teacher' && u.id === 't01';

export async function resetDemo(force = false) {
    const res = await fetch('/api/demo/reset', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-TeaTime-Teacher': 't01' },
        body: JSON.stringify({ force }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.detail || `重設示範資料失敗（HTTP ${res.status}），請稍後再按一次。`);
    return data; // { reset: 有沒有真的重設, message: 給老師看的說明 }
}
