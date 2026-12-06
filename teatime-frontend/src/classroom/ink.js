// ======================================================================
// 檔案：teatime-frontend/src/classroom/ink.js
// 這是什麼：上課畫筆共用的小工具（老師端教材、分享畫面、PDF 頁面都用）。
// ======================================================================

// 畫一條筆跡；map 把筆跡座標換成畫布座標
export function drawStroke(ctx, st, map) {
    if (st.pts.length === 0) return;
    ctx.strokeStyle = st.color; ctx.lineWidth = st.size; ctx.lineCap = 'round'; ctx.lineJoin = 'round';
    ctx.beginPath();
    st.pts.forEach(([x, y], i) => { const [px, py] = map(x, y); i ? ctx.lineTo(px, py) : ctx.moveTo(px, py); });
    if (st.pts.length === 1) { const [px, py] = map(...st.pts[0]); ctx.lineTo(px + 0.1, py); }
    ctx.stroke();
}

// 點在不在多邊形裡（射線法）
export function inPolygon([x, y], poly) {
    let inside = false;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
        const [xi, yi] = poly[i], [xj, yj] = poly[j];
        if ((yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi) inside = !inside;
    }
    return inside;
}

// 圈選刪除的虛線框
export function drawLasso(ctx, poly, map) {
    if (!poly || poly.length < 2) return;
    ctx.save();
    ctx.setLineDash([6, 4]); ctx.lineWidth = 1.5; ctx.strokeStyle = '#3b5bdb'; ctx.fillStyle = 'rgba(59,91,219,0.08)';
    ctx.beginPath();
    poly.forEach(([x, y], i) => { const [px, py] = map(x, y); i ? ctx.lineTo(px, py) : ctx.moveTo(px, py); });
    ctx.closePath(); ctx.fill(); ctx.stroke();
    ctx.restore();
}

// 畫布大小跟著顯示大小、用螢幕實際像素（線才不會糊）；大小沒變就不重設（重設會清空）
export function fitCanvas(c) {
    const dpr = window.devicePixelRatio || 1, w = Math.round(c.clientWidth * dpr), h = Math.round(c.clientHeight * dpr);
    if (c.width !== w || c.height !== h) { c.width = w; c.height = h; }
    const ctx = c.getContext("2d");
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    return ctx;
}
