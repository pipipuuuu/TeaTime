// ======================================================================
// 檔案：teatime-frontend/src/figureCrop.js
// 這是什麼：讀圖出題的「裁圖」：從畫好的教材頁面裁下 AI 框的那張圖（box_2d：[ymin, xmin, ymax, xmax]，0～1000）。
//   AI 的框常常太貼，會切到頂點字母、邊長，所以四周先多留一圈；
//   但多留的那圈常會夾到旁邊題目文字的一小截（被裁切邊緣切斷的字），這種被切斷、又在 AI 框外面的東西去掉，
//   最後把四周空白修掉、留一點邊。
// ======================================================================
const PAD = 40;          // 四周多留（0～1000 的比例）
const INK = 170;         // 比這個暗的像素算「有畫東西」
const EDGE = 8;          // 修完空白後四周留幾個像素

function isInk(data, w, x, y) {
    const k = (y * w + x) * 4;
    return (data[k] * 299 + data[k + 1] * 587 + data[k + 2] * 114) / 1000 < INK;
}

// 在 [r0, r1] 列、[c0, c1] 行的範圍裡，每一列（horizontal）或每一行有沒有墨
function inkLines(data, w, r0, r1, c0, c1, horizontal) {
    const out = [];
    if (horizontal) {
        for (let y = r0; y <= r1; y++) {
            let v = false;
            for (let x = c0; x <= c1 && !v; x++) v = isInk(data, w, x, y);
            out.push(v);
        }
    } else {
        for (let x = c0; x <= c1; x++) {
            let v = false;
            for (let y = r0; y <= r1 && !v; y++) v = isInk(data, w, x, y);
            out.push(v);
        }
    }
    return out;
}

function bands(lines) {   // 連續有墨的區段 [[start, end], ...]
    const out = [];
    let s = -1;
    lines.forEach((v, i) => {
        if (v && s < 0) s = i;
        if (!v && s >= 0) { out.push([s, i - 1]); s = -1; }
    });
    if (s >= 0) out.push([s, lines.length - 1]);
    return out;
}

// 一條區段有沒有碰到裁切範圍的邊（[r0, r1] × [c0, c1] 是目前還留著的範圍）：
// 邊上 EDGE_ZONE 像素內有墨＝被切斷的東西（旁邊題目的文字），不是圖的標示（標示整個都在範圍裡面）
const EDGE_ZONE = 6;
function touchesEdge(data, w, a, b, horizontal, r0, r1, c0, c1) {
    for (let i = a; i <= b; i++) {
        for (let d = 0; d < EDGE_ZONE; d++) {
            if (horizontal ? (isInk(data, w, c0 + d, i) || isInk(data, w, c1 - d, i))
                           : (isInk(data, w, i, r0 + d) || isInk(data, w, i, r1 - d))) return true;
        }
    }
    return horizontal ? (a <= r0 || b >= r1) : (a <= c0 || b >= c1);
}

// 一個方向上要留的範圍：在 AI 框外面、又被裁切邊緣切斷的區段丟掉；剩下的修掉空白
function keepRange(data, w, h, horizontal, innerStart, innerEnd, r0, r1, c0, c1) {
    const lines = inkLines(data, w, r0, r1, c0, c1, horizontal);
    const off = horizontal ? r0 : c0;
    const bs = bands(lines).map(([a, b]) => [a + off, b + off])
        .filter(([a, b]) => !((b < innerStart || a > innerEnd) && touchesEdge(data, w, a, b, horizontal, r0, r1, c0, c1)));
    const max = (horizontal ? h : w) - 1;
    if (!bs.length) return [off, off + lines.length - 1];
    return [Math.max(0, bs[0][0] - EDGE), Math.min(max, bs[bs.length - 1][1] + EDGE)];
}

// page：整頁的 canvas；box：[ymin, xmin, ymax, xmax]（0～1000）。回傳裁好的 canvas（最寬 800px）
export function cropFigure(page, box) {
    const [y0, x0, y1, x1] = box;
    const W = page.width, H = page.height;
    const sx = Math.max(0, Math.round((x0 - PAD) / 1000 * W));
    const sy = Math.max(0, Math.round((y0 - PAD) / 1000 * H));
    const ex = Math.min(W, Math.round((x1 + PAD) / 1000 * W));
    const ey = Math.min(H, Math.round((y1 + PAD) / 1000 * H));
    const sw = ex - sx, sh = ey - sy;
    if (sw < 20 || sh < 20) return null;
    const data = page.getContext('2d').getImageData(sx, sy, sw, sh).data;
    // AI 原本的框在裁切範圍裡的位置
    const ix0 = Math.round(x0 / 1000 * W) - sx, ix1 = Math.round(x1 / 1000 * W) - sx;
    const iy0 = Math.round(y0 / 1000 * H) - sy, iy1 = Math.round(y1 / 1000 * H) - sy;
    // 先決定上下（看整個寬度），再在留下的上下範圍裡決定左右
    const [top, bottom] = keepRange(data, sw, sh, true, iy0, iy1, 0, sh - 1, 0, sw - 1);
    const [left, right] = keepRange(data, sw, sh, false, ix0, ix1, top, bottom, 0, sw - 1);
    const cw = right - left + 1, chh = bottom - top + 1;
    const scale = Math.min(1, 800 / cw);
    const out = document.createElement('canvas');
    out.width = Math.round(cw * scale); out.height = Math.round(chh * scale);
    const ctx = out.getContext('2d');
    ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, out.width, out.height);
    ctx.drawImage(page, sx + left, sy + top, cw, chh, 0, 0, out.width, out.height);
    return out;
}
