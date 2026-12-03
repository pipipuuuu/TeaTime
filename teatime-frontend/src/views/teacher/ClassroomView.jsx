import React, { useCallback, useEffect, useRef, useState } from 'react';
import { MonitorUp, BookOpen, Camera, CameraOff, PhoneOff, User, ArrowLeft, Cloud, Mic, MicOff } from 'lucide-react';
import { callTool } from '../../mcp/client.js';
import { useTool } from '../../mcp/useTool.js';
import { ErrorBox, Btn, ToolBadge } from './ui.jsx';

// 上課視訊頁。
// 畫面主要顯示「教材」或「老師分享的畫面」。
// 和學生的視訊用 WebRTC：學生從星星助教 APP 按「加入視訊」，兩邊用同一堂課的 id 當教室。
// 連線訊號（offer／answer／ICE）目前用 BroadcastChannel 傳，所以要在同一台電腦、同一個瀏覽器開兩個視窗；
// 之後換成伺服器轉送（例如 Cloudflare Worker）就能跨裝置。視訊本身不需要是 MCP server；
// MCP 只負責記錄上課（records/start_class_session、end_class_session）。
export default function ClassroomView({ studentId, classId, materialId, onExit }) {
    const profile = useTool('records', 'get_student_profile', { student_id: studentId });
    const mats = useTool('library', 'search_materials', { query: '*' });

    const [session, setSession] = useState(null);
    const [error, setError] = useState(null);
    const [stage, setStage] = useState('material');
    const [matId, setMatId] = useState('');
    const [material, setMaterial] = useState(null);
    const [screenStream, setScreenStream] = useState(null);
    const [camStream, setCamStream] = useState(null);
    const [elapsed, setElapsed] = useState(0);
    const [ending, setEnding] = useState(false);
    const [note, setNote] = useState('');
    const [summary, setSummary] = useState(null);

    const [micStream, setMicStream] = useState(null);
    const [remoteStream, setRemoteStream] = useState(null);
    const [peerState, setPeerState] = useState('waiting');

    const screenRef = useRef(null);
    const camRef = useRef(null);
    const remoteRef = useRef(null);
    const pcRef = useRef(null);
    const hangUpRef = useRef(() => {});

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
    useEffect(() => { syncTracks(); }, [camStream, screenStream, stage, micStream, syncTracks]);

    // 等學生從星星助教 APP 加入；學生一加入就由老師這邊發起連線
    const room = classId || studentId;
    useEffect(() => {
        const ch = new BroadcastChannel(`teatime-class-${room}`);
        const send = (m) => ch.postMessage({ ...m, role: 'teacher' });
        let pending = [];
        const closePeer = () => { pcRef.current?.close(); pcRef.current = null; pending = []; setRemoteStream(null); };
        const call = async () => {
            closePeer();
            const pc = new RTCPeerConnection();
            pcRef.current = pc;
            pc.addTransceiver('video', { direction: 'sendrecv' });
            pc.addTransceiver('audio', { direction: 'sendrecv' });
            syncTracks();
            pc.onicecandidate = (e) => { if (e.candidate) send({ type: 'ice', candidate: e.candidate.toJSON() }); };
            pc.ontrack = (e) => setRemoteStream(e.streams[0] || new MediaStream([e.track]));
            pc.onconnectionstatechange = () => setPeerState(pc.connectionState);
            setPeerState('connecting');
            const offer = await pc.createOffer();
            await pc.setLocalDescription(offer);
            send({ type: 'offer', sdp: { type: offer.type, sdp: offer.sdp } });
        };
        ch.onmessage = async ({ data }) => {
            if (data.role !== 'student') return;
            const pc = pcRef.current;
            if (data.type === 'join') call();
            else if (data.type === 'answer' && pc) {
                await pc.setRemoteDescription(data.sdp);
                for (const c of pending.splice(0)) await pc.addIceCandidate(c).catch(() => {});
            } else if (data.type === 'ice' && pc) {
                if (pc.remoteDescription) await pc.addIceCandidate(data.candidate).catch(() => {});
                else pending.push(data.candidate);
            } else if (data.type === 'leave') { closePeer(); setPeerState('left'); }
        };
        send({ type: 'join' });
        hangUpRef.current = () => { send({ type: 'leave' }); closePeer(); };
        return () => { send({ type: 'leave' }); ch.close(); closePeer(); };
    }, [room, syncTracks]);
    useEffect(() => { if (remoteRef.current) remoteRef.current.srcObject = remoteStream; }, [remoteStream]);

    // 開始上課：寫一筆上課紀錄（冪等：同一堂課重複按不會多一筆）
    useEffect(() => {
        callTool('records', 'start_class_session', { class_id: classId, student_id: studentId })
            .then(r => setSession(r.session))
            .catch(setError);
    }, [classId, studentId]);

    useEffect(() => {
        if (!session) return;
        const t = setInterval(() => setElapsed(Math.floor((Date.now() - new Date(session.startedAt)) / 1000)), 1000);
        return () => clearInterval(t);
    }, [session]);

    useEffect(() => {
        // 課表指定的教材還在教材庫裡就用它，不然用第一份（課程還沒指定教材時 materialId 是空的）
        const list = mats.data?.materials;
        if (!matId && list?.length) setMatId((list.find(m => m.id === materialId) || list[0]).id);
    }, [mats.data, matId, materialId]);

    useEffect(() => {
        if (!matId) return;
        callTool('library', 'get_material', { material_id: matId }).then(r => setMaterial(r)).catch(setError);
    }, [matId]);

    useEffect(() => { if (screenRef.current) screenRef.current.srcObject = screenStream; }, [screenStream, stage]);
    useEffect(() => { if (camRef.current) camRef.current.srcObject = camStream; }, [camStream]);

    // 離開頁面時關掉鏡頭和分享
    const streamsRef = useRef({});
    streamsRef.current = { screenStream, camStream, micStream };
    useEffect(() => () => {
        Object.values(streamsRef.current).forEach(s => s?.getTracks().forEach(t => t.stop()));
    }, []);

    const shareScreen = async () => {
        try {
            const s = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: false });
            s.getVideoTracks()[0].addEventListener('ended', () => { setScreenStream(null); setStage('material'); });
            setScreenStream(s);
            setStage('screen');
        } catch {
            setError({ message: '沒有開始分享畫面（被取消或瀏覽器不支援）' });
        }
    };

    const toggleCam = async () => {
        if (camStream) { camStream.getTracks().forEach(t => t.stop()); setCamStream(null); return; }
        try {
            setCamStream(await navigator.mediaDevices.getUserMedia({ video: true, audio: false }));
        } catch {
            setError({ message: '無法開啟鏡頭，請確認瀏覽器權限' });
        }
    };

    const toggleMic = async () => {
        if (micStream) { micStream.getTracks().forEach(t => t.stop()); setMicStream(null); return; }
        try {
            setMicStream(await navigator.mediaDevices.getUserMedia({ audio: true }));
        } catch {
            setError({ message: '無法開啟麥克風，請確認瀏覽器權限' });
        }
    };

    const endClass = async () => {
        try {
            const r = await callTool('records', 'end_class_session', { session_id: session.id, note });
            hangUpRef.current();
            screenStream?.getTracks().forEach(t => t.stop());
            camStream?.getTracks().forEach(t => t.stop());
            micStream?.getTracks().forEach(t => t.stop());
            setSummary(r);
        } catch (e) { setError(e); }
    };

    const mm = String(Math.floor(elapsed / 60)).padStart(2, '0');
    const ss = String(elapsed % 60).padStart(2, '0');
    const studentName = profile.data?.student?.name || '學生';

    if (summary) {
        return (
            <div className="h-full flex items-center justify-center p-6">
                <div className="morandi-card p-6 max-w-sm w-full text-center">
                    <div className="text-xl font-bold text-[#5D5963] mb-2">下課了</div>
                    <p className="text-sm font-sans text-[#8299A8] mb-4">和 {studentName} 上了 {summary.minutes} 分鐘，已記錄到學習紀錄。</p>
                    <Btn onClick={onExit} className="w-full">回到管理學生</Btn>
                </div>
            </div>
        );
    }

    return (
        <div className="h-full flex flex-col bg-[#2F2D33] text-white">
            <div className="h-12 flex items-center justify-between px-4 border-b border-white/10 flex-shrink-0">
                <div className="flex items-center gap-3 min-w-0">
                    <button onClick={onExit} className="p-1 rounded hover:bg-white/10"><ArrowLeft className="w-4 h-4" /></button>
                    <span className="font-sans text-sm truncate">與 {studentName} 上課中</span>
                    <span className="font-mono text-xs bg-[#BA8781] rounded px-1.5 py-0.5">● {mm}:{ss}</span>
                </div>
                <select value={matId} onChange={e => { setMatId(e.target.value); setStage('material'); }}
                        className="bg-white/10 text-white text-xs font-sans rounded px-2 py-1 max-w-[50%]">
                    {(mats.data?.materials || []).map(m => <option key={m.id} value={m.id} className="text-black">{m.title}</option>)}
                </select>
            </div>

            {error && <div className="p-2"><ErrorBox error={error} /></div>}

            <div className="flex-1 min-h-0 flex flex-col md:flex-row gap-3 p-3">
                {/* 主畫面：教材 或 分享的畫面 */}
                <div className="flex-1 min-h-0 rounded-xl bg-black/30 overflow-hidden flex items-center justify-center">
                    {stage === 'screen' && screenStream ? (
                        <video ref={screenRef} autoPlay playsInline muted className="w-full h-full object-contain" />
                    ) : material ? (
                        <div className="w-full h-full overflow-auto bg-[#FDFCF8] text-[#5D5963] p-6 sm:p-10">
                            <div className="flex items-center gap-2 mb-4 text-xs font-sans text-[#8299A8]">
                                {material._meta?.source === 'google_drive' ? <Cloud className="w-3.5 h-3.5" /> : <BookOpen className="w-3.5 h-3.5" />}
                                {material._meta?.source === 'google_drive' ? '雲端教材' : '教材庫'}
                                <ToolBadge server="library" tool="get_material" />
                            </div>
                            <h3 className="text-2xl font-bold mb-4">{material.title}</h3>
                            <pre className="whitespace-pre-wrap font-serif text-lg leading-relaxed">{material.text}</pre>
                            {material.truncated && <p className="mt-4 text-sm opacity-60">（教材很長，這裡先顯示前 {material.text.length} 字）</p>}
                        </div>
                    ) : <span className="text-white/50 text-sm font-sans">請選擇教材</span>}
                </div>

                {/* 右側：鏡頭 */}
                <div className="md:w-56 flex md:flex-col gap-3 flex-shrink-0">
                    <div className="flex-1 md:flex-none aspect-video rounded-xl bg-black/40 overflow-hidden relative flex items-center justify-center">
                        {camStream ? <video ref={camRef} autoPlay playsInline muted className="w-full h-full object-cover" /> : <CameraOff className="w-6 h-6 text-white/40" />}
                        <span className="absolute bottom-1 left-2 text-[11px] font-sans text-white/80">老師（你）</span>
                    </div>
                    <div className="flex-1 md:flex-none aspect-video rounded-xl bg-black/40 overflow-hidden relative flex flex-col items-center justify-center text-center p-2">
                        {remoteStream ? (
                            <video ref={remoteRef} autoPlay playsInline className="absolute inset-0 w-full h-full object-cover" />
                        ) : (
                            <>
                                <User className="w-6 h-6 text-white/40" />
                                <span className="text-[11px] font-sans text-white/50 mt-1">
                                    {peerState === 'left' ? `${studentName} 離開了`
                                        : peerState === 'connected' ? '已連線（學生沒有開鏡頭）'
                                        : peerState === 'connecting' ? '連線中…' : `等待 ${studentName} 從星星助教 APP 加入`}
                                </span>
                            </>
                        )}
                        <span className="absolute bottom-1 left-2 text-[11px] font-sans text-white/80">{studentName}{peerState === 'connected' && '・已連線'}</span>
                    </div>
                    <textarea value={note} onChange={e => setNote(e.target.value)} placeholder="上課備註（下課時一起存）"
                              className="hidden md:block w-full flex-1 min-h-20 bg-white/10 rounded-lg p-2 text-xs font-sans text-white placeholder-white/40 focus:outline-none" />
                </div>
            </div>

            <div className="h-16 flex items-center justify-center gap-3 border-t border-white/10 flex-shrink-0">
                <CtrlBtn active={stage === 'material'} onClick={() => setStage('material')} icon={BookOpen} label="教材" />
                <CtrlBtn active={stage === 'screen'} onClick={shareScreen} icon={MonitorUp} label="分享畫面" />
                <CtrlBtn active={!!camStream} onClick={toggleCam} icon={camStream ? Camera : CameraOff} label="鏡頭" />
                <CtrlBtn active={!!micStream} onClick={toggleMic} icon={micStream ? Mic : MicOff} label="麥克風" />
                {ending ? (
                    <div className="flex gap-2">
                        <Btn variant="pink" onClick={endClass} disabled={!session}>確定下課</Btn>
                        <Btn variant="ghost" onClick={() => setEnding(false)}>繼續上課</Btn>
                    </div>
                ) : (
                    <button onClick={() => setEnding(true)} className="flex flex-col items-center text-[11px] font-sans">
                        <span className="w-10 h-10 rounded-full bg-[#BA8781] flex items-center justify-center"><PhoneOff className="w-4 h-4" /></span>下課
                    </button>
                )}
            </div>
        </div>
    );
}

function CtrlBtn({ active, onClick, icon: Icon, label }) {
    return (
        <button onClick={onClick} className="flex flex-col items-center text-[11px] font-sans">
            <span className={`w-10 h-10 rounded-full flex items-center justify-center transition-colors ${active ? 'bg-[#8299A8]' : 'bg-white/10 hover:bg-white/20'}`}><Icon className="w-4 h-4" /></span>
            {label}
        </button>
    );
}
