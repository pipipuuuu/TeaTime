// ======================================================================
// 檔案：teatime-frontend/src/views/teacher/ClassroomView.jsx
// 這是什麼：「上課」頁（視訊教室）。中間顯示教材或分享的畫面，老師可以用畫筆標註，學生在星星助教看得到。
// 用到的 MCP 工具：
//   records/start_class_session、end_class_session（記錄上課時間和備忘錄）
//   records/get_student_profile（學生資料）
//   library/search_materials、get_material（從教材庫打開教材）
//   calendar/get_class_prep、save_class_practice_result（隨堂練習：備課的答案卡、把結果存進學習紀錄）
// 視訊本身用 WebRTC，不是 MCP（MCP 適合「工具和資料」，不適合即時影音串流）。
// 教學重點：備課時寫好一條一條，上課時在右邊打勾（calendar/save_class_points），不用邊上課邊打字。
// 按「確定下課」後，會用這堂課的教材＋打勾的教學重點，在背景產生課後複習草稿（homework/drafts.js），老師審過才發布；
// 下課畫面可以填課堂回報（ClassReport.jsx），存進學習紀錄、也可以直接傳給家長。
// ======================================================================
import { useCallback, useEffect, useRef, useState } from 'react';
import { MonitorUp, BookOpen, ListChecks, Plus, Check, Loader2, Camera, CameraOff, PhoneOff, User, ArrowLeft, Cloud, Mic, MicOff, Pencil, Lasso, Trash2, Undo2, Redo2, FolderOpen, PanelRightClose, PanelRightOpen, ClipboardCheck, KeyRound, X } from 'lucide-react';
import { callTool } from '../../mcp/client.js';
import { useTool } from '../../mcp/useTool.js';
import { MaterialService } from '../../../services/api.js';
import { driveReady } from '../../auth/google.js';
import { ErrorBox, Btn } from './ui.jsx';
import { createDraftAfterClass, COVERED_MS } from '../../homework/drafts.js';
import { teachingFocus } from '../../homework/prompts.js';
import { drawStroke, inPolygon } from '../../classroom/ink.js';
import { openDoc, canShowAsPages } from '../../classroom/doc.js';
import PageStage from '../../classroom/PageStage.jsx';
import PracticePanel from '../../classroom/PracticePanel.jsx';
import ClassPrepDialog from './ClassPrepDialog.jsx';
import { friendlyError } from '../../errors.js';
import { coreSubject } from '../../subjects.js';
import ClassReport from './ClassReport.jsx';
import { openSignal, iceServers } from '../../classroom/signal.js';

// 上課視訊頁。
// 畫面主要顯示「教材」或「老師分享的畫面」。
// 和學生的視訊用 WebRTC：學生從星星助教 APP 按「加入視訊」，兩邊用同一堂課的 id 當教室。
// 連線訊號（offer／answer／ICE）透過後端 /api/rtc 轉送（classroom/signal.js），老師和學生在不同裝置也能連上；
// 連線用 STUN（後端有設 Cloudflare TURN 時也用 TURN）。視訊本身是兩台裝置直接連，不需要是 MCP server；
// MCP 只負責記錄上課（records/start_class_session、end_class_session）。
//
// 畫筆：老師在教材或分享的畫面上畫，學生看得到。教材用固定寬度（PAGE_W）排版再縮放，
// 兩邊排出來的字一模一樣，筆跡座標才對得上；教材內容、捲動位置、筆跡都用 WebRTC data channel 傳給學生。
// 星星助教那邊（ai-tutor/home.js 的 openClassroom）用同樣的 PAGE_W 和字型。
export const PAGE_W = 720;
export const PAGE_FONT = '"Microsoft JhengHei", "PingFang TC", "Noto Sans TC", sans-serif';
const PEN_COLORS = ['#e5484d', '#3b5bdb', '#26261f'];

// 影片實際顯示的範圍（object-contain 會留黑邊）
function videoBox(video, w, h) {
    const vw = video?.videoWidth || w, vh = video?.videoHeight || h;
    const k = Math.min(w / vw, h / vh);
    return { x: (w - vw * k) / 2, y: (h - vh * k) / 2, w: vw * k, h: vh * k };
}

// React 開發模式會把 effect 跑兩次：同一堂課正在開始時，第二次直接用同一個請求，不要送兩次
const starting = new Map();
// 【第 6 週 P6 冪等】同一堂課只建一筆上課紀錄（React 開發模式會跑兩次 effect）
function startSession(classId, studentId) {
    const key = `${classId}|${studentId}`;
    if (!starting.has(key)) {
        const p = callTool('records', 'start_class_session', { class_id: classId, student_id: studentId })
            .finally(() => setTimeout(() => starting.delete(key), 2000));
        starting.set(key, p);
    }
    return starting.get(key);
}

// ---- 主畫面：教材／分享畫面＋畫筆＋視訊＋下課備忘錄 ----
export default function ClassroomView({ studentId, classId, materialId, noMaterial = false, subject = '', onExit }) {
    const profile = useTool('records', 'get_student_profile', { student_id: studentId });
    const mats = useTool('library', 'search_materials', { query: '*' });
    const prepTool = useTool('calendar', 'get_class_prep', classId ? { class_id: classId } : null);
    const prep = prepTool.data?.prep || null;
    // 這堂課的科目：上國文課就只列國文的教材（排課的科目；臨時上課用學生的第一個科目）
    const subj = coreSubject(subject || profile.data?.student?.subjects?.[0] || '');
    const sameSubject = (m) => !subj || !m.subject || coreSubject(m.subject) === subj;

    // ---- 教學重點：備課寫的清單，上課講了就打勾 ----
    // 老師還沒動過時用備課存的那份；打勾、加重點之後用這裡的
    const [edited, setPoints] = useState(null);
    const points = edited ?? (prepTool.data ? prep?.points || [] : null);
    const [pointDraft, setPointDraft] = useState('');
    const [pointErr, setPointErr] = useState(null);
    const savePoints = (next) => {
        setPoints(next);
        if (!classId) return;
        callTool('calendar', 'save_class_points', { class_id: classId, points: next })
            .then(() => setPointErr(null)).catch(e => setPointErr(friendlyError(e, '打勾沒存到，下課前會再存一次')));
    };
    const togglePoint = (i) => savePoints(points.map((p, j) => (j === i ? { ...p, done: !p.done } : p)));
    const addPoint = () => {
        const t = pointDraft.trim();
        if (!t) return;
        savePoints([...(points || []), { text: t, done: true }]); // 上課臨時加的就是剛講的，直接打勾
        setPointDraft('');
    };

    const [session, setSession] = useState(null);
    const [error, setError] = useState(null);
    const [stage, setStage] = useState('material');
    const [matId, setMatId] = useState('');
    const [material, setMaterial] = useState(null);
    // 教材讀取狀態：idle／loading／needDrive（要老師按按鈕授權雲端）／error
    const [matState, setMatState] = useState({ status: 'idle' });
    const [screenStream, setScreenStream] = useState(null);
    const [camStream, setCamStream] = useState(null);
    const [elapsed, setElapsed] = useState(0);
    const [ending, setEnding] = useState(false);
    const [note, setNote] = useState('');
    const [summary, setSummary] = useState(null);

    const [micStream, setMicStream] = useState(null);
    const [remoteStream, setRemoteStream] = useState(null);
    const [peerState, setPeerState] = useState('waiting');
    const [dcOpen, setDcOpen] = useState(false); // 和學生的資料通道（板面、隨堂練習）通了沒
    const [studentCam, setStudentCam] = useState(true); // 學生有沒有開鏡頭（關的時候不要顯示黑畫面）
    const [studentMic, setStudentMic] = useState(false); // 學生有沒有開麥克風（星星助教一進教室預設關著）
    const [hand, setHand] = useState(false);            // 學生舉手
    const lowerHand = () => { setHand(false); boardSend({ t: 'hand', up: false }); };
    // 學生舉手：像 Google Meet 一樣「叮」一聲，畫面上方跳出大提示、學生的畫面框起來
    useEffect(() => { if (hand) playHandChime(); }, [hand]);

    // ---- 隨堂練習 ----
    const [practiceOpen, setPracticeOpen] = useState(false);
    const [prepDialog, setPrepDialog] = useState(false);
    const practiceApi = useRef(null);
    const sendQuizPageRef = useRef(null);   // 學生要看考卷第幾頁（隨堂練習），在下面準備好考卷後設定
    const [keyDoc, setKeyDoc] = useState(null);       // 老師的詳解版（只在老師這邊顯示）
    const [keyOpen, setKeyOpen] = useState(false);
    const [keyPage, setKeyPage] = useState(0);
    const [keyErr, setKeyErr] = useState(null);
    const keyApi = useRef(null), keyJump = useRef(null);

    const screenRef = useRef(null);
    const camRef = useRef(null);
    const pcRef = useRef(null);
    const hangUpRef = useRef(() => {});

    // ---- 畫筆 ----
    const [pen, setPen] = useState(false);
    const [penColor, setPenColor] = useState(PEN_COLORS[0]);
    const [penMode, setPenMode] = useState('draw'); // draw：畫線；lasso：圈起來刪掉
    const dcRef = useRef(null);
    const strokesRef = useRef({ material: [], screen: [] });
    // 畫筆的上一步／下一步：一般教材、分享畫面各記一份（PDF 教材由 PageStage 自己記，每頁一份）
    const histRef = useRef({});
    const [, setHistTick] = useState(0);
    const [docHist, setDocHist] = useState({ undo: false, redo: false });
    const pageWrapRef = useRef(null), pageRef = useRef(null), pageInkRef = useRef(null), screenInkRef = useRef(null);
    const [zoom, setZoom] = useState(1);
    // PDF／圖片教材：照原本的版面一頁一頁顯示（PageStage）
    const [page, setPage] = useState(0);
    const pageApi = useRef(null);
    const [sideOpen, setSideOpen] = useState(true);
    const fileInput = useRef(null), attachInput = useRef(null);
    const matSelectRef = useRef(null);
    // 打開右上角的「換教材」選單（教材讀不到、還沒選教材時，畫面中間的按鈕用）
    const openMatPicker = () => { const el = matSelectRef.current; if (!el) return; el.focus(); try { el.showPicker?.(); } catch { /* 舊瀏覽器：至少有 focus 框 */ } };
    const [uploading, setUploading] = useState(false);
    const boardSend = (m) => { const dc = dcRef.current; if (dc?.readyState === 'open') dc.send(JSON.stringify(m)); };

    // 傳給學生的畫面：分享畫面時傳分享的畫面，否則傳鏡頭
    const outRef = useRef({});
    outRef.current = {
        video: (stage === 'screen' && screenStream?.getVideoTracks()[0]) || camStream?.getVideoTracks()[0] || null,
        audio: micStream?.getAudioTracks()[0] || null,
    };
    const syncTracks = useCallback(() => {
        for (const t of pcRef.current?.getTransceivers() || []) {
            t.sender.replaceTrack(outRef.current[t.receiver.track.kind] || null).catch(() => {});
        }
    }, []);
    const sendingVideo = !!outRef.current.video;
    useEffect(() => { syncTracks(); }, [camStream, screenStream, stage, micStream, syncTracks]);
    // 告訴學生老師現在有沒有畫面（沒開鏡頭時學生那邊顯示「老師沒有開鏡頭」，不是一片黑）
    useEffect(() => { boardSend({ t: 'cam', on: sendingVideo }); }, [sendingVideo, dcOpen]); // eslint-disable-line react-hooks/exhaustive-deps
    // 告訴學生老師的麥克風有沒有開（關著時學生那邊標示「老師的麥克風關著」）
    useEffect(() => { boardSend({ t: 'mic', on: !!micStream }); }, [micStream, dcOpen]); // eslint-disable-line react-hooks/exhaustive-deps

    // 等學生從星星助教 APP 加入；學生一加入就由老師這邊發起連線
    const room = classId || studentId;
    useEffect(() => {
        const ch = openSignal(room, { onError: (e) => setError({ message: `視訊連線訊號傳不出去：${e.message}` }) });
        const send = (m) => ch.postMessage({ ...m, role: 'teacher' });
        const ice = iceServers();
        // 每次發起連線編一個號碼（cid）：學生回的 answer／ICE 不是這一次的就不理（兩邊差不多同時進教室時會發起兩次）
        // peer：這次連的是學生的哪個視窗；同一個視窗又說一次「我進來了」（兩邊同時進教室）不用重連，免得畫面一直閃
        let pending = [], cid = 0, peer = null, retries = 0, retryTimer = 0;
        const closePeer = () => {
            clearTimeout(retryTimer);
            pcRef.current?.close(); pcRef.current = null; pending = []; peer = null;
            setRemoteStream(null); setDcOpen(false); setStudentCam(true); setStudentMic(false); setHand(false);
        };
        const call = async (who = null) => {
            closePeer();
            peer = who;
            const my = ++cid;
            const iceList = await ice;
            if (my !== cid) return; // 等的時候學生又加入一次：用新的那次
            const pc = new RTCPeerConnection({ iceServers: iceList });
            pcRef.current = pc;
            pc.addTransceiver('video', { direction: 'sendrecv' });
            pc.addTransceiver('audio', { direction: 'sendrecv' });
            const dc = pc.createDataChannel('board');
            dcRef.current = dc;
            dc.onopen = () => { setDcOpen(true); sendBoardStateRef.current(); practiceApi.current?.resend(); };
            dc.onclose = () => { if (dcRef.current === dc) setDcOpen(false); };
            // 學生傳回來的：鏡頭開關、舉手，其他是隨堂練習的答案
            dc.onmessage = (e) => {
                let m;
                try { m = JSON.parse(e.data); } catch { return; /* 看不懂的訊息 */ }
                if (m.t === 'cam') setStudentCam(!!m.on);
                else if (m.t === 'mic') setStudentMic(!!m.on);
                else if (m.t === 'hand') setHand(!!m.up);
                else if (m.t === 'qpage') sendQuizPageRef.current?.(m).catch(() => { /* 畫不出來：學生那邊會一直顯示「載入中」，翻頁會再要一次 */ });   // 學生要看考卷的第幾頁（隨堂練習）
                else practiceApi.current?.onMessage(m);
            };
            syncTracks();
            pc.onicecandidate = (e) => { if (e.candidate) send({ type: 'ice', cid: my, candidate: e.candidate.toJSON() }); };
            pc.ontrack = (e) => setRemoteStream(e.streams[0] || new MediaStream([e.track]));
            pc.onconnectionstatechange = () => {
                if (pcRef.current !== pc) return;
                setPeerState(pc.connectionState);
                if (pc.connectionState === 'connected') retries = 0;
                // 連線失敗（網路切換、對方網路卡住）：自動重連，最多 3 次；之後學生可以按「重新連線」
                if (pc.connectionState === 'failed' && retries < 3) {
                    retries += 1;
                    retryTimer = setTimeout(() => { if (pcRef.current === pc) call(peer); }, 1000 * retries);
                }
            };
            setPeerState('connecting');
            const offer = await pc.createOffer();
            await pc.setLocalDescription(offer);
            if (my !== cid) return;
            send({ type: 'offer', cid: my, sdp: { type: offer.type, sdp: offer.sdp } });
        };
        ch.onmessage = async ({ data }) => {
            if (data.role !== 'student') return;
            const pc = pcRef.current;
            if (data.type === 'join') {
                const live = pc && ['new', 'connecting', 'connected'].includes(pc.connectionState);
                if (!data.retry && live && data.sid && data.sid === peer) return; // 同一個視窗說第二次：這次連線還在進行
                retries = 0;
                call(data.sid || null);
            }
            else if (data.cid !== undefined && data.cid !== cid) return; // 舊的那次連線回來的
            else if (data.type === 'answer' && pc) {
                if (pc.signalingState !== 'have-local-offer') return;
                await pc.setRemoteDescription(data.sdp);
                for (const c of pending.splice(0)) await pc.addIceCandidate(c).catch(() => {});
            } else if (data.type === 'ice' && pc) {
                if (pc.remoteDescription) await pc.addIceCandidate(data.candidate).catch(() => {});
                else pending.push(data.candidate);
            } else if (data.type === 'leave') {
                if (data.sid && peer && data.sid !== peer) return; // 學生舊的視窗（重新整理前那個）離開：不影響新的連線
                closePeer(); setPeerState('left');
            }
        };
        send({ type: 'join' });
        // 按「下課」傳 end：學生那邊會關掉教室、回首頁重新讀課表（重疊的下一堂課才進得去）；其他離開傳 leave
        hangUpRef.current = (type = 'leave') => { send({ type }); closePeer(); };
        return () => { send({ type: 'leave' }); ch.close(); closePeer(); };
    }, [room, syncTracks]);
    // 切到別的視窗、手機切到別的 APP 再回來時，瀏覽器可能把影片暫停（看起來一片黑）：回來時接著播
    useEffect(() => {
        const resume = () => {
            if (document.visibilityState !== 'visible') return;
            document.querySelectorAll('video').forEach(v => { if (v.srcObject && v.paused) v.play().catch(() => {}); });
        };
        document.addEventListener('visibilitychange', resume);
        window.addEventListener('focus', resume);
        return () => { document.removeEventListener('visibilitychange', resume); window.removeEventListener('focus', resume); };
    }, []);
    // 學生的畫面可能在視訊欄或小窗：每次掛上去都接上同一個串流
    const remoteVideoRef = useCallback((el) => { if (el && el.srcObject !== remoteStream) el.srcObject = remoteStream; }, [remoteStream]);

    // 學生連上、換教材、切換教材／分享畫面時，把目前的板面整個傳一次（含已經畫好的筆跡）
    const sendBoardStateRef = useRef(() => {});
    sendBoardStateRef.current = () => {
        if (stage === 'material' && material?.doc) { pageApi.current?.sendState(); return; }
        boardSend({ t: 'stage', stage, title: material?.title || '', text: (material?.text || '').slice(0, 60000),
                    strokes: strokesRef.current[stage] || [] });
        const wrap = pageWrapRef.current;
        if (stage === 'material' && wrap) boardSend({ t: 'scroll', y: wrap.scrollTop / zoom });
    };
    useEffect(() => { sendBoardStateRef.current(); }, [stage, material]);
    // 換教材時，舊教材上的筆跡清掉
    useEffect(() => { strokesRef.current.material = []; histRef.current.material = { undo: [], redo: [] }; setHistTick(t => t + 1); redraw('material'); }, [material]); // eslint-disable-line react-hooks/exhaustive-deps

    // 教材用固定寬度排版，再依畫面寬度縮放（CSS zoom）
    useEffect(() => {
        const wrap = pageWrapRef.current;
        if (!wrap) return;
        const ro = new ResizeObserver(() => { setZoom(Math.max(0.3, wrap.clientWidth / PAGE_W)); requestAnimationFrame(() => redraw('material')); });
        ro.observe(wrap);
        return () => ro.disconnect();
    }, [material, stage]);

    // 畫布只跟看得到的範圍一樣大（以前跟整份教材一樣高，長的 PDF 會高到好幾萬 px，每畫一筆都很慢）。
    // 大小只有變了才重設（重設會清空畫布）；用螢幕實際像素，線才不會糊。
    const fit = (c) => {
        const dpr = window.devicePixelRatio || 1, w = Math.round(c.clientWidth * dpr), h = Math.round(c.clientHeight * dpr);
        if (c.width !== w || c.height !== h) { c.width = w; c.height = h; }
        // 不用 desynchronized（低延遲模式）：有些 Windows 顯示卡會把它畫成整片黑色，蓋住下面的教材
        const ctx = c.getContext('2d');
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        return ctx;
    };
    // 目前板面的畫布，和「筆跡座標 → 畫布座標」的換算；k 是線寬要乘的倍數
    const surface = (which) => {
        if (which === 'material') {
            // 位置用外層捲動框（沒有縮放）算；縮放過的教材本身量出來的位置單位不一致
            const c = pageInkRef.current, wrap = pageWrapRef.current;
            if (!c || !wrap) return null;
            const ctx = fit(c), cr = c.getBoundingClientRect(), wr = wrap.getBoundingClientRect();
            const ox = wr.left - cr.left - wrap.scrollLeft, oy = wr.top - cr.top - wrap.scrollTop;
            return { c, ctx, map: (x, y) => [ox + x * zoom, oy + y * zoom], k: zoom };
        }
        const c = screenInkRef.current;
        if (!c) return null;
        const ctx = fit(c);
        const box = videoBox(screenRef.current, c.clientWidth, c.clientHeight);
        return { c, ctx, map: (x, y) => [box.x + x * box.w, box.y + y * box.h], k: box.w / 1000 };
    };
    const lassoRef = useRef(null);
    const redraw = (which) => {
        const s = surface(which);
        if (!s) return;
        s.ctx.clearRect(0, 0, s.c.clientWidth, s.c.clientHeight);
        strokesRef.current[which].forEach(st => drawStroke(s.ctx, { ...st, size: st.size * s.k }, s.map));
        const lasso = lassoRef.current;
        if (lasso && which === stage && lasso.length > 1) {
            const ctx = s.ctx;
            ctx.save();
            ctx.setLineDash([6, 4]); ctx.lineWidth = 1.5; ctx.strokeStyle = '#3b5bdb'; ctx.fillStyle = 'rgba(59,91,219,0.08)';
            ctx.beginPath();
            lasso.forEach(([x, y], i) => { const [px, py] = s.map(x, y); i ? ctx.lineTo(px, py) : ctx.moveTo(px, py); });
            ctx.closePath(); ctx.fill(); ctx.stroke();
            ctx.restore();
        }
    };
    useEffect(() => { redraw('material'); }, [zoom, material]); // eslint-disable-line react-hooks/exhaustive-deps

    // 在畫布上畫：教材用頁面座標（px），分享畫面用影片範圍內的比例（0～1）
    const toPoint = (c, cx, cy) => {
        if (stage === 'material') {
            const wrap = pageWrapRef.current, w = wrap.getBoundingClientRect();
            return [(cx - w.left + wrap.scrollLeft) / zoom, (cy - w.top + wrap.scrollTop) / zoom];
        }
        const r = c.getBoundingClientRect();
        const box = videoBox(screenRef.current, r.width, r.height);
        return [(cx - r.left - box.x) / box.w, (cy - r.top - box.y) / box.h];
    };
    // 一次移動可能有好幾個點（瀏覽器合併的事件），都拿來畫才會順
    const pointsOf = (e) => {
        const c = e.currentTarget, list = e.nativeEvent.getCoalescedEvents?.() || [];
        return (list.length ? list : [e]).map(ev => toPoint(c, ev.clientX, ev.clientY));
    };
    // 傳給學生的點先存起來，每一格畫面（約 16ms）送一次
    const outPts = useRef({ id: null, pts: [], raf: 0 });
    const flushPts = () => {
        const o = outPts.current;
        cancelAnimationFrame(o.raf); o.raf = 0;
        if (o.pts.length) boardSend({ t: 'pts', stage, id: o.id, pts: o.pts });
        o.pts = [];
    };
    const drawing = useRef(null);
    const onPenDown = (e) => {
        if (!pen) return;
        try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* 已經放開的指標 */ }
        const [x, y] = toPoint(e.currentTarget, e.clientX, e.clientY);
        if (penMode === 'lasso') { lassoRef.current = [[x, y]]; drawing.current = 'lasso'; return; }
        const st = { id: Date.now() + Math.random(), color: penColor, size: stage === 'material' ? 3 : 4, pts: [[x, y]] };
        rememberInk(stage);
        strokesRef.current[stage].push(st);
        drawing.current = st;
        boardSend({ t: 'start', stage, id: st.id, color: st.color, size: st.size, x, y });
        const s = surface(stage);
        if (s) drawStroke(s.ctx, { ...st, size: st.size * s.k }, s.map);
    };
    const onPenMove = (e) => {
        const st = drawing.current;
        if (!st) return;
        const pts = pointsOf(e);
        if (st === 'lasso') {
            lassoRef.current.push(...pts);
            if (!outPts.current.raf) outPts.current.raf = requestAnimationFrame(() => { outPts.current.raf = 0; redraw(stage); });
            return;
        }
        // 只畫新的這一小段，不用整張重畫
        const s = surface(stage);
        if (s) drawStroke(s.ctx, { ...st, size: st.size * s.k, pts: [st.pts[st.pts.length - 1], ...pts] }, s.map);
        st.pts.push(...pts);
        const o = outPts.current;
        if (o.id !== st.id) { flushPts(); o.id = st.id; }
        o.pts.push(...pts);
        if (!o.raf) o.raf = requestAnimationFrame(flushPts);
    };
    const onPenUp = () => {
        const st = drawing.current;
        drawing.current = null;
        if (st === 'lasso') {
            const poly = lassoRef.current || [];
            lassoRef.current = null;
            cancelAnimationFrame(outPts.current.raf); outPts.current.raf = 0;
            // 筆跡只要有一個點在圈圈裡就刪掉
            const ids = poly.length > 2 ? strokesRef.current[stage].filter(s => s.pts.some(p => inPolygon(p, poly))).map(s => s.id) : [];
            if (ids.length) {
                rememberInk(stage);
                strokesRef.current[stage] = strokesRef.current[stage].filter(s => !ids.includes(s.id));
                boardSend({ t: 'erase', stage, ids });
            }
            redraw(stage);
        } else if (st) flushPts();
    };
    const clearInk = () => {
        if (stage === 'material' && material?.doc) { pageApi.current?.clearInk(); return; }
        if (!strokesRef.current[stage].length) return;
        rememberInk(stage);
        strokesRef.current[stage] = []; boardSend({ t: 'clear', stage }); redraw(stage);
    };
    // ---- 上一步／下一步 ----
    const histOf = (which) => (histRef.current[which] ||= { undo: [], redo: [] });
    const rememberInk = (which) => {
        const h = histOf(which);
        h.undo.push(strokesRef.current[which].slice());
        if (h.undo.length > 100) h.undo.shift();
        h.redo = [];
        setHistTick(t => t + 1);
    };
    const stepInk = (from, to) => {
        const which = stage, h = histOf(which);
        if (!h[from].length) return;
        h[to].push(strokesRef.current[which].slice());
        strokesRef.current[which] = h[from].pop();
        // 學生那邊：先清掉，再一筆一筆重送（用原本就有的訊息）
        boardSend({ t: 'clear', stage: which });
        for (const st of strokesRef.current[which]) {
            const [x, y] = st.pts[0];
            boardSend({ t: 'start', stage: which, id: st.id, color: st.color, size: st.size, x, y });
            for (let i = 1; i < st.pts.length; i += 200) boardSend({ t: 'pts', stage: which, id: st.id, pts: st.pts.slice(i, i + 200) });
        }
        redraw(which);
        setHistTick(t => t + 1);
    };
    const onDoc = stage === 'material' && !!material?.doc;
    const undoInk = () => (onDoc ? pageApi.current?.undo() : stepInk('undo', 'redo'));
    const redoInk = () => (onDoc ? pageApi.current?.redo() : stepInk('redo', 'undo'));
    const canUndo = onDoc ? docHist.undo : !!histRef.current[stage]?.undo.length;
    const canRedo = onDoc ? docHist.redo : !!histRef.current[stage]?.redo.length;
    // 快捷鍵：Ctrl+Z 上一步；Ctrl+Y 或 Ctrl+Shift+Z 下一步（在輸入框裡打字時不算）
    const inkKeys = useRef({});
    inkKeys.current = { undoInk, redoInk };
    useEffect(() => {
        const onKey = (e) => {
            if (!(e.ctrlKey || e.metaKey) || /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName) || e.target.isContentEditable) return;
            const k = e.key.toLowerCase();
            if (k === 'z' && !e.shiftKey) { e.preventDefault(); inkKeys.current.undoInk(); }
            else if (k === 'y' || (k === 'z' && e.shiftKey)) { e.preventDefault(); inkKeys.current.redoInk(); }
        };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
    }, []);
    const scrollRaf = useRef(0);
    const onPageScroll = (e) => {
        boardSend({ t: 'scroll', y: e.currentTarget.scrollTop / zoom });
        if (!scrollRaf.current) scrollRaf.current = requestAnimationFrame(() => { scrollRaf.current = 0; redraw('material'); });
    };

    // 開始上課：寫一筆上課紀錄（冪等：同一堂課重複按不會多一筆；後端也會擋同時進來的兩次）
    useEffect(() => {
        let alive = true;
        startSession(classId, studentId)
            .then(r => alive && setSession(r.session))
            .catch(e => alive && setError(e));
        return () => { alive = false; };
    }, [classId, studentId]);

    useEffect(() => {
        if (!session) return;
        const t = setInterval(() => setElapsed(Math.floor((Date.now() - new Date(session.startedAt)) / 1000)), 1000);
        return () => clearInterval(t);
    }, [session]);

    useEffect(() => {
        // 課表指定的教材還在教材庫裡就用它，不然用第一份（課程還沒指定教材時 materialId 是空的）
        const list = mats.data?.materials;
        if (noMaterial && !materialId) return; // 排課時選了「不用教材」：不要自動打開第一份教材
        if (matId || !list?.length) return;
        const pick = list.find(m => m.id === materialId) || list.find(m => m.subject && sameSubject(m)) || (!subj && list[0]);
        if (pick) setMatId(pick.id);
    }, [mats.data, matId, materialId, noMaterial]); // eslint-disable-line react-hooks/exhaustive-deps

    // 讀教材。Google 雲端的教材後端讀不到內容，由瀏覽器用老師的授權從雲端讀；
    // 還沒授權時不能自己跳授權視窗（瀏覽器會擋），先停在 needDrive 等老師按按鈕（clicked=true）
    const loadSeq = useRef(0);
    const loadMaterial = useCallback(async (id, clicked = false) => {
        if (!id) return;
        const seq = ++loadSeq.current;
        const meta = mats.data?.materials?.find(m => m.id === id);
        const isDrive = meta?.source === 'drive';
        setMaterial(null);
        if (isDrive && !clicked && !driveReady()) { setMatState({ status: 'needDrive', title: meta.title }); return; }
        setMatState({ status: 'loading', title: meta?.title || '', isDrive });
        try {
            let m, file = null;
            if (isDrive) {
                const r = await MaterialService.getMaterialContent(id);
                m = { material_id: r.id, title: r.filename, text: r.content || '', _meta: { source: 'google_drive' }, driveFileId: r.driveFileId };
                file = await MaterialService.getMaterialFile(id, { source: 'drive', driveFileId: r.driveFileId, mimeType: r.mimeType, filename: r.filename });
            } else {
                [m, file] = await Promise.all([
                    callTool('library', 'get_material', { material_id: id }),
                    MaterialService.getMaterialFile(id, { filename: meta?.title }).catch(() => null),
                ]);
            }
            // PDF／圖片：照原本的版面顯示；打不開（壞檔、Word）就用轉出來的文字
            if (file && canShowAsPages(file.mimeType, file.filename)) {
                m.doc = await openDoc(file.blob, file.mimeType, file.filename).catch(() => null);
            }
            if (seq !== loadSeq.current) { m.doc?.close(); return; } // 讀的時候老師已經換了別份
            setPage(0);
            setMaterial(m);
            setMatState({ status: 'idle' });
        } catch (e) {
            if (seq !== loadSeq.current) return;
            setMatState({ status: 'error', title: meta?.title || '', isDrive, message: friendlyError(e, '讀取教材失敗') });
        }
    }, [mats.data]);
    const skipLoad = useRef(null); // 剛從電腦打開的檔案已經在手上，不用再讀一次
    useEffect(() => {
        if (matId && matId === skipLoad.current) { skipLoad.current = null; return; }
        loadMaterial(matId);
    }, [matId]); // eslint-disable-line react-hooks/exhaustive-deps
    // 換教材或離開時，關掉舊的 PDF（釋放記憶體）
    useEffect(() => () => material?.doc?.close(), [material]);

    // 舊教材只有文字：補上原始 PDF／圖片，馬上換成一頁一頁的版面
    const attachOriginal = async (e) => {
        const file = e.target.files?.[0];
        e.target.value = '';
        if (!file || !matId) return;
        setUploading(true);
        try {
            await MaterialService.attachMaterialFile(matId, file);
            const doc = await openDoc(file, file.type, file.name);
            if (!doc) throw new Error('請選 PDF 或圖片');
            setPage(0);
            setMaterial(m => ({ ...m, doc }));
        } catch (err) {
            setError({ message: `沒辦法補上「${file.name}」：${friendlyError(err, '上傳失敗')}` });
        } finally { setUploading(false); }
    };

    // 上課中直接打開電腦裡的檔案：存進教材庫（留原始檔），馬上顯示
    const openLocalFile = async (e) => {
        const file = e.target.files?.[0];
        e.target.value = '';
        if (!file) return;
        setUploading(true);
        try {
            const subject = profile.data?.student?.subjects?.[0] || '';
            const saved = await MaterialService.uploadMaterial(file, subject, profile.data?.student?.grade || '');
            const doc = canShowAsPages(file.type, file.name) ? await openDoc(file, file.type, file.name).catch(() => null) : null;
            mats.reload();
            setStage('material');
            if (!doc) { setMatId(saved.id); return; } // Word、文字檔：照一般教材讀文字
            ++loadSeq.current;
            skipLoad.current = saved.id;
            setMatId(saved.id);
            setPage(0);
            setMaterial({ material_id: saved.id, title: saved.filename, text: '', doc });
            setMatState({ status: 'idle' });
        } catch (err) {
            setError({ message: `打不開「${file.name}」：${friendlyError(err, '上傳失敗')}` });
        } finally { setUploading(false); }
    };

    useEffect(() => { if (screenRef.current) screenRef.current.srcObject = screenStream; }, [screenStream, stage]);
    useEffect(() => { if (camRef.current) camRef.current.srcObject = camStream; }, [camStream]);

    // 離開頁面時關掉鏡頭和分享
    const streamsRef = useRef({});
    streamsRef.current = { screenStream, camStream, micStream };
    useEffect(() => () => {
        Object.values(streamsRef.current).forEach(s => s?.getTracks().forEach(t => t.stop()));
    }, []);

    // 開鏡頭、分享畫面要等瀏覽器的權限視窗：等的時候再按一次不要再開一個（多開的會一直留著，下課也關不掉）
    const [busy, setBusy] = useState(null);
    const busyRef = useRef(null);
    const once = (name, fn) => async () => {
        if (busyRef.current) return;
        busyRef.current = name; setBusy(name);
        try { await fn(); } finally { busyRef.current = null; setBusy(null); }
    };
    const stopStream = (s) => s?.getTracks().forEach(t => t.stop());

    // 分享畫面：還在分享時按＝切回分享的畫面；正在看分享的畫面時按＝停止分享
    const shareScreen = once('screen', async () => {
        const cur = streamsRef.current.screenStream;
        if (cur?.getVideoTracks()[0]?.readyState === 'live') {
            if (stage !== 'screen') { setStage('screen'); return; }
            stopStream(cur); setScreenStream(null); setStage('material'); return;
        }
        try {
            const s = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: false });
            s.getVideoTracks()[0].addEventListener('ended', () => {
                setScreenStream(x => (x === s ? null : x));
                if (streamsRef.current.screenStream === s) setStage('material');
            });
            stopStream(streamsRef.current.screenStream);
            setScreenStream(s);
            setStage('screen');
        } catch {
            setError({ message: '沒有開始分享畫面（被取消或瀏覽器不支援）' });
        }
    });

    const toggleCam = once('cam', async () => {
        const cur = streamsRef.current.camStream;
        if (cur) { stopStream(cur); setCamStream(null); return; }
        try {
            setCamStream(await navigator.mediaDevices.getUserMedia({ video: true, audio: false }));
        } catch {
            setError({ message: '無法開啟鏡頭，請確認瀏覽器權限' });
        }
    });

    const toggleMic = once('mic', async () => {
        const cur = streamsRef.current.micStream;
        if (cur) { stopStream(cur); setMicStream(null); return; }
        try {
            setMicStream(await navigator.mediaDevices.getUserMedia({ audio: true }));
        } catch {
            setError({ message: '無法開啟麥克風，請確認瀏覽器權限' });
        }
    });

    // ---- 這堂課上到哪幾頁：每頁累計停留時間、哪幾頁有畫筆記（下課出題只用這些頁） ----
    // 只在上課中（有 session）、畫面正在顯示 PDF／圖片教材時計時；同一份教材翻回來看會累加
    const coverage = useRef({}); // { [materialId]: { ms: { [page]: 毫秒 }, ink: Set<page> } }
    const viewing = useRef({ id: null, page: null, since: 0 });
    const flushPage = () => {
        const v = viewing.current;
        if (v.id && v.page != null && v.since) {
            const c = (coverage.current[v.id] ||= { ms: {}, ink: new Set() });
            c.ms[v.page] = (c.ms[v.page] || 0) + (Date.now() - v.since);
        }
        v.since = Date.now();
    };
    const showingDoc = !!(session && stage === 'material' && material?.doc);
    useEffect(() => {
        flushPage();
        viewing.current = { id: showingDoc ? material.material_id : null, page: showingDoc ? page : null, since: Date.now() };
    }, [showingDoc, page, material]); // eslint-disable-line react-hooks/exhaustive-deps
    const markInk = (m) => {
        if (m?.t !== 'start' || m.stage !== 'doc' || !material?.material_id) return;
        (coverage.current[material.material_id] ||= { ms: {}, ink: new Set() }).ink.add(m.page);
    };
    /** 下課時算出上到的頁面：停留滿 COVERED_MS，或老師在那頁畫過筆記 */
    const coveredPages = async () => {
        flushPage();
        const doc = material?.doc, c = coverage.current[material?.material_id];
        if (!doc || !c) return null;
        const minutes = {};
        for (const [p, ms] of Object.entries(c.ms)) minutes[p] = Math.round(ms / 6000) / 10; // 0.1 分鐘
        const selected = Object.keys(c.ms).map(Number).filter(p => c.ms[p] >= COVERED_MS || c.ink.has(p));
        for (const p of c.ink) if (!selected.includes(p)) selected.push(p);
        if (!selected.length) return null;
        const texts = await doc.pageTexts().catch(() => []);
        if (!texts.length) return null; // 圖片教材、讀不到文字：照原本的方式用整份教材
        return { total: doc.pages, texts, minutes, ink: [...c.ink], selected: selected.sort((a, b) => a - b) };
    };

    // 下課：後端剛睡醒時要等幾秒，等的時候按鈕會顯示「下課中…」，再按也不會送第二次（以前會出好幾份一樣的課後複習）
    const endClass = once('end', async () => {
        try {
            // 先算有上到的頁面（掛斷、關掉教材前；沒有翻頁紀錄就用整份出題）
            const pages = await coveredPages().catch(() => null);
            await practiceApi.current?.save().catch(() => {}); // 隨堂練習還沒存的，下課時存進學習紀錄
            // 課後複習和學習紀錄用的重點：打勾的教學重點＋右邊補充的備註
            const done = (points || []).filter(p => p.done).map(p => p.text);
            const focus = [...done, note.trim()].filter(Boolean).join('\n');
            if (classId && points?.length) await callTool('calendar', 'save_class_points', { class_id: classId, points }).catch(() => {});
            const r = await callTool('records', 'end_class_session', { session_id: session.id, note: focus });
            hangUpRef.current('end');
            Object.values(streamsRef.current).forEach(stopStream);
            setScreenStream(null); setCamStream(null); setMicStream(null);
            setSummary({ ...r, draftFocus: focus, planned: (points || []).map(p => p.text), done, note: note.trim() });
            // 下課就在背景出課後複習草稿（不用等），老師之後在「管理學生 → 課後作業」檢查再發布
            const id = material?.material_id || matId;
            const meta = mats.data?.materials?.find(m => m.id === id);
            createDraftAfterClass({
                studentId, studentName, sessionId: session.id, classId,
                subject: meta?.subject || profile.data?.student?.subjects?.[0] || '數學',
                // 出題只用教學內容：交代作業、發通知書這種交代事項不算教學重點（學習紀錄還是記完整的）
                focus: teachingFocus(focus), materialId: id, materialTitle: material?.title || meta?.title, materialText: material?.text, pages,
            });
        } catch (e) { setError(e); }
    });

    // 打開隨堂練習時才讀詳解版（只在老師的瀏覽器，不傳給學生）
    const keyId = prep?.keyMaterialId || null;
    useEffect(() => {
        if (!practiceOpen || !keyId || keyDoc?.id === keyId) return;
        let alive = true;
        setKeyErr(null);
        (async () => {
            const meta = (await MaterialService.listMaterials()).find(m => m.id === keyId);
            if (!meta) throw new Error('詳解版已經從教材庫刪掉了');
            const f = await MaterialService.getMaterialFile(keyId, meta);
            if (!f) throw new Error('詳解版沒有原始檔');
            const d = await openDoc(f.blob, f.mimeType, f.filename || meta.filename);
            if (!d) throw new Error('詳解版不是 PDF 或圖片');
            if (!alive) { d.close(); return; }
            setKeyPage(0);
            setKeyDoc({ id: keyId, doc: d, title: meta.filename }); // 舊的那份在下面的 effect 關掉
        })().catch(e => alive && setKeyErr(e.message));
        return () => { alive = false; };
    }, [practiceOpen, keyId]); // eslint-disable-line react-hooks/exhaustive-deps
    useEffect(() => () => keyDoc?.doc.close(), [keyDoc]);
    // 詳解打開後，跳到剛剛點的那一題
    useEffect(() => {
        if (keyOpen && keyDoc && keyJump.current) { const j = keyJump.current; keyJump.current = null; keyApi.current?.goTo(j.page, j.y); }
    }, [keyOpen, keyDoc]);
    const posOn = prep?.posMaterialId || keyId || prep?.examMaterialId;
    const examShown = !!material?.doc && material.material_id === prep?.examMaterialId;
    const jumpKey = (pos) => {
        if (!pos) return;
        if (posOn === keyId && keyId) {
            if (keyOpen && keyDoc) keyApi.current?.goTo(pos.page, pos.y);
            else { keyJump.current = pos; setKeyOpen(true); }
        } else if (examShown) pageApi.current?.goTo(pos.page, pos.y);
    };
    // 學生的畫面也跳到這一題：位置是在考卷上找的，或詳解版和考卷頁數一樣（同一份卷子的學生版／教師版）
    const canShowStudent = examShown && (posOn === prep?.examMaterialId || (!!keyDoc && keyDoc.doc.pages === material.doc.pages));
    const showStudent = (pos) => { setStage('material'); pageApi.current?.goTo(pos.page, pos.y); };
    // 學生的答案和對錯標在考卷上（只畫在老師這邊）：位置在哪一份上找的，就畫在哪一份
    const [quizMarks, setQuizMarks] = useState(null);
    const marksOnKey = !!quizMarks && !!keyId && posOn === keyId;
    const marksOnMain = !!quizMarks && canShowStudent;
    // 跟著學生翻到他在看的那一頁（考卷要在主畫面上）
    const followStudent = examShown ? (p) => { setStage('material'); pageApi.current?.goTo(p); } : null;

    // ---- 隨堂練習：學生自己翻考卷看題目 ----
    // 答案卡只有題號，題目在考卷上；老師畫面一次只有一頁，學生要能自己翻到每一題。
    // 只傳「考卷（學生看的）」那份的頁面，詳解版永遠不會傳給學生
    const examId = prep?.examMaterialId || null;
    const hasCard = !!prep?.sections?.length;
    const [examDoc, setExamDoc] = useState(null);   // { id, doc }：考卷沒有正在畫面上時另外打開
    useEffect(() => {
        if (!examId || !hasCard || examShown || examDoc?.id === examId) return;
        let alive = true;
        (async () => {
            const meta = (await MaterialService.listMaterials()).find(m => m.id === examId);
            if (!meta) return;
            const f = await MaterialService.getMaterialFile(examId, meta);
            if (!f || !canShowAsPages(f.mimeType, f.filename || meta.filename)) return;   // Word、文字檔沒有頁面可以給
            const d = await openDoc(f.blob, f.mimeType, f.filename || meta.filename);
            if (!d) return;
            if (!alive) { d.close(); return; }
            setExamDoc({ id: examId, doc: d });
        })().catch(() => { /* 讀不到考卷：學生那邊會說「題目看老師的畫面」 */ });
        return () => { alive = false; };
    }, [examId, hasCard, examShown]); // eslint-disable-line react-hooks/exhaustive-deps
    useEffect(() => () => examDoc?.doc.close(), [examDoc]);
    const quizDoc = examShown ? material.doc : examDoc?.id === examId ? examDoc.doc : null;
    // 題目位置是在考卷上找的（或詳解版和考卷頁數一樣），學生點題號才能跳到那一題
    const quizPosOk = !!quizDoc && (posOn === examId || (!!keyDoc && keyDoc.id === posOn && keyDoc.doc.pages === quizDoc.pages));
    // 學生要第幾頁就畫那一頁傳過去（同一份考卷畫過的頁記著，不用重畫）
    const quizPageCache = useRef(new WeakMap());
    useEffect(() => {
        const d = quizDoc, cache = quizPageCache.current;
        sendQuizPageRef.current = async (m) => {
            const p = Number(m.page);
            if (!d || !Number.isInteger(p) || p < 0 || p >= d.pages) return;
            if (!cache.has(d)) cache.set(d, new Map());
            const pages = cache.get(d);
            if (!pages.has(p)) pages.set(p, (await d.render(p, 1100)).toDataURL('image/jpeg', 0.8));
            const data = pages.get(p), CHUNK = 60000, n = Math.ceil(data.length / CHUNK);
            for (let i = 0; i < n; i++) boardSend({ t: 'qimg', page: p, i, n, d: data.slice(i * CHUNK, (i + 1) * CHUNK) });
        };
    });

    const mm = String(Math.floor(elapsed / 60)).padStart(2, '0');
    const ss = String(elapsed % 60).padStart(2, '0');
    const studentName = profile.data?.student?.name || '學生';

    if (summary) {
        return <ClassReport summary={summary} studentId={studentId} studentName={studentName} subject={subject || profile.data?.student?.subjects?.[0] || ''}
                            onExit={onExit} />;
    }

    return (
        <div className="h-full flex flex-col bg-[#2F2D33] text-white relative">
            {/* 學生舉手：畫面上方的大提示（Google Meet 的樣子），按「放下手」或學生自己放下就消失 */}
            {hand && (
                <div role="alert" className="absolute top-14 left-1/2 -translate-x-1/2 z-40 flex items-center gap-3 rounded-2xl bg-[#E5D298] text-[#3F3B44] shadow-2xl pl-3 pr-2 py-2 font-sans">
                    <span className="relative flex w-10 h-10 items-center justify-center rounded-full bg-white text-2xl">
                        <span className="absolute inset-0 rounded-full bg-white animate-ping opacity-60" />
                        <span className="relative">✋</span>
                    </span>
                    <span className="text-base font-semibold whitespace-nowrap">{studentName} 舉手了</span>
                    <button onClick={lowerHand} className="ml-1 rounded-full bg-[#3F3B44] text-white text-sm px-3 py-1.5 hover:bg-black">放下手</button>
                </div>
            )}
            <div className="h-12 flex items-center justify-between px-4 border-b border-white/10 flex-shrink-0">
                <div className="flex items-center gap-3 min-w-0">
                    <button onClick={onExit} className="p-1 rounded hover:bg-white/10"><ArrowLeft className="w-4 h-4" /></button>
                    <span className="font-sans text-sm truncate">與 {studentName} 上課中</span>
                    <span className="font-mono text-xs bg-[#BA8781] rounded px-1.5 py-0.5">● {mm}:{ss}</span>
                    {hand && (
                        <button onClick={lowerHand} title="按一下把學生的手放下"
                                className="flex-shrink-0 text-xs font-sans bg-[#E5D298] text-[#5D5963] rounded-full px-2.5 py-0.5">✋ {studentName} 舉手了</button>
                    )}
                </div>
                <div className="flex items-center gap-2 min-w-0">
                {material && (
                    <span className="hidden sm:flex items-center gap-1 text-[12.5px] font-sans text-white/60 flex-shrink-0">
                        {material._meta?.source === 'google_drive' ? <Cloud className="w-3.5 h-3.5" /> : <BookOpen className="w-3.5 h-3.5" />}
                        {material._meta?.source === 'google_drive' ? '雲端教材' : '教材庫'}
                    </span>
                )}
                <label title="換一份教材" className="flex items-center gap-1.5 min-w-0 rounded-lg border border-white/30 bg-white/15 hover:bg-white/25 focus-within:ring-2 focus-within:ring-[#8299A8] pl-2.5 pr-1 py-1 cursor-pointer">
                    <BookOpen className="w-4 h-4 flex-shrink-0 text-white/80" />
                    <span className="text-xs font-sans text-white/70 flex-shrink-0">換教材</span>
                    <select ref={matSelectRef} value={matId} onChange={e => { setMatId(e.target.value); setStage('material'); }} aria-label="換教材"
                            className="bg-transparent text-white text-sm font-sans font-medium min-w-0 max-w-[36vw] focus:outline-none cursor-pointer">
                        {!matId && <option value="" className="text-black">— 選一份教材 —</option>}
                        {(mats.data?.materials || []).filter(m => sameSubject(m) || m.id === matId).map(m => (
                            <option key={m.id} value={m.id} className="text-black">{m.kind === 'exam' ? '［考卷］' : ''}{m.title}</option>
                        ))}
                    </select>
                </label>
                <input ref={fileInput} type="file" accept=".pdf,.png,.jpg,.jpeg,.webp,.docx,.txt,.md" className="hidden" onChange={openLocalFile} />
                <button onClick={() => fileInput.current?.click()} disabled={uploading} title="直接打開電腦或平板裡的 PDF、圖片（會存進教材庫）"
                        className="flex-shrink-0 flex items-center gap-1 text-xs font-sans bg-white/10 hover:bg-white/20 rounded px-2 py-1 disabled:opacity-50">
                    {uploading ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <FolderOpen className="w-3.5 h-3.5" />}<span className="hidden sm:inline">開啟檔案</span>
                </button>
                <button onClick={() => setSideOpen(v => !v)} title={sideOpen ? '收起視訊欄，教材放大' : '打開視訊欄'} aria-label={sideOpen ? '收起視訊欄' : '打開視訊欄'}
                        className="hidden md:block flex-shrink-0 p-1 rounded hover:bg-white/10">
                    {sideOpen ? <PanelRightClose className="w-4 h-4" /> : <PanelRightOpen className="w-4 h-4" />}
                </button>
                </div>
            </div>

            {error && <div className="p-2"><ErrorBox error={error} /></div>}

            <div className="flex-1 min-h-0 flex flex-col md:flex-row gap-3 p-3">
                {/* 主畫面：教材 或 分享的畫面 */}
                <div className="relative flex-1 min-h-0 min-w-0 rounded-xl bg-black/30 overflow-hidden flex items-center justify-center">
                    {stage === 'screen' && screenStream ? (
                        <div className="relative w-full h-full">
                            <video ref={screenRef} autoPlay playsInline muted className="w-full h-full object-contain"
                                   onLoadedMetadata={() => redraw('screen')} />
                            <canvas ref={screenInkRef} className="absolute inset-0 w-full h-full"
                                    style={{ pointerEvents: pen ? 'auto' : 'none', cursor: pen ? 'crosshair' : 'default', touchAction: 'none' }}
                                    onPointerDown={onPenDown} onPointerMove={onPenMove} onPointerUp={onPenUp} onPointerCancel={onPenUp} />
                        </div>
                    ) : material?.doc ? (
                        <PageStage doc={material.doc} title={material.title} page={page} onPage={p => setPage(Math.max(0, Math.min(material.doc.pages - 1, p)))}
                                   pen={pen} penColor={penColor} penMode={penMode} send={(m) => { markInk(m); boardSend(m); }} apiRef={pageApi} onHistory={setDocHist}
                                   marks={marksOnMain ? quizMarks : null} />
                    ) : material ? (
                        <div className="relative w-full h-full">
                        {/* 只有文字（舊教材當初沒留原始檔）：說明為什麼沒有翻頁、縮放，並可以補上原始檔 */}
                        {material._meta?.source !== 'google_drive' && mats.data?.materials?.find(m => m.id === material.material_id)?.kind !== 'exam' && (
                            <div className="absolute top-2 left-2 right-2 z-10 flex flex-wrap items-center gap-2 rounded-lg bg-[#2F2D33]/90 backdrop-blur px-3 py-2 text-xs font-sans text-white shadow-lg">
                                <span className="flex-1 min-w-48">這份教材當初只存了文字，看不到原本的版面，也不能翻頁、縮放。補上原始 PDF 或圖片，就會照原本的樣子一頁一頁顯示。</span>
                                <input ref={attachInput} type="file" accept=".pdf,.png,.jpg,.jpeg,.webp" className="hidden" onChange={attachOriginal} />
                                <button onClick={() => attachInput.current?.click()} disabled={uploading}
                                        className="flex items-center gap-1 bg-[#8299A8] hover:bg-[#6f8796] rounded-md px-2.5 py-1 font-medium disabled:opacity-50">
                                    {uploading ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <FolderOpen className="w-3.5 h-3.5" />}補上原始 PDF
                                </button>
                            </div>
                        )}
                        <div ref={pageWrapRef} onScroll={onPageScroll} className="w-full h-full overflow-auto bg-[#FDFCF8]">
                            {/* 固定寬度排版、再縮放：學生那邊排出來一模一樣，筆跡才對得上 */}
                            <div ref={pageRef} className="relative" style={{ width: PAGE_W, zoom, fontFamily: PAGE_FONT, color: '#5D5963', padding: 40, boxSizing: 'border-box' }}>
                                <h3 style={{ fontSize: 26, fontWeight: 700, lineHeight: 1.4, margin: '0 0 16px' }}>{material.title}</h3>
                                <pre style={{ whiteSpace: 'pre-wrap', wordBreak: 'break-word', fontFamily: PAGE_FONT, fontSize: 18, lineHeight: 1.75, margin: 0 }}>{material.text}</pre>
                                {!material.text.trim() && (
                                    <p style={{ fontSize: 16, lineHeight: 1.7 }} className="opacity-70">
                                        這份檔案讀不到文字（可能是掃描成圖片的 PDF），學生那邊也只會看到標題。可以改用「分享畫面」，把開著這份檔案的視窗分享給學生。
                                        {material.driveFileId && <> <a href={`https://drive.google.com/file/d/${material.driveFileId}/view`} target="_blank" rel="noreferrer" className="underline">在 Google 雲端開啟</a></>}
                                    </p>
                                )}
                                {material.truncated && <p className="mt-4 text-sm opacity-60">（教材很長，這裡先顯示前 {material.text.length} 字）</p>}
                            </div>
                        </div>
                        {/* 筆跡畫布蓋在看得到的範圍上；拿著筆時滾輪照樣可以捲教材 */}
                        <canvas ref={pageInkRef} className="absolute inset-0 w-full h-full"
                                style={{ pointerEvents: pen ? 'auto' : 'none', cursor: pen ? 'crosshair' : 'default', touchAction: 'none' }}
                                onWheel={e => pageWrapRef.current?.scrollBy(e.deltaX, e.deltaY)}
                                onPointerDown={onPenDown} onPointerMove={onPenMove} onPointerUp={onPenUp} onPointerCancel={onPenUp} />
                        </div>
                    ) : <MaterialPlaceholder state={matState} hasMaterials={!!mats.data?.materials?.length} loadingList={mats.loading}
                                             onLoad={() => loadMaterial(matId, true)} noMaterial={noMaterial && !matId}
                                             onPick={openMatPicker} onOpenFile={() => fileInput.current?.click()} />}
                    {/* 詳解版：只有老師看得到（不傳給學生） */}
                    {keyOpen && (
                        <div className="absolute z-20 top-2 right-2 bottom-2 w-[min(680px,85%)] rounded-xl overflow-hidden shadow-2xl ring-2 ring-[#E0B85C]/70 flex flex-col bg-[#45424A]">
                            <div className="flex items-center gap-2 px-3 py-1.5 bg-[#E0B85C] text-[#2F2D33] text-xs font-sans font-medium">
                                <KeyRound className="w-3.5 h-3.5" /><span className="flex-1 truncate">詳解（只有你看得到）{keyDoc ? `・${keyDoc.title}` : ''}</span>
                                <button onClick={() => setKeyOpen(false)} aria-label="關掉詳解" className="p-0.5 rounded hover:bg-black/10"><X className="w-4 h-4" /></button>
                            </div>
                            <div className="flex-1 min-h-0">
                                {keyDoc ? <PageStage doc={keyDoc.doc} title={keyDoc.title} page={keyPage} keys={false} apiRef={keyApi}
                                                     onPage={p => setKeyPage(Math.max(0, Math.min(keyDoc.doc.pages - 1, p)))} pen={false}
                                                     marks={marksOnKey ? quizMarks : null} />
                                    : <div className="h-full flex items-center justify-center text-sm font-sans text-white/70 px-4 text-center">{keyErr ? `讀不到詳解版：${keyErr}` : <Loader2 className="w-6 h-6 animate-spin" />}</div>}
                            </div>
                        </div>
                    )}
                    {/* 視訊欄收起來時，學生的畫面縮成右上角的小窗 */}
                    {!sideOpen && (
                        <button onClick={() => setSideOpen(true)} title="打開視訊欄"
                                className={`hidden md:flex absolute top-3 right-3 w-40 aspect-video rounded-lg overflow-hidden bg-black/70 shadow-lg items-center justify-center ${hand ? 'ring-4 ring-[#E5D298]' : 'ring-1 ring-white/20'}`}>
                            {hand && <span className="absolute top-1 left-1 z-20 text-base">✋</span>}
                            {remoteStream ? <video ref={remoteVideoRef} autoPlay playsInline className="absolute inset-0 w-full h-full object-cover" />
                                          : <User className="w-5 h-5 text-white/40" />}
                            {remoteStream && !studentCam && <CamOff text="學生關了鏡頭" />}
                            {remoteStream && !studentMic && dcOpen && <span className="absolute top-0.5 right-0.5 z-10 rounded-full bg-black/60 p-0.5"><MicOff className="w-3 h-3 text-white/90" /></span>}
                            <span className="absolute bottom-0.5 left-1.5 text-[12px] font-sans text-white/80">{studentName}</span>
                        </button>
                    )}
                </div>

                {/* 隨堂練習 */}
                <div className={`${practiceOpen ? 'flex' : 'hidden'} flex-col h-80 md:h-auto md:w-72 flex-shrink-0`}>
                    <PracticePanel classId={classId} prep={prep} linkOpen={dcOpen} studentName={studentName} send={boardSend} apiRef={practiceApi}
                                   onJump={jumpKey} onShowStudent={showStudent} canShowStudent={canShowStudent}
                                   quizDoc={quizDoc ? { pages: quizDoc.pages, pos: quizPosOk } : null} onMarks={setQuizMarks} onFollow={followStudent}
                                   hasKey={!!keyId} keyOpen={keyOpen} onToggleKey={() => setKeyOpen(v => !v)} onOpenPrep={() => setPrepDialog(true)} />
                </div>

                {/* 右側：鏡頭 */}
                <div className={`${sideOpen ? 'md:flex' : 'md:hidden'} md:w-56 flex md:flex-col gap-3 flex-shrink-0`}>
                    <div className="flex-1 md:flex-none aspect-video rounded-xl bg-black/40 overflow-hidden relative flex items-center justify-center">
                        {camStream ? <video ref={camRef} autoPlay playsInline muted className="w-full h-full object-cover" /> : <CameraOff className="w-6 h-6 text-white/40" />}
                        <span className="absolute bottom-1 left-2 text-[12.5px] font-sans text-white/80">老師（你）</span>
                    </div>
                    <div className={`flex-1 md:flex-none aspect-video rounded-xl bg-black/40 overflow-hidden relative flex flex-col items-center justify-center text-center p-2 ${hand ? 'ring-4 ring-[#E5D298]' : ''}`}>
                        {hand && <span className="absolute top-1.5 left-1.5 z-20 flex items-center justify-center w-8 h-8 rounded-full bg-[#E5D298] text-lg shadow" title={`${studentName} 舉手了`}>✋</span>}
                        {remoteStream ? (<>
                            <video ref={remoteVideoRef} autoPlay playsInline className="absolute inset-0 w-full h-full object-cover" />
                            {!studentCam && <CamOff text={studentMic ? `${studentName} 關了鏡頭（聲音還聽得到）` : `${studentName} 關了鏡頭`} />}
                            {!studentMic && dcOpen && <span className="absolute top-1 right-1 z-10 flex items-center gap-1 rounded-full bg-black/60 px-1.5 py-0.5 text-[12px] font-sans text-white/90"><MicOff className="w-3 h-3" />麥克風關著</span>}
                        </>) : (
                            <>
                                <User className="w-6 h-6 text-white/40" />
                                <span className="text-[12.5px] font-sans text-white/50 mt-1">
                                    {peerState === 'left' ? `${studentName} 離開了`
                                        : peerState === 'connected' ? '已連線（學生沒有開鏡頭）'
                                        : peerState === 'connecting' ? '連線中…' : `等待 ${studentName} 從星星助教 APP 加入`}
                                </span>
                            </>
                        )}
                        <span className="absolute bottom-1 left-2 text-[12.5px] font-sans text-white/80">{studentName}{peerState === 'connected' && '・已連線'}</span>
                    </div>
                    <div className="hidden md:flex flex-col flex-1 min-h-0 gap-1.5 rounded-lg bg-white/10 p-2">
                        <div className="flex items-center gap-1 text-xs font-sans text-white/80"><ListChecks className="w-3.5 h-3.5" />教學重點<span className="text-white/40">（講了就打勾）</span></div>
                        <div className="flex-1 min-h-0 overflow-y-auto space-y-1">
                            {(points || []).map((p, i) => (
                                <button key={i} type="button" onClick={() => togglePoint(i)} title={p.done ? '按一下取消打勾' : '講完了就打勾'}
                                        className={`w-full flex items-start gap-1.5 rounded-md px-1.5 py-1 text-left text-xs font-sans ${p.done ? 'bg-[#9CB39E]/30 text-white' : 'hover:bg-white/10 text-white/85'}`}>
                                    <span className={`mt-px w-3.5 h-3.5 flex-shrink-0 rounded border flex items-center justify-center ${p.done ? 'bg-[#9CB39E] border-[#9CB39E]' : 'border-white/50'}`}>
                                        {p.done && <Check className="w-3 h-3" />}
                                    </span>
                                    <span className={p.done ? 'line-through decoration-white/40' : ''}>{p.text}</span>
                                </button>
                            ))}
                            {points && !points.length && <div className="text-[12.5px] font-sans text-white/40 px-1">備課時沒有寫重點：可以在下面加，或上完課再補</div>}
                        </div>
                        <div className="flex gap-1">
                            <input value={pointDraft} onChange={e => setPointDraft(e.target.value)} placeholder="加一個重點（Enter）"
                                   onKeyDown={e => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) { e.preventDefault(); addPoint(); } }}
                                   className="flex-1 min-w-0 bg-white/10 rounded px-1.5 py-1 text-xs font-sans text-white placeholder-white/40 focus:outline-none" />
                            <button type="button" onClick={addPoint} disabled={!pointDraft.trim()} aria-label="加入重點" className="rounded px-1.5 hover:bg-white/20 disabled:opacity-30"><Plus className="w-3.5 h-3.5" /></button>
                        </div>
                        <textarea value={note} onChange={e => setNote(e.target.value)} placeholder="其他補充（可不填）" rows={2}
                                  className="w-full bg-white/10 rounded p-1.5 text-xs font-sans text-white placeholder-white/40 focus:outline-none resize-none" />
                        {pointErr && <div className="text-[12px] font-sans text-[#F0B8B2]">{pointErr}</div>}
                    </div>
                </div>
            </div>

            {/* 平板直放、視窗窄時按鈕排不下：可以左右滑（置中用 mx-auto，排不下時才不會被切掉） */}
            <div className="h-16 flex items-center border-t border-white/10 flex-shrink-0 overflow-x-auto">
              <div className="flex items-center gap-3 px-3 mx-auto flex-shrink-0">
                <CtrlBtn active={stage === 'material'} onClick={() => setStage('material')} icon={BookOpen} label="教材" />
                <CtrlBtn active={stage === 'screen'} onClick={shareScreen} icon={MonitorUp} busy={busy === 'screen'}
                         label={stage === 'screen' && screenStream ? '停止分享' : '分享畫面'} />
                <CtrlBtn active={practiceOpen} onClick={() => setPracticeOpen(v => !v)} icon={ClipboardCheck} label="隨堂練習" />
                <CtrlBtn active={pen} onClick={() => setPen(v => !v)} icon={Pencil} label="畫筆" />
                {pen && (
                    <div className="flex items-center gap-1.5 bg-white/10 rounded-full px-2 py-1">
                        {PEN_COLORS.map(c => (
                            <button key={c} onClick={() => { setPenColor(c); setPenMode('draw'); }} aria-label="筆的顏色"
                                    className={`w-6 h-6 rounded-full border-2 ${penMode === 'draw' && penColor === c ? 'border-white' : 'border-transparent'}`} style={{ backgroundColor: c }} />
                        ))}
                        <span className="w-px h-5 bg-white/20 mx-0.5" />
                        <button onClick={undoInk} disabled={!canUndo} title="上一步（Ctrl+Z）" aria-label="上一步"
                                className="w-7 h-7 rounded-full flex items-center justify-center hover:bg-white/20 disabled:opacity-30 disabled:hover:bg-transparent"><Undo2 className="w-4 h-4" /></button>
                        <button onClick={redoInk} disabled={!canRedo} title="下一步（Ctrl+Y）" aria-label="下一步"
                                className="w-7 h-7 rounded-full flex items-center justify-center hover:bg-white/20 disabled:opacity-30 disabled:hover:bg-transparent"><Redo2 className="w-4 h-4" /></button>
                        <span className="w-px h-5 bg-white/20 mx-0.5" />
                        <button onClick={() => setPenMode('lasso')} title="圈起來刪掉" aria-label="圈起來刪掉"
                                className={`h-7 px-2 rounded-full flex items-center gap-1 text-xs ${penMode === 'lasso' ? 'bg-white text-gray-900' : 'hover:bg-white/20'}`}><Lasso className="w-4 h-4" />圈選刪除</button>
                        <button onClick={clearInk} title="全部刪除" aria-label="全部刪除"
                                className="h-7 px-2 rounded-full flex items-center gap-1 text-xs hover:bg-white/20"><Trash2 className="w-4 h-4" />全部刪除</button>
                    </div>
                )}
                <CtrlBtn active={!!camStream} onClick={toggleCam} icon={camStream ? Camera : CameraOff} label="鏡頭" busy={busy === 'cam'} />
                <CtrlBtn active={!!micStream} onClick={toggleMic} icon={micStream ? Mic : MicOff} label="麥克風" busy={busy === 'mic'} />
                {ending ? (
                    <div className="flex gap-2">
                        <Btn variant="pink" onClick={endClass} disabled={!session || busy === 'end'}>
                            {busy === 'end' ? <><Loader2 className="w-4 h-4 animate-spin" />下課中…</> : '確定下課'}
                        </Btn>
                        <Btn variant="ghost" onClick={() => setEnding(false)}>繼續上課</Btn>
                    </div>
                ) : (
                    <button onClick={() => setEnding(true)} className="flex flex-col items-center text-[12.5px] font-sans">
                        <span className="w-10 h-10 rounded-full bg-[#BA8781] flex items-center justify-center"><PhoneOff className="w-4 h-4" /></span>下課
                    </button>
                )}
              </div>
            </div>
            {prepDialog && (
                <ClassPrepDialog cls={{ id: classId, studentName, subject: subject || profile.data?.student?.subjects?.[0] || '', title: '', materialId: matId || null }}
                                 onClose={() => setPrepDialog(false)} onSaved={(p) => { prepTool.reload(); if (p?.points) setPoints(p.points); }} />
            )}
        </div>
    );
}

// 學生關鏡頭時蓋在影片上（不然只看到黑畫面，會以為壞掉）
function CamOff({ text }) {
    return <div className="absolute inset-0 flex flex-col items-center justify-center gap-1 bg-[#2b2a30] text-[12.5px] font-sans text-white/70 text-center px-2">
        <CameraOff className="w-5 h-5 text-white/40" />{text}</div>;
}

// 教材還沒顯示時，主畫面說明現在的狀況
function MaterialPlaceholder({ state, hasMaterials, loadingList, onLoad, noMaterial, onPick, onOpenFile }) {
    const box = 'max-w-sm text-center font-sans space-y-3 px-4';
    if (state.status === 'loading') return (
        <div className={`${box} text-white/70 text-sm`}>
            <Loader2 className="w-6 h-6 animate-spin mx-auto" />
            <p>正在{state.isDrive ? '從 Google 雲端' : ''}讀取「{state.title}」…</p>
            {state.isDrive && <p className="text-xs text-white/40">檔案比較大的 PDF 要等一下</p>}
        </div>
    );
    if (state.status === 'needDrive') return (
        <div className={`${box} text-white/80 text-sm`}>
            <Cloud className="w-7 h-7 mx-auto text-white/60" />
            <p>「{state.title}」放在你的 Google 雲端，要先授權 TeaTime 讀取這個檔案。</p>
            <Btn onClick={onLoad} className="mx-auto"><Cloud className="w-4 h-4" />從 Google 雲端載入教材</Btn>
        </div>
    );
    if (state.status === 'error') return (
        <div className={`${box} text-white/80 text-sm`}>
            <p className="text-[#F0B8B2]">讀不到「{state.title}」：{state.message}</p>
            <div className="flex flex-wrap justify-center gap-2">
                <Btn variant="ghost" onClick={onLoad}>再試一次</Btn>
                {hasMaterials && <Btn onClick={onPick}><BookOpen className="w-4 h-4" />換一份教材</Btn>}
                <Btn variant="ghost" onClick={onOpenFile}><FolderOpen className="w-4 h-4" />開啟電腦裡的檔案</Btn>
            </div>
        </div>
    );
    if (noMaterial) return <span className="text-white/60 text-sm font-sans text-center px-4">這堂課設定不用教材：按下面的「分享畫面」開始上課，需要的話也可以在右上角選一份教材</span>;
    if (loadingList) return <Loader2 className="w-6 h-6 animate-spin text-white/50" />;
    return (
        <div className={`${box} text-white/60 text-sm`}>
            <p>{hasMaterials ? '還沒有選教材' : '教材庫還沒有教材，可以先打開電腦裡的檔案，或到「教材庫」從 Google 雲端匯入'}</p>
            <div className="flex flex-wrap justify-center gap-2">
                {hasMaterials && <Btn onClick={onPick}><BookOpen className="w-4 h-4" />選一份教材</Btn>}
                <Btn variant="ghost" onClick={onOpenFile}><FolderOpen className="w-4 h-4" />開啟電腦裡的檔案</Btn>
            </div>
        </div>
    );
}

function CtrlBtn({ active, onClick, icon: Icon, label, busy = false }) {
    return (
        <button onClick={onClick} disabled={busy} className="flex flex-col items-center text-[12.5px] font-sans disabled:opacity-60">
            <span className={`w-10 h-10 rounded-full flex items-center justify-center transition-colors ${active ? 'bg-[#8299A8]' : 'bg-white/10 hover:bg-white/20'}`}>
                {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <Icon className="w-4 h-4" />}</span>
            {label}
        </button>
    );
}

// 學生舉手的提示音（兩聲「叮咚」，用瀏覽器內建的聲音合成，不用另外放音檔）
function playHandChime() {
    try {
        const Ctx = window.AudioContext || window.webkitAudioContext;
        if (!Ctx) return;
        const ctx = new Ctx();
        [[880, 0], [1320, 0.16]].forEach(([freq, at]) => {
            const o = ctx.createOscillator(), g = ctx.createGain();
            o.type = 'sine'; o.frequency.value = freq;
            g.gain.setValueAtTime(0.0001, ctx.currentTime + at);
            g.gain.exponentialRampToValueAtTime(0.25, ctx.currentTime + at + 0.02);
            g.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + at + 0.35);
            o.connect(g).connect(ctx.destination);
            o.start(ctx.currentTime + at); o.stop(ctx.currentTime + at + 0.4);
        });
        setTimeout(() => ctx.close().catch(() => {}), 1000);
    } catch { /* 沒有聲音也沒關係，畫面上還有提示 */ }
}
