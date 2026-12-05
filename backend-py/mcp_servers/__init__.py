# ======================================================================
# 檔案：backend-py/mcp_servers/__init__.py
# 這是什麼：把 5 個 MCP Server 集合起來的「目錄」。main.py 和 AI 助理（agent/）都從這裡拿 server。
# 5 個 server：calendar 行事曆、records 學習紀錄、library 教材庫、questions 題庫、notify 家長通知
# 對應課程（PPT）：
#   【第 5 週 P3–P4】MCP 的元件：Host / Client / Server。這裡的每一個 module 就是一個 Server
#   【第 11 週 P33–P35】一組標準化的 server，讓很多 client（老師網頁、星星助教、家長頁、AI 助理）共用
#   【第 12 週 P14 Pillar 1】新增一個 server 只要加進 SERVER_MODULES，client 會自己用 tools/list 發現它
# ======================================================================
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
