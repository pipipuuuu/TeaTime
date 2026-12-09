# ======================================================================
# 檔案：deploy/check_online.py
# 這是什麼：從自己的電腦測「線上」的 TeaTime 是不是真的能用，特別是 MCP（瀏覽器怎麼連，這裡就怎麼連）：
#   1. /api/health 健康檢查（資料庫、Gemini、Cloudflare AI、LINE…）
#   2. 5 個 MCP server 各做一次 tools/list（JSON-RPC over Streamable HTTP，和前端 src/mcp/client.js 一樣）
#   3. 用訪客示範老師（t01）實際呼叫一個工具 calendar.list_classes：會經過權限檢查和資料庫
#   給前端網址（Cloudflare Worker）就連 Worker 轉送那一段一起測；給後端網址就只測後端。
#
# 用法（只用標準函式庫，任何 Python 3.10+ 都可以）：
#   python deploy/check_online.py https://teatime.xxx.workers.dev
#   python deploy/check_online.py https://teatime-api-xxxx.asia-east1.run.app
#   python deploy/check_online.py http://127.0.0.1:8000            （本機也可以測）
# ======================================================================
import json
import sys
import time
import urllib.error
import urllib.request
from datetime import date, timedelta

SERVERS = ["calendar", "records", "library", "questions", "notify"]
# Cloudflare 會擋 Python 預設的 User-Agent（Python-urllib，回 403 error code 1010），自己報一個名字
UA = {"User-Agent": "TeaTime-check/1.0"}
DEMO = {"teatime/actor": {"role": "teacher", "id": "t01"}}


def rpc(base: str, server: str, method: str, params: dict, timeout: int = 60):
    """送一個 JSON-RPC 請求；回 (結果 dict 或 None, 錯誤文字, 毫秒)"""
    body = json.dumps({"jsonrpc": "2.0", "id": 1, "method": method, "params": params}).encode()
    req = urllib.request.Request(f"{base}/api/mcp/{server}/mcp", data=body, method="POST", headers={
        "Content-Type": "application/json", "Accept": "application/json, text/event-stream", **UA})
    t = time.time()
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            raw = r.read().decode("utf-8")
            ctype = r.headers.get("content-type", "")
    except urllib.error.HTTPError as e:
        hint = {421: "（Host 被擋：MCP 的 DNS rebinding 檢查，看 main.py 的 _mcp_transport_security）",
                404: "（路徑不對，或後端是舊版本）", 502: "（Worker 連不到後端：BACKEND_URL 對嗎？）",
                503: "（Worker 沒設定 BACKEND_URL，或後端正在啟動）",
                403: "（被 Cloudflare 擋下來：看回應內容是不是 error code 1010）"}.get(e.code, "")
        return None, f"HTTP {e.code}{hint}", int((time.time() - t) * 1000)
    except Exception as e:
        return None, f"連不上：{type(e).__name__} {e}", int((time.time() - t) * 1000)
    ms = int((time.time() - t) * 1000)
    if "text/event-stream" in ctype:   # questions server 回 SSE：找有 result／error 的那則
        msgs = [json.loads(l[5:].strip()) for l in raw.splitlines() if l.startswith("data:") and l[5:].strip()]
        msg = next((m for m in msgs if "result" in m or "error" in m), None)
    else:
        msg = json.loads(raw) if raw.strip() else None
    if not msg:
        return None, "回應是空的", ms
    if "error" in msg:
        return None, f"JSON-RPC 錯誤 {msg['error'].get('code')}：{msg['error'].get('message')}", ms
    return msg["result"], "", ms


def main() -> None:
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    if len(sys.argv) < 2:
        print("用法：python deploy/check_online.py <前端或後端網址>")
        sys.exit(2)
    base = sys.argv[1].rstrip("/")
    bad = 0

    print(f"🔎 {base}\n\n[1] 健康檢查 /api/health")
    try:
        with urllib.request.urlopen(urllib.request.Request(f"{base}/api/health?json=1", headers=UA), timeout=90) as r:
            health = json.loads(r.read().decode("utf-8"))
        icon = {"ok": "✅", "warn": "⚠️ ", "fail": "❌"}
        for i in health["items"]:
            print(f"   {icon[i['status']]} {i['name']}：{i['detail']}")
            if i.get("fix"):
                print(f"        怎麼修：{i['fix']}")
        bad += health["status"] == "fail"
    except Exception as e:
        print(f"   ❌ 打不開（{type(e).__name__} {e}）：後端可能是舊版本（還沒有 /api/health），或根本沒在跑")
        bad += 1

    print("\n[2] 5 個 MCP server 的工具清單（tools/list）")
    for sid in SERVERS:
        result, err, ms = rpc(base, sid, "tools/list", {})
        if result is not None:
            names = [t["name"] for t in result.get("tools", [])]
            print(f"   ✅ {sid:<9} {len(names):>2} 個工具（{ms} ms）：{'、'.join(names[:6])}{'…' if len(names) > 6 else ''}")
        else:
            print(f"   ❌ {sid:<9} {err}（{ms} ms）")
            bad += 1

    print("\n[3] 實際呼叫一個工具：calendar.list_classes（訪客示範老師 t01，經過權限檢查和資料庫）")
    today = date.today()
    result, err, ms = rpc(base, "calendar", "tools/call", {
        "name": "list_classes", "_meta": DEMO,
        "arguments": {"date_from": str(today - timedelta(days=7)), "date_to": str(today + timedelta(days=7))}})
    if result is None:
        print(f"   ❌ {err}（{ms} ms）")
        bad += 1
    elif result.get("isError"):
        text = " ".join(c.get("text", "") for c in result.get("content", []))[:200]
        print(f"   ⚠️  MCP 有回應，但工具回報錯誤（{ms} ms）：{text}")
        print("        如果是「請先登入」：線上把訪客示範登入關掉了（TEATIME_ALLOW_DEMO_ACTOR=0），這是正常的")
    else:
        print(f"   ✅ 成功（{ms} ms）")

    print("\n" + ("全部正常 🎉" if not bad else f"有 {bad} 項失敗，看上面 ❌ 的那幾行"))
    sys.exit(1 if bad else 0)


if __name__ == "__main__":
    main()
