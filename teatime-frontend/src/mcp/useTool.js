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
