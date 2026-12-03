"""AI 助理後端：MCP Host（連 5 個 server）＋ LLM ＋ 攔截檢查 ＋ System 2 驗證。"""
from .mcp_host import McpHost
from .orchestrator import Orchestrator

host = McpHost()
assistant = Orchestrator(host)
