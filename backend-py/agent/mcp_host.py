# ======================================================================
# 檔案：backend-py/agent/mcp_host.py
# 這是什麼：MCP Host ＋ MCP Client 層。一個 Host 同時連 5 個 MCP server，幫 AI 助理找工具、呼叫工具。
# 對應課程（PPT）：
#   【第 5 週 P3–P4】Host 負責管理多個 Client，每個 Client 連一個 Server
#   【第 7 週 P5–P7】Client 的工作：能力探索（tools/list）、呼叫工具（tools/call）
#   【第 11 週 P46】共享的 MCP Client 層：多個 Agent 共用同一層連線
#   【第 10 週 P41】STDIO：把每個 server 開成子程序，用標準輸入輸出傳 JSON-RPC
#   【第 10 週 P63】連線重複使用：啟動時連一次，之後每次呼叫都用同一條連線
#   【第 10 週 P31、P39】智慧快取：唯讀工具 30 秒內同樣的問題直接用快取（cache hit）
#   【第 12 週 P32】優雅降級：stdio 開不起來就改用 in-process，不讓整個 AI 助理掛掉
#   【第 9 週 P52】工具範圍：只把這個角色能用的工具給 LLM 看
# ======================================================================
"""MCP Host：AI 助理用的 MCP client 層（第 11 週：共享的 client 層，一個 host 連多個 server）。

連線方式和上課教的一樣：用 stdio 啟動每個 server 當子程序（python -m mcp_servers.xxx），
再用 Client 呼叫 tools/list、tools/call。
如果這台電腦不能開子程序（例如 Windows 某些 event loop），會改成在同一個程式裡直接連 server（in-process），
工具和結果都一樣，/api/agent/status 看得到現在用哪一種。

另外做了兩件第 10 週講的事：
  - 唯讀工具快取 30 秒（同一個身分、同樣參數），寫入後清掉那個 server 的快取
  - 回報每次呼叫花多少時間、有沒有用到快取
"""
import json
import logging
import os
import sys
import time
from contextlib import AsyncExitStack
from dataclasses import dataclass

from mcp import StdioServerParameters
from mcp.client import Client

from mcp_servers import MCP_SERVERS, SERVER_MODULES
from mcp_servers.security import ACTOR_KEY, APPROVED_KEY, INTENT_KEY

log = logging.getLogger(__name__)
BACKEND_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CACHE_TTL = 30


# 從 tools/list 拿到的一個工具（名稱、說明、參數 schema、誰能用、要不要核准）
@dataclass
class ToolInfo:
    server: str
    name: str
    description: str
    input_schema: dict
    read_only: bool
    roles: list
    requires_approval: bool

    @property
    def key(self) -> str:  # 給 LLM 看的名稱：server__tool
        return f"{self.server}__{self.name}"


@dataclass
class CallResult:
    ok: bool
    data: dict | None
    error: dict | None
    cache_hit: bool
    ms: int


class McpHost:
    def __init__(self):
        self.clients: dict[str, Client] = {}
        self.transport: dict[str, str] = {}
        self.tools: dict[str, ToolInfo] = {}
        self._stack: AsyncExitStack | None = None
        self._cache: dict[str, tuple[float, dict]] = {}

    # 啟動時連上所有 server，並做能力探索
    async def start(self) -> None:
        mode = os.getenv("AGENT_MCP_TRANSPORT", "stdio")
        self._stack = AsyncExitStack()
        for sid, module in SERVER_MODULES.items():
            client = None
            if mode == "stdio":
                # 【第 10 週 P41】用 stdio 把 server 開成子程序（和老師範例 code 一樣）
                params = StdioServerParameters(command=sys.executable, args=["-m", module.__name__], cwd=BACKEND_DIR,
                                               env={**os.environ, "PYTHONIOENCODING": "utf-8"})
                try:
                    client = await self._stack.enter_async_context(Client(params))
                    self.transport[sid] = "stdio"
                # 【第 12 週 P32 優雅降級】連不上就換一種方式，記下警告，繼續服務
                except Exception as e:  # 開不了子程序：改用 in-process
                    log.warning("MCP server %s 用 stdio 啟動失敗（%s），改用 in-process", sid, e)
            if client is None:
                client = await self._stack.enter_async_context(Client(MCP_SERVERS[sid]))
                self.transport[sid] = "in-process"
            self.clients[sid] = client
            await self._discover(sid, client)
        log.info("MCP host 已連線：%s", self.transport)

    async def stop(self) -> None:
        if self._stack:
            await self._stack.aclose()

    # 【第 7 週 P7、第 12 週 P14 Pillar 1】動態探索：工具清單不寫死在 client，全部從 server 問來
    async def _discover(self, sid: str, client: Client) -> None:
        """第 6 週 P4 可發現性：工具清單、schema、誰能用，都從 server 的 tools/list 拿，不在這裡寫死。"""
        for t in (await client.list_tools()).tools:
            meta = t.meta or {}
            info = ToolInfo(server=sid, name=t.name, description=t.description or "", input_schema=t.input_schema,
                            read_only=bool(t.annotations and t.annotations.read_only_hint),
                            roles=meta.get("teatime/roles", []), requires_approval=meta.get("teatime/requiresApproval", False))
            self.tools[info.key] = info

    # 【第 9 週 P52、第 11 週 P52 工具範圍限定】LLM 只看得到這個角色能用的工具
    def tools_for(self, role: str) -> list[ToolInfo]:
        """第 9 週 P21 工具範圍：只把這個角色能用的工具給 LLM 看。"""
        return [t for t in self.tools.values() if role in t.roles]

    # 【第 7 週 P20】執行工具：帶上 _meta（身分／核准／意圖）呼叫 tools/call
    async def call(self, tool: ToolInfo, args: dict, actor: dict, *, approved: bool = False, intent: str = "") -> CallResult:
        started = time.perf_counter()
        key = json.dumps([tool.key, args, actor], sort_keys=True, ensure_ascii=False)
        # 【第 10 週 P39 Cache Hit】同一個人、同樣參數、30 秒內：直接回快取，不再打 server
        if tool.read_only and key in self._cache and time.time() - self._cache[key][0] < CACHE_TTL:
            return CallResult(True, self._cache[key][1], None, True, 0)
        meta = {ACTOR_KEY: actor, APPROVED_KEY: approved, INTENT_KEY: intent}
        result = await self.clients[tool.server].call_tool(tool.name, args, meta=meta)
        ms = round((time.perf_counter() - started) * 1000)
        text = next((c.text for c in result.content if getattr(c, "type", "") == "text"), "")
        if result.is_error:
            return CallResult(False, None, parse_error(text), False, ms)
        data = result.structured_content or json.loads(text)
        if tool.read_only:
            self._cache[key] = (time.time(), data)
        # 【第 10 週 P31】寫入後清掉同一個 server 的快取，避免讀到舊資料（資料新鮮度）
        else:  # 寫入後，同一個 server 的快取都不能再用
            self._cache = {k: v for k, v in self._cache.items() if not k.startswith(f'["{tool.server}__')}
        return CallResult(True, data, None, False, ms)


# 【第 6 週 P7】把 server 回的錯誤 {code, message, hint} 解析出來，交給 LLM 看 hint 自己修正
def parse_error(text: str) -> dict:
    """server 的錯誤內容是 {"code", "message", "hint"}（mcp_servers/common.py 的 fail()），前面可能多一段前綴。"""
    try:
        return json.loads(text[text.index("{"):])
    except ValueError:
        return {"code": -32603, "message": text}
