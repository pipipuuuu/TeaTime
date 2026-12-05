# ======================================================================
# 檔案：backend-py/agent/__init__.py
# 這是什麼：AI 助理（Agent）的進入點。建立一個 MCP Host 和一個 Orchestrator，給 routers/agent.py 用。
# AI 助理的整個流程（照檔案讀）：
#   mcp_host.py     連上 5 個 MCP server（MCP Client 層）
#   llm.py          問語言模型：要呼叫哪些工具？還是可以回答了？
#   interceptor.py  AI 要呼叫工具前先檢查（擋提示注入、寫入要核准）
#   orchestrator.py 把上面串起來跑迴圈
#   verifier.py     AI 回答後，用程式檢查回答有沒有根據（System 2）
# 對應課程（PPT）：【第 5 週 P3】Host / Client / Server 三個角色；【第 11 週 P41】Orchestrator 模式
# ======================================================================
"""AI 助理後端：MCP Host（連 5 個 server）＋ LLM ＋ 攔截檢查 ＋ System 2 驗證。"""
from .mcp_host import McpHost
from .orchestrator import Orchestrator

host = McpHost()
assistant = Orchestrator(host)
