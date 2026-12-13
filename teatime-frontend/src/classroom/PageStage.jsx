// ======================================================================
// 檔案：teatime-frontend/src/classroom/PageStage.jsx
// 這是什麼：上課頁的「教材頁面」：PDF／圖片照原本的版面一頁一頁顯示。
//   ・可以翻頁、放大縮小、拖曳移動，「整頁」「頁寬」一鍵對齊（直式 PDF 在橫的畫面上也看得清楚）
//   ・畫筆畫在頁面上（每頁各自的筆跡），學生那邊看到的範圍跟著老師移動
//   ・平板：兩指縮放／移動；用過觸控筆之後，手指只會移動畫面、不會畫到（手掌壓到也不會亂畫）
// 筆跡座標用「頁寬 = 1」的單位，所以不管兩邊螢幕多大，筆跡都對得上。
// ======================================================================
import { useCallback, useEffect, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, ZoomIn, ZoomOut, Maximize, MoveHorizontal } from 'lucide-react';
import { drawStroke, inPolygon, drawLasso, fitCanvas } from './ink.js';

const PAD = 12;               // 頁面和邊框的間距
const PEN_SIZE = 0.004;       // 筆寬（頁寬的比例）
const STUDENT_W = 1800;       // 傳給學生的頁面寬度（px）
const CHUNK = 60000;          // data channel 一則訊息的大小上限內，一次傳一段

// send 不給（例如老師自己看的詳解版）就什麼都不傳；keys=false 不接鍵盤（同一頁有兩個 PageStage 時只讓主畫面接）
// marks：隨堂練習學生的答案，標在每一題旁邊 [{ page, x, y, text, tone: right|wrong|pending|empty, sel }]（只畫在老師這邊，不傳給學生）
const noSend = () => {};
const MARK_TONE = { right: ['#3F8F5A', '✓'], wrong: ['#D4574E', '✗'], pending: ['#C9962E', '?'], empty: ['#8A8690', ''] };
export default function PageStage({ doc, title, page, onPage, pen, penColor, penMode, send = noSend, apiRef, keys = true, onHistory, marks }) {
    const boxRef = useRef(null), pageCv = useRef(null), inkCv = useRef(null);
    const view = useRef({ s: 0, x: 0, y: 0 });       // s：頁面顯示寬度（px）；x, y：頁面左上角在框裡的位置
    const ink = useRef({});                            // 每頁的筆跡 { 頁碼: [筆跡...] }
    const hist = useRef({});                           // 每頁的「上一步／下一步」{ 頁碼: { undo: [筆跡快照...], redo: [...] } }
    const bmp = useRef({ page: -1, w: 0, canvas: null, busy: false });
    const [fitMode, setFitMode] = useState(null);      // 'page'：整頁；'width'：頁寬；null：自己縮放過
    const [zoomPct, setZoomPct] = useState(100);
    const [rendering, setRendering] = useState(false);
    const ratio = doc.size(page).h / doc.size(page).w;
    const live = useRef({});
    live.current = { page, ratio, pen, penColor, penMode, send, title, marks };

    // ---- 換算 ----
    const boxSize = () => { const b = boxRef.current; return b ? { W: b.clientWidth, H: b.clientHeight } : { W: 1, H: 1 }; };
    const toScreen = (px, py) => { const v = view.current; return [v.x + px * v.s, v.y + py * v.s]; };
    const toPage = (e) => {
        const r = boxRef.current.getBoundingClientRect(), v = view.current;
        return [(e.clientX - r.left - v.x) / v.s, (e.clientY - r.top - v.y) / v.s];
    };
    const fitS = (mode) => {
        const { W, H } = boxSize(), r = live.current.ratio;
        return mode === 'width' ? W - PAD * 2 : Math.min(W - PAD * 2, (H - PAD * 2) / r);
    };

    // 頁面比框小就置中，比框大就不能拖到露出太多空白
    const clamp = () => {
        const v = view.current, { W, H } = boxSize(), h = v.s * live.current.ratio;
        v.x = v.s <= W - PAD * 2 ? (W - v.s) / 2 : Math.min(PAD, Math.max(W - v.s - PAD, v.x));
        v.y = h <= H - PAD * 2 ? (H - h) / 2 : Math.min(PAD, Math.max(H - h - PAD, v.y));
    };

    // ---- 畫 ----
    const lasso = useRef(null);
    const drawInk = () => {
        const c = inkCv.current;
        if (!c) return;
        const ctx = fitCanvas(c), s = view.current.s;
        ctx.clearRect(0, 0, c.clientWidth, c.clientHeight);
        (ink.current[live.current.page] || []).forEach(st => drawStroke(ctx, { ...st, size: Math.max(1.2, st.size * s) }, toScreen));
        drawLasso(ctx, lasso.current, toScreen);
        drawMarks(ctx);
        // 跳到某一題時，那一行亮一下（PDF 文字的位置是字的底線，所以往上多畫一點）
        const m = mark.current;
        if (m && m.page === live.current.page) {
            const [x0, y0] = toScreen(0, m.y - 0.032), [x1, y1] = toScreen(1, m.y + 0.01);
            ctx.fillStyle = 'rgba(255, 200, 60, 0.28)'; ctx.fillRect(x0, y0, x1 - x0, y1 - y0);
        }
    };
    const mark = useRef(null);
    // 學生的答案：題號左邊一個小牌子「答案 ✓／✗」；選到的那題加框
    const drawMarks = (ctx) => {
        const list = (live.current.marks || []).filter(m => m.page === live.current.page);
        if (!list.length) return;
        const s = view.current.s, fs = Math.max(10, Math.min(18, s * 0.016));
        ctx.save();
        ctx.font = `700 ${fs}px "Noto Sans TC", sans-serif`; ctx.textBaseline = 'middle';
        for (const m of list) {
            const [color, sym] = MARK_TONE[m.tone] || MARK_TONE.empty;
            const label = `${m.text || '—'}${sym ? ' ' + sym : ''}`;
            const w = ctx.measureText(label).width + fs * 0.9, h = fs * 1.5;
            const [nx, ny] = toScreen(m.x, m.y);
            const x = Math.max(2, nx - w - fs * 0.3), y = ny - h * 0.75;
            ctx.globalAlpha = m.tone === 'empty' ? 0.55 : 0.92;
            ctx.fillStyle = color;
            ctx.beginPath(); ctx.roundRect(x, y, w, h, h / 2); ctx.fill();
            if (m.sel) { ctx.globalAlpha = 1; ctx.lineWidth = 3; ctx.strokeStyle = '#E0B85C'; ctx.stroke(); }
            ctx.globalAlpha = 1; ctx.fillStyle = '#fff';
            ctx.fillText(label, x + fs * 0.45, y + h / 2);
        }
        ctx.restore();
    };
    const drawPage = () => {
        const c = pageCv.current;
        if (!c) return;
        const ctx = fitCanvas(c), v = view.current, h = v.s * live.current.ratio;
        ctx.clearRect(0, 0, c.clientWidth, c.clientHeight);
        ctx.save();
        ctx.shadowColor = 'rgba(0,0,0,0.35)'; ctx.shadowBlur = 12;
        ctx.fillStyle = '#fff'; ctx.fillRect(v.x, v.y, v.s, h);
        ctx.restore();
        const b = bmp.current;
        if (b.canvas && b.page === live.current.page) {
            ctx.imageSmoothingQuality = 'high';
            ctx.drawImage(b.canvas, v.x, v.y, v.s, h);
        }
    };

    // 依目前放大的程度重畫頁面（放大後重畫才清楚）；縮放時等停下來再畫
    const bmpTimer = useRef(0);
    const ensureBitmap = useCallback((now = false) => {
        clearTimeout(bmpTimer.current);
        const run = async () => {
            const b = bmp.current, p = live.current.page;
            const want = Math.min(4096, Math.max(600, Math.ceil(view.current.s * (window.devicePixelRatio || 1) / 200) * 200));
            if (b.page === p && b.w >= want) return;
            if (b.busy) { bmpTimer.current = setTimeout(run, 120); return; }
            b.busy = true; setRendering(b.page !== p);
            try {
                const canvas = await doc.render(p, want);
                if (live.current.page === p) { Object.assign(b, { page: p, w: want, canvas }); drawPage(); }
            } catch { /* 換頁時取消的重畫 */ }
            b.busy = false; setRendering(false);
        };
        if (now) run(); else bmpTimer.current = setTimeout(run, 150);
    }, [doc]); // eslint-disable-line react-hooks/exhaustive-deps

    // 學生看的範圍（頁面座標）；同一格畫面只送一次
    const viewRaf = useRef(0);
    const sendView = () => {
        if (viewRaf.current) return;
        viewRaf.current = requestAnimationFrame(() => {
            viewRaf.current = 0;
            const v = view.current, { W, H } = boxSize();
            live.current.send({ t: 'view', page: live.current.page, x: -v.x / v.s, y: -v.y / v.s, w: W / v.s, h: H / v.s });
        });
    };

    const changed = (refit = true) => {
        clamp();
        drawPage(); drawInk();
        setZoomPct(Math.round(view.current.s / fitS('page') * 100));
        ensureBitmap();
        sendView();
        if (!refit) setFitMode(null);
    };
    const applyFit = (mode, keepPlace = false) => {
        const v = view.current, s2 = fitS(mode);
        v.y = keepPlace && v.s ? PAD + (v.y - PAD) * (s2 / v.s) : PAD;
        v.s = s2; v.x = PAD;
        setFitMode(mode);
        changed();
    };
    const zoomAt = (f, cx, cy) => {
        const v = view.current, { W, H } = boxSize();
        if (cx == null) { cx = W / 2; cy = H / 2; }
        const s2 = Math.min(W * 8, Math.max(fitS('page') * 0.5, v.s * f));
        v.x = cx - (cx - v.x) * (s2 / v.s); v.y = cy - (cy - v.y) * (s2 / v.s); v.s = s2;
        changed(false);
    };

    // ---- 傳給學生 ----
    const imgCache = useRef(new Map());
    const sendPageImage = async (p) => {
        let data = imgCache.current.get(p);
        if (!data) {
            const c = await doc.render(p, STUDENT_W);
            data = c.toDataURL('image/jpeg', 0.85);
            imgCache.current.set(p, data);
        }
        if (live.current.page !== p) return;
        const n = Math.ceil(data.length / CHUNK);
        for (let i = 0; i < n; i++) live.current.send({ t: 'img', page: p, i, n, d: data.slice(i * CHUNK, (i + 1) * CHUNK) });
    };
    const sendState = () => {
        const { page: p, ratio: r, title: t } = live.current;
        live.current.send({ t: 'stage', stage: 'doc', title: t, page: p, pages: doc.pages, ratio: r, strokes: ink.current[p] || [] });
        sendView();
        sendPageImage(p).catch(() => {});
    };
    // ---- 上一步／下一步：改筆跡之前先記下這頁原本的樣子 ----
    const histOf = (p) => (hist.current[p] ||= { undo: [], redo: [] });
    const tellHistory = () => { const h = histOf(live.current.page); onHistory?.({ undo: h.undo.length > 0, redo: h.redo.length > 0 }); };
    const remember = (p) => {
        const h = histOf(p);
        h.undo.push((ink.current[p] || []).slice());
        if (h.undo.length > 100) h.undo.shift();
        h.redo = [];
        tellHistory();
    };
    // 學生那邊：先清掉這頁，再一筆一筆重送（用原本就有的訊息，星星助教不用改）
    const resendPage = (p) => {
        const send = live.current.send;
        send({ t: 'clear', stage: 'doc', page: p });
        for (const st of ink.current[p] || []) {
            const [x, y] = st.pts[0];
            send({ t: 'start', stage: 'doc', page: p, id: st.id, color: st.color, size: st.size, x, y });
            for (let i = 1; i < st.pts.length; i += 200) send({ t: 'pts', stage: 'doc', page: p, id: st.id, pts: st.pts.slice(i, i + 200) });
        }
    };
    const stepHistory = (from, to) => {
        const p = live.current.page, h = histOf(p);
        if (!h[from].length) return;
        h[to].push((ink.current[p] || []).slice());
        ink.current[p] = h[from].pop();
        resendPage(p);
        drawInk();
        tellHistory();
    };
    const undo = () => stepHistory('undo', 'redo');
    const redo = () => stepHistory('redo', 'undo');
    const clearInk = () => {
        const p = live.current.page;
        if (!(ink.current[p] || []).length) return;
        remember(p);
        ink.current[p] = [];
        live.current.send({ t: 'clear', stage: 'doc', page: p });
        drawInk();
    };
    // 跳到第 p 頁、y 那一行（y 用頁寬 = 1 的單位），那一行放在畫面上方一點、亮一下
    const pendingY = useRef(null);
    const showY = (y) => {
        // 用「頁寬」對齊，題目才看得清楚
        const v = view.current, { H } = boxSize();
        v.s = fitS('width'); v.x = PAD; setFitMode('width');
        v.y = H * 0.2 - y * v.s;
        mark.current = { page: live.current.page, y };
        clearTimeout(mark.timer); mark.timer = setTimeout(() => { mark.current = null; drawInk(); }, 2500);
        changed();
    };
    const goTo = (p, y) => {
        if (p !== live.current.page) { pendingY.current = y; onPage(p); }
        else if (y != null) showY(y);
    };
    if (apiRef) apiRef.current = { sendState, clearInk, goTo, undo, redo };
    // 學生答案變了就重畫標記
    useEffect(() => { drawInk(); }, [marks]); // eslint-disable-line react-hooks/exhaustive-deps

    // 換教材：筆跡、快取清掉
    useEffect(() => {
        ink.current = {}; hist.current = {}; imgCache.current = new Map(); bmp.current = { page: -1, w: 0, canvas: null, busy: false };
    }, [doc]);
    // 換頁：照目前的對齊方式擺好、畫新的一頁、告訴學生
    useEffect(() => {
        const mode = fitMode || (ratio > 1 ? 'width' : 'page');
        applyFit(mode);
        if (pendingY.current != null) { showY(pendingY.current); pendingY.current = null; }
        ensureBitmap(true);
        sendState();
        tellHistory(); // 每頁有自己的上一步／下一步
    }, [doc, page]); // eslint-disable-line react-hooks/exhaustive-deps
    // 視窗大小變了：有對齊就重新對齊，否則保持位置
    useEffect(() => {
        const ro = new ResizeObserver(() => { if (live.current.fitMode) applyFit(live.current.fitMode, true); else changed(false); });
        ro.observe(boxRef.current);
        return () => ro.disconnect();
    }, []); // eslint-disable-line react-hooks/exhaustive-deps
    live.current.fitMode = fitMode;

    // 鍵盤：← → 翻頁，+ − 縮放，0 整頁
    useEffect(() => {
        if (!keys) return;
        const onKey = (e) => {
            if (/^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName) || e.target.isContentEditable) return;
            const p = live.current.page;
            if ((e.key === 'ArrowRight' || e.key === 'PageDown') && p < doc.pages - 1) onPage(p + 1);
            else if ((e.key === 'ArrowLeft' || e.key === 'PageUp') && p > 0) onPage(p - 1);
            else if (e.key === '+' || e.key === '=') zoomAt(1.2);
            else if (e.key === '-') zoomAt(1 / 1.2);
            else if (e.key === '0') applyFit('page');
            else return;
            e.preventDefault();
        };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
    }, [doc, onPage, keys]); // eslint-disable-line react-hooks/exhaustive-deps

    // ---- 滑鼠、觸控、觸控筆 ----
    const ptrs = useRef(new Map());
    const act = useRef(null);       // 目前在做什麼：{ kind: 'pan' | 'pinch' | 'draw' | 'lasso', ... }
    const stylus = useRef(false);   // 用過觸控筆了：之後手指只用來移動
    const outPts = useRef({ id: null, pts: [], raf: 0 });
    const flushPts = () => {
        const o = outPts.current;
        cancelAnimationFrame(o.raf); o.raf = 0;
        if (o.pts.length) live.current.send({ t: 'pts', stage: 'doc', page: live.current.page, id: o.id, pts: o.pts });
        o.pts = [];
    };
    const startPinch = () => {
        const [a, b] = [...ptrs.current.values()];
        const v = view.current;
        act.current = { kind: 'pinch', d0: Math.hypot(a.x - b.x, a.y - b.y) || 1, c0: [(a.x + b.x) / 2, (a.y + b.y) / 2], v0: { ...v } };
    };
    const cancelStroke = () => {
        const a = act.current, p = live.current.page;
        if (a?.kind !== 'draw') return;
        const h = histOf(p);
        if (h.undo.length) { h.undo.pop(); tellHistory(); } // 誤觸的那一筆不算一步
        ink.current[p] = (ink.current[p] || []).filter(s => s.id !== a.st.id);
        flushPts();
        live.current.send({ t: 'erase', stage: 'doc', page: p, ids: [a.st.id] });
        drawInk();
    };

    const onDown = (e) => {
        const r = boxRef.current.getBoundingClientRect();
        try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* 已經放開的指標 */ }
        ptrs.current.set(e.pointerId, { x: e.clientX - r.left, y: e.clientY - r.top, type: e.pointerType });
        if (e.pointerType === 'pen') stylus.current = true;
        if (ptrs.current.size >= 2) {
            // 第二根手指：剛開始畫的那一筆是誤觸，取消掉，改成兩指縮放
            if (act.current?.kind === 'draw' && act.current.st.pts.length < 30) cancelStroke();
            if (act.current?.kind !== 'draw' && act.current?.kind !== 'lasso') startPinch();
            return;
        }
        const { pen: penOn, penColor: color, penMode: mode, page: p } = live.current;
        const wantsDraw = penOn && e.button === 0 && !(e.pointerType === 'touch' && stylus.current);
        if (!wantsDraw) { act.current = { kind: 'pan', last: [e.clientX, e.clientY] }; return; }
        const pt = toPage(e);
        if (mode === 'lasso') { lasso.current = [pt]; act.current = { kind: 'lasso' }; return; }
        const st = { id: Date.now() + Math.random(), color, size: PEN_SIZE, pts: [pt] };
        remember(p);
        (ink.current[p] ||= []).push(st);
        act.current = { kind: 'draw', st };
        live.current.send({ t: 'start', stage: 'doc', page: p, id: st.id, color, size: st.size, x: pt[0], y: pt[1] });
        drawInk();
    };
    const onMove = (e) => {
        const r = boxRef.current.getBoundingClientRect();
        const pp = ptrs.current.get(e.pointerId);
        if (pp) { pp.x = e.clientX - r.left; pp.y = e.clientY - r.top; }
        const a = act.current;
        if (!a) return;
        if (a.kind === 'pinch' && ptrs.current.size >= 2) {
            const [p1, p2] = [...ptrs.current.values()];
            const d = Math.hypot(p1.x - p2.x, p1.y - p2.y) || 1, c = [(p1.x + p2.x) / 2, (p1.y + p2.y) / 2];
            const { W } = boxSize(), v = view.current;
            const s2 = Math.min(W * 8, Math.max(fitS('page') * 0.5, a.v0.s * d / a.d0));
            v.x = c[0] - (a.c0[0] - a.v0.x) * (s2 / a.v0.s); v.y = c[1] - (a.c0[1] - a.v0.y) * (s2 / a.v0.s); v.s = s2;
            changed(false);
        } else if (a.kind === 'pan') {
            const v = view.current;
            v.x += e.clientX - a.last[0]; v.y += e.clientY - a.last[1];
            a.last = [e.clientX, e.clientY];
            changed(false);
        } else if (a.kind === 'draw' || a.kind === 'lasso') {
            const list = e.nativeEvent.getCoalescedEvents?.() || [];
            const pts = (list.length ? list : [e]).map(toPage);
            if (a.kind === 'lasso') { lasso.current.push(...pts); requestAnimationFrame(drawInk); return; }
            const ctx = inkCv.current.getContext('2d');
            drawStroke(ctx, { ...a.st, size: Math.max(1.2, a.st.size * view.current.s), pts: [a.st.pts[a.st.pts.length - 1], ...pts] }, toScreen);
            a.st.pts.push(...pts);
            const o = outPts.current;
            if (o.id !== a.st.id) { flushPts(); o.id = a.st.id; }
            o.pts.push(...pts);
            if (!o.raf) o.raf = requestAnimationFrame(flushPts);
        }
    };
    const onUp = (e) => {
        ptrs.current.delete(e.pointerId);
        const a = act.current;
        if (a?.kind === 'pinch') {
            // 放開一根手指：剩下那根接著移動，不要跳
            const rest = [...ptrs.current.values()][0];
            act.current = rest ? { kind: 'pan', last: [rest.x + boxRef.current.getBoundingClientRect().left, rest.y + boxRef.current.getBoundingClientRect().top] } : null;
            return;
        }
        if (ptrs.current.size) return;
        act.current = null;
        if (a?.kind === 'draw') flushPts();
        if (a?.kind === 'lasso') {
            const poly = lasso.current || [], p = live.current.page;
            lasso.current = null;
            const ids = poly.length > 2 ? (ink.current[p] || []).filter(s => s.pts.some(pt => inPolygon(pt, poly))).map(s => s.id) : [];
            if (ids.length) {
                remember(p);
                ink.current[p] = ink.current[p].filter(s => !ids.includes(s.id));
                live.current.send({ t: 'erase', stage: 'doc', page: p, ids });
            }
            drawInk();
        }
    };
    // 滾輪移動；Ctrl＋滾輪（或觸控板兩指捏）縮放
    useEffect(() => {
        const el = inkCv.current;
        const onWheel = (e) => {
            e.preventDefault();
            const r = boxRef.current.getBoundingClientRect();
            if (e.ctrlKey || e.metaKey) { zoomAt(Math.exp(-e.deltaY * 0.01), e.clientX - r.left, e.clientY - r.top); return; }
            const v = view.current;
            v.x -= e.shiftKey ? e.deltaY : e.deltaX; v.y -= e.shiftKey ? 0 : e.deltaY;
            changed(fitMode !== null);
        };
        el.addEventListener('wheel', onWheel, { passive: false });
        return () => el.removeEventListener('wheel', onWheel);
    }); // eslint-disable-line react-hooks/exhaustive-deps

    const last = doc.pages - 1;
    const btn = 'h-8 min-w-8 px-2 rounded-full flex items-center justify-center gap-1 text-xs hover:bg-white/20 disabled:opacity-30 disabled:hover:bg-transparent';
    return (
        <div ref={boxRef} className="relative w-full h-full overflow-hidden bg-[#45424A] select-none">
            <canvas ref={pageCv} className="absolute inset-0 w-full h-full" />
            <canvas ref={inkCv} className="absolute inset-0 w-full h-full"
                    style={{ touchAction: 'none', cursor: pen ? 'crosshair' : act.current?.kind === 'pan' ? 'grabbing' : 'grab' }}
                    onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={onUp}
                    onDoubleClick={() => !pen && applyFit(fitMode === 'width' ? 'page' : 'width')} />
            {rendering && <div className="absolute top-3 left-1/2 -translate-x-1/2 text-[12.5px] font-sans bg-black/50 rounded-full px-3 py-1">載入第 {page + 1} 頁…</div>}

            {/* 頁面工具列：翻頁、縮放、對齊 */}
            <div className="absolute bottom-3 left-1/2 -translate-x-1/2 flex items-center gap-0.5 bg-[#2F2D33]/90 backdrop-blur rounded-full px-1.5 py-1 shadow-lg font-sans text-white whitespace-nowrap">
                <button className={btn} onClick={() => onPage(page - 1)} disabled={page <= 0} title="上一頁（←）" aria-label="上一頁"><ChevronLeft className="w-4 h-4" /></button>
                <select value={page} onChange={e => onPage(+e.target.value)} aria-label="跳到第幾頁"
                        className="bg-transparent text-xs text-center rounded hover:bg-white/10 px-1 py-1 cursor-pointer">
                    {Array.from({ length: doc.pages }, (_, i) => <option key={i} value={i} className="text-black">{i + 1} / {doc.pages}</option>)}
                </select>
                <button className={btn} onClick={() => onPage(page + 1)} disabled={page >= last} title="下一頁（→）" aria-label="下一頁"><ChevronRight className="w-4 h-4" /></button>
                <span className="w-px h-5 bg-white/20 mx-1" />
                <button className={btn} onClick={() => zoomAt(1 / 1.25)} title="縮小（−）" aria-label="縮小"><ZoomOut className="w-4 h-4" /></button>
                <span className="text-[12.5px] w-10 text-center tabular-nums">{zoomPct}%</span>
                <button className={btn} onClick={() => zoomAt(1.25)} title="放大（+）" aria-label="放大"><ZoomIn className="w-4 h-4" /></button>
                <span className="w-px h-5 bg-white/20 mx-1" />
                <button className={`${btn} ${fitMode === 'page' ? 'bg-white/25' : ''}`} onClick={() => applyFit('page')} title="整頁（0）"><Maximize className="w-3.5 h-3.5" />整頁</button>
                <button className={`${btn} ${fitMode === 'width' ? 'bg-white/25' : ''}`} onClick={() => applyFit('width')} title="頁寬：直式講義用這個，上下拖曳看"><MoveHorizontal className="w-3.5 h-3.5" />頁寬</button>
            </div>
        </div>
    );
}
