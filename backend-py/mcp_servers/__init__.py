"""TeaTime 的 MCP Server（System 2）。

每個 server 都可以用兩種方式連：
  1. 掛在 FastAPI 底下，走 Streamable HTTP：/api/mcp/<server>/mcp（前端的 MCP client 用這個）
  2. 單獨用 stdio 跑：python -m mcp_servers.library（Claude Desktop、MCP Inspector 用這個）
同一份工具，兩種 client 都能用，就是第 11 週講的「一組 server，多個 client」。
"""
