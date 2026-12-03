"""TeaTime 的 MCP Server（System 2）。三端（老師端、星星助教、家長）共用同一組 server。

每個 server 都可以用兩種方式連：
  1. 掛在 FastAPI 底下，走 Streamable HTTP：/api/mcp/<id>/mcp（瀏覽器用這個）
  2. 單獨用 stdio 跑：python -m mcp_servers.records_server（AI 助理後端、Claude Desktop、MCP Inspector 用這個）
同一份工具，兩種 client 都能用，就是第 11 週講的「一組 server，多個 client」。
"""
from . import calendar_server, library, notify_server, questions, records_server

# id 和前端用的 server id 一樣；module 是用 stdio 啟動時的模組名稱
SERVER_MODULES = {
    "calendar": calendar_server,
    "records": records_server,
    "library": library,
    "questions": questions,
    "notify": notify_server,
}
MCP_SERVERS = {sid: module.mcp for sid, module in SERVER_MODULES.items()}
