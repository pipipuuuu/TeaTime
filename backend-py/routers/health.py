# ======================================================================
# 檔案：backend-py/routers/health.py
# 這是什麼：系統健康檢查頁。網站「怪怪的」時先打開這一頁，一次看出是哪個環節壞掉：
#   /api/health        → 給人看的表格（瀏覽器直接開）
#   /api/health?json=1 → 給程式看的 JSON（deploy/check_online.py、部署腳本用）
#   檢查：目前跑的是哪一版、資料庫、教材檔案儲存（Supabase）、每把 Gemini 金鑰、Cloudflare AI Worker、
#   老師的付費 AI（atptoken：只看設定和今天用了多少，不呼叫它，不花錢）、
#   5 個 MCP server 的工具清單、AI 助理連 MCP 的方式、最近一次出題的驗算結果、Google 登入、Google 地圖、LINE、登入金鑰、Typst。
# 不會露出任何金鑰（Gemini 只顯示最後 4 碼）。Gemini 每次會問一句很短的話（花一點點額度），
#   所以結果會快取 60 秒，有人一直重新整理也不會把額度用掉。
# ======================================================================
import html
import os
import shutil
import time
from concurrent.futures import ThreadPoolExecutor

import requests
from fastapi import APIRouter
from fastapi.responses import HTMLResponse, JSONResponse
from sqlalchemy import text

from agent import host as agent_host
from database import DATABASE_URL, engine
from mcp_servers import MCP_SERVERS
from routers.ai import gemini_status
from services import file_store
from services.ai_service import DEFAULT_WORKER_URL, QUOTA_LOG, tw_time

router = APIRouter()

CACHE_SECONDS = 60
_cache: dict = {"at": 0.0, "data": None}

OK, WARN, FAIL = "ok", "warn", "fail"
ICON = {OK: "✅", WARN: "⚠️", FAIL: "❌"}


def _item(name: str, status: str, detail: str, fix: str = "") -> dict:
    return {"name": name, "status": status, "detail": detail, "fix": fix}


def _env(key: str) -> str:
    return (os.getenv(key) or "").strip()


# ---- 各項檢查：每個都回傳一個 _item，自己吃掉例外（一項壞掉不會讓整頁打不開）----

def _platform() -> dict:
    if _env("K_SERVICE"):
        where = f"Google Cloud Run（服務 {_env('K_SERVICE')}，版本 {_env('K_REVISION')}）"
    elif _env("RENDER"):
        where = "Render"
    else:
        where = "本機或其他主機"
    commit = _env("COMMIT_SHA")
    return _item("執行環境", OK, f"{where}；程式版本 {commit[:7] if commit else '（沒有記錄）'}")


def _database() -> dict:
    kind = "SQLite（本機檔案）" if DATABASE_URL.startswith("sqlite") else "PostgreSQL"
    try:
        t = time.time()
        with engine.connect() as conn:
            conn.execute(text("SELECT 1"))
        ms = int((time.time() - t) * 1000)
    except Exception as e:
        return _item("資料庫", FAIL, f"{kind} 連不上：{type(e).__name__}",
                     "檢查 DATABASE_URL（Supabase → Connect → Session pooler 那串，密碼要換成真的）；"
                     "Supabase 專案一週沒人用會暫停，到 Supabase 按 Restore")
    if kind.startswith("SQLite") and _env("K_SERVICE"):
        return _item("資料庫", FAIL, "線上主機在用 SQLite：重開就會不見", "部署設定要填 DATABASE_URL")
    return _item("資料庫", OK, f"{kind}，回應 {ms} ms")


def _storage() -> dict:
    if not file_store.using_storage():
        if _env("K_SERVICE"):
            return _item("教材原始檔儲存", WARN, "沒有設定 Supabase Storage：上傳的 PDF／圖片在重新部署後會不見",
                         "部署設定填 SUPABASE_URL、SUPABASE_SERVICE_KEY")
        return _item("教材原始檔儲存", OK, "存在本機 backend-py/uploads/materials")
    url, key, bucket = file_store._cfg()
    try:
        r = requests.get(f"{url}/storage/v1/bucket/{bucket}", timeout=10,
                         headers={"Authorization": f"Bearer {key}", "apikey": key})
    except Exception as e:
        return _item("教材原始檔儲存", FAIL, f"連不到 Supabase（{type(e).__name__}）", "檢查 SUPABASE_URL")
    if r.ok:
        return _item("教材原始檔儲存", OK, f"Supabase Storage，bucket「{bucket}」")
    if r.status_code in (400, 404):
        return _item("教材原始檔儲存", WARN, f"bucket「{bucket}」還沒建立（第一次上傳教材時會自動建立）")
    return _item("教材原始檔儲存", FAIL, f"Supabase 回應 {r.status_code}",
                 "SUPABASE_SERVICE_KEY 要用 service_role 那把（Project Settings → API）")


def _gemini() -> dict:
    try:
        g = gemini_status()
    except Exception as e:
        return _item("Gemini", FAIL, f"檢查失敗：{type(e).__name__}")
    if not g["keys"]:
        return _item("Gemini", WARN, "沒有設定 GEMINI_API_KEY：讀圖出題不能用，其他 AI 功能改用 Cloudflare",
                     "到 https://aistudio.google.com/apikey 建金鑰，填到部署設定的 GEMINI_API_KEY")
    lines = "；".join(f"{x['key']} {'可以用' if x['ok'] else x['status']}" for x in g["results"])
    good = sum(1 for x in g["results"] if x["ok"])
    status = OK if good == g["keys"] else WARN if good else FAIL
    fix = "" if good else "換一把新的金鑰，或確認 GEMINI_MODEL 名稱正確"
    return _item(f"Gemini（模型 {g['model']}）", status, f"{good}/{g['keys']} 把可以用：{lines}", fix)


def _worker() -> dict:
    url = (_env("WORKER_URL") or DEFAULT_WORKER_URL).rstrip("/")
    try:
        r = requests.get(url, timeout=10)
        data = r.json()
    except Exception as e:
        return _item("Cloudflare AI Worker", FAIL, f"{url} 連不上（{type(e).__name__}）",
                     "到 Cloudflare 確認 Worker 還在；或在部署設定改 WORKER_URL")
    spent = data.get("spentToday") or []
    detail = f"{url}：{data.get('message', '')}" + (f"（今天額度用完：{'、'.join(spent)}）" if spent else "")
    if not data.get("ok"):
        return _item("Cloudflare AI Worker", FAIL, detail, "Worker 設定要有 Workers AI 綁定（變數名稱 AI）")
    return _item("Cloudflare AI Worker", WARN if spent else OK, detail)


def _ai_quota() -> dict:
    """最近一次 AI 額度問題：今天用完（要等重置）還是太頻繁（一兩分鐘就好）。只記這台伺服器啟動後的"""
    name = "AI 額度（最近一次 429）"
    if not QUOTA_LOG:
        return _item(name, OK, "這台伺服器啟動後還沒遇到 AI 額度問題")
    q = QUOTA_LOG[-1]
    who = ("Cloudflare" if q["provider"] == "cloudflare" else "付費 AI（atptoken）" if q["provider"].startswith("atp")
           else "Gemini")
    kind = f"今天的免費額度用完，{tw_time(q['until'])} 重置" if q["daily"] else "請求太頻繁（每分鐘次數上限），一兩分鐘就恢復"
    detail = f"{tw_time(q['at'])} {who}：{kind}"
    if q["daily"] and q["until"] > time.time():
        return _item(name, WARN, detail,
                     "等重置時間過後就好；要更多額度：在 deploy/cloudrun.env 的 GEMINI_API_KEYS 多加幾把金鑰，"
                     "再跑 python deploy/deploy_backend.py --env-only")
    return _item(name, OK, detail)


def _session_secret() -> dict:
    if _env("TEATIME_SESSION_SECRET"):
        return _item("登入金鑰", OK, "TEATIME_SESSION_SECRET 已設定")
    return _item("登入金鑰", WARN, "沒有設定 TEATIME_SESSION_SECRET：每次重開後端，大家都要重新登入",
                 "部署腳本會自動產生；本機在 .env 加一串亂碼")


def _google() -> dict:
    missing = [k for k in ("GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET", "GOOGLE_API_KEY", "GOOGLE_CLOUD_PROJECT_NUMBER")
               if not _env(k)]
    if not _env("GOOGLE_CLIENT_ID"):
        return _item("Google 登入／日曆／雲端硬碟", WARN, "沒有 GOOGLE_CLIENT_ID：只能用訪客示範登入")
    if missing:
        return _item("Google 登入／日曆／雲端硬碟", WARN, f"可以登入，但沒有設定：{'、'.join(missing)}",
                     "沒有 CLIENT_SECRET 不能連 Google 日曆；沒有 API_KEY／PROJECT_NUMBER 不能從雲端硬碟匯入")
    origins = _env("APP_CORS_ALLOWED_ORIGINS")
    return _item("Google 登入／日曆／雲端硬碟", OK,
                 f"已設定。Google Cloud 的「已授權的 JavaScript 來源」要包含：{origins or '（前端網址）'}")


def _maps() -> dict:
    """Google 地圖（AI 助理排新學生時算交通時間）。不另外花額度測：看金鑰有沒有設、最近一次呼叫的結果"""
    from services import travel
    name = "Google 地圖（排新學生算交通）"
    if not travel.api_key():
        return _item(name, WARN, "沒有設定 GOOGLE_MAPS_API_KEY：AI 助理排新學生時段時，交通時間只能每段先抓 30 分鐘（會跟老師說是估的）",
                     "Google Cloud「API 和服務 → 程式庫」開 Routes API 和 Places API (New)（專案要有帳單，每月有免費額度）；"
                     "「憑證 → 建立 API 金鑰」，API 限制只勾這兩個，填到部署設定（cloudrun.env）和本機 .env 的 GOOGLE_MAPS_API_KEY。"
                     "不要用 GOOGLE_API_KEY：那把會傳到瀏覽器")
    last = dict(travel.LAST)
    if not last:
        return _item(name, OK, "已設定 GOOGLE_MAPS_API_KEY（後端重開後還沒有人算過交通時間）")
    if last.get("ok"):
        return _item(name, OK, f"最近一次（{last['at']}）：{last['what']} 成功")
    return _item(name, FAIL, f"最近一次（{last['at']}）失敗：{last['what']}",
                 "照上面的說明到 Google Cloud 修好（開 API、金鑰的 API 限制、帳單），修好後老師再問一次就會更新")


def _line() -> dict:
    token = _env("LINE_CHANNEL_ACCESS_TOKEN")
    if not token:
        return _item("LINE 家長通知", WARN, "沒有設定：傳給家長的訊息只存在 TeaTime（模擬）")
    try:
        r = requests.get("https://api.line.me/v2/bot/info", headers={"Authorization": f"Bearer {token}"}, timeout=10)
    except Exception as e:
        return _item("LINE 家長通知", FAIL, f"連不到 LINE（{type(e).__name__}）")
    if not r.ok:
        return _item("LINE 家長通知", FAIL, f"LINE 回應 {r.status_code}：LINE_CHANNEL_ACCESS_TOKEN 錯了或過期",
                     "LINE Developers → Messaging API → Channel access token 重新 Issue")
    name = r.json().get("displayName", "")
    miss = [k for k in ("LINE_CHANNEL_SECRET", "LINE_BOT_BASIC_ID") if not _env(k)]
    return _item("LINE 家長通知", WARN if miss else OK, f"官方帳號「{name}」" +
                 (f"；沒有設定 {'、'.join(miss)}（收不到家長回覆／沒有加好友連結）" if miss else ""))


def _typst() -> dict:
    cmd = _env("TYPST_COMMAND") or "typst"
    if shutil.which(cmd):
        from routers.typst import cjk_fonts_found
        fonts = cjk_fonts_found()
        if not fonts:
            return _item("PDF 匯出（Typst）", WARN, f"找到 {cmd}，但找不到中文字型：匯出的 PDF 中文會變成方框",
                         "容器要裝 fonts-noto-cjk（見 backend-py/Dockerfile）；字型放在別的資料夾就設 TYPST_FONT_PATHS")
        return _item("PDF 匯出（Typst）", OK, f"找到 {cmd}，中文字型：{'、'.join(fonts)}")
    return _item("PDF 匯出（Typst）", WARN, "沒有安裝 Typst：試卷不能匯出 PDF（Word 還是可以）")


def _atp() -> dict:
    """老師的付費 AI（atptoken）。不呼叫它（每 60 秒叫一次會一直花錢）：只看金鑰有沒有設、模型合不合規定、今天花了多少"""
    from services import atp
    name = "付費 AI（老師的 atptoken）"
    st = atp.status()
    if not st["configured"]:
        return _item(name, OK, "沒有設定 ATP_API_KEY：只用免費的 Cloudflare、Gemini")
    roles = "、".join(f"{atp.ROLE_NAMES[r]} {m}" for r, m in st["models"].items())
    head = f"今天用了 ${st['spent']:.4f}／每日上限 ${st['cap']:.2f}（約 NT${st['spent'] * 32:.1f}）。模型：{roles}"
    if st["bad_models"]:
        return _item(name, FAIL, head + "。" + "；".join(st["bad_models"].values()),
                     "到 cloudrun.env（本機 .env）把 ATP_*_MODEL 改成白名單裡的模型（services/atp.py 的 PRICES），或刪掉那行用預設")
    if st["blocked"]:
        return _item(name, WARN, head + "。" + st["blocked"], "點數用完要請老師儲值；先自動改用免費的 Cloudflare／Gemini")
    if st["spent"] >= st["cap"]:
        return _item(name, WARN, head + "。今天已經到上限，先用免費的，明天自動恢復",
                     "真的需要再多用：改 cloudrun.env 的 ATP_DAILY_USD，再跑 python deploy/deploy_backend.py --env-only")
    if st["last_error"]:
        return _item(name, WARN, head + "。最近一次錯誤：" + st["last_error"])
    return _item(name, OK, head)


def _main_ai() -> str:
    from services import atp
    free = _env("AI_PROVIDER") or "cloudflare"
    if atp.key() and (_env("ATP_FIRST") or "1") != "0":
        return f"老師的付費 AI（{atp.model_for('gen')}），用不了時改用免費的 {free}"
    return free + ("（付費 AI 當最後備用）" if atp.key() else "")


def _last_exam_check() -> dict:
    """最近一次智能出題的驗算結果（後端重開後要等有人出過題才有）"""
    from services.exam_service import LAST_CHECK
    c = dict(LAST_CHECK)
    if not c:
        return _item("出題驗算（最近一次）", OK, "後端重開後還沒有人出過題")
    head = f"{c.get('at', '')} {c.get('subject') or ''} 出 {c['total']} 題（出題：{'、'.join(c.get('made_by') or []) or '?'}）："
    if c.get("unchecked"):
        return _item("出題驗算（最近一次）", WARN, head + c["message"],
                     "多半是 AI 額度用完或驗算的 AI 回傳格式不對；看上面 Gemini、Cloudflare 兩項，和後端紀錄裡「驗算」的那幾行")
    if c.get("leak_unjudged") or c.get("overlap_unchecked") or c.get("zh_unreviewed"):
        return _item("出題驗算（最近一次）", WARN, head + c["message"],
                     "題組洩題、針對弱點出題的題目重複、國文選擇題逐一選項複審都要 Gemini 判斷：看上面 Gemini 那一項"
                     "（金鑰有沒有設、額度是不是用完），和後端紀錄裡「洩題的第二意見」「國文選擇題 Gemini 複審」那幾行")
    return _item("出題驗算（最近一次）", OK, head + c["message"])


def _settings() -> dict:
    demo = _env("TEATIME_ALLOW_DEMO_ACTOR") or "1"
    return _item("其他設定", OK,
                 f"前端網址（CORS）：{_env('APP_CORS_ALLOWED_ORIGINS') or 'http://localhost:5173（預設）'}；"
                 f"訪客示範登入：{'開' if demo != '0' else '關'}；"
                 f"出題主要 AI：{_main_ai()}")


async def _mcp() -> list:
    """5 個 MCP server 能不能列出工具（和瀏覽器走 HTTP 時是同一份 server）；AI 助理連上了沒有"""
    out = []
    for sid, server in MCP_SERVERS.items():
        try:
            tools = await server.list_tools()
            out.append(_item(f"MCP：{sid}", OK, f"{len(tools)} 個工具"))
        except Exception as e:
            out.append(_item(f"MCP：{sid}", FAIL, f"列不出工具：{type(e).__name__}: {e}"[:200]))
    connected = agent_host.transport
    if len(connected) == len(MCP_SERVERS):
        modes = "、".join(sorted(set(connected.values())))
        out.append(_item("AI 助理連 MCP", OK, f"5 個 server 都連上了（{modes}），共 {len(agent_host.tools)} 個工具"))
    else:
        missing = [s for s in MCP_SERVERS if s not in connected]
        out.append(_item("AI 助理連 MCP", FAIL, f"沒連上：{'、'.join(missing)}", "看後端紀錄（log）裡 MCP host 的錯誤"))
    return out


SYNC_CHECKS = [_platform, _database, _storage, _gemini, _worker, _atp, _ai_quota, _last_exam_check, _session_secret, _google, _maps, _line, _typst, _settings]


async def _run_all() -> dict:
    if _cache["data"] and time.time() - _cache["at"] < CACHE_SECONDS:
        return _cache["data"]
    t = time.time()
    with ThreadPoolExecutor(max_workers=len(SYNC_CHECKS)) as pool:   # 連外的檢查同時做，整頁大約 10 秒內
        items = list(pool.map(lambda f: f(), SYNC_CHECKS))
    items[3:3] = await _mcp()   # 放在資料庫、儲存後面
    worst = FAIL if any(i["status"] == FAIL for i in items) else WARN if any(i["status"] == WARN for i in items) else OK
    data = {"status": worst, "checked_at": time.strftime("%Y-%m-%d %H:%M:%S", time.localtime()),
            "seconds": round(time.time() - t, 1), "items": items}
    _cache.update(at=time.time(), data=data)
    return data


def _page(data: dict) -> str:
    rows = "".join(
        f"<tr class='{i['status']}'><td>{ICON[i['status']]}</td><td>{html.escape(i['name'])}</td>"
        f"<td>{html.escape(i['detail'])}{'<div class=fix>怎麼修：' + html.escape(i['fix']) + '</div>' if i['fix'] else ''}</td></tr>"
        for i in data["items"])
    title = {OK: "全部正常", WARN: "可以用，但有幾項要注意", FAIL: "有東西壞掉了"}[data["status"]]
    return f"""<!DOCTYPE html><html lang="zh-Hant"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>TeaTime 系統狀態</title>
<style>body{{font-family:system-ui,"Microsoft JhengHei",sans-serif;max-width:960px;margin:24px auto;padding:0 16px;color:#333}}
table{{border-collapse:collapse;width:100%}}td{{padding:8px;border-bottom:1px solid #eee;vertical-align:top}}
td:first-child{{width:28px}}td:nth-child(2){{width:220px;font-weight:600}}tr.fail{{background:#fff1f0}}tr.warn{{background:#fffbe6}}
.fix{{color:#a15c00;margin-top:4px;font-size:.9em}}small{{color:#888}}</style></head><body>
<h2>{ICON[data['status']]} TeaTime 系統狀態：{title}</h2>
<small>檢查時間 {data['checked_at']}（花 {data['seconds']} 秒；結果保留 {CACHE_SECONDS} 秒）。給程式讀：加上 ?json=1</small>
<table>{rows}</table></body></html>"""


@router.get("/version")
def version():
    """只回程式版本（部署完確認新版上線用）。不像健康檢查頁會真的叫 Gemini 檢查每一把金鑰，不花 AI 額度"""
    return {"commit": (_env("COMMIT_SHA") or "")[:7]}


@router.get("")
async def health(json: int = 0):
    data = await _run_all()
    if json:
        return JSONResponse(data)
    return HTMLResponse(_page(data))
