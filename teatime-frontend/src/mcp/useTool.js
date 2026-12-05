// ======================================================================
// 檔案：teatime-frontend/src/mcp/useTool.js
// 這是什麼：React 用的小工具。畫面一載入就自動呼叫某個 MCP 工具，回傳 { data, error, loading, reload }。
// 用法：const perf = useTool('records', 'get_student_performance', { student_id: 's01' });
//       args 傳 null 代表「先不要呼叫」（例如還沒選學生）。
// ======================================================================
import { useCallback, useEffect, useState } from 'react';
import { callTool, getAuditLog, subscribeAudit } from './client.js';

// 讀取型工具用：畫面載入時自動呼叫，回傳 { data, error, loading, reload }
export function useTool(serverId, toolName, args, deps = []) {
    const [state, setState] = useState({ data: null, error: null, loading: true });
    const key = JSON.stringify(args);

    const reload = useCallback(() => {
        if (args === null) { setState({ data: null, error: null, loading: false }); return; }
        setState(s => ({ ...s, loading: true }));
        callTool(serverId, toolName, args)
            .then(data => setState({ data, error: null, loading: false }))
            .catch(error => setState({ data: null, error, loading: false }));
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [serverId, toolName, key, ...deps]);

    useEffect(() => { reload(); }, [reload]);
    return { ...state, reload };
}

export function useAuditLog() {
    const [log, setLog] = useState(() => [...getAuditLog()]);
    useEffect(() => subscribeAudit(l => setLog([...l])), []);
    return log;
}
