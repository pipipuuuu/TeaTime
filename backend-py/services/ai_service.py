# ======================================================================
# 檔案：backend-py/services/ai_service.py
# 這是什麼：智能出題用的 AI 呼叫（Cloudflare Worker 或 Gemini），包含節流、重試、AI 不能用時的示範題目。
# 對應課程（PPT）：【第 10 週 P16】節流（throttle）：避免短時間打太多次 AI 被限流
# ======================================================================
import os
import time
import json
import base64
import logging
import requests
import threading
import re
from datetime import datetime, timedelta, timezone
from typing import List, Optional, Dict, Any

from services.text_clean import strip_foreign
from services import atp

# 老師的付費 AI（atptoken）在這裡分三個「服務名稱」：出題、驗算（和出題不同公司）、複審（Gemini 系列）
ATP_ROLE = {"atp": "gen", "atp-verify": "verify", "atp-review": "review"}

logger = logging.getLogger(__name__)

MOCK_SINGLE = (
    '{{"type":"single","stem":"根據108課綱素養導向，下列關於{subject}「{topic}」的敘述，何者正確？（Mock 示範題 #{num}）",'
    '"options":["A. 選項一（待 AI 產生）","B. 選項二（待 AI 產生）","C. 選項三（待 AI 產生）","D. 選項四（待 AI 產生）"],'
    '"answer":"B","explanation":"此為未設定 API 金鑰時的單選示範題。","_isDemo":true}}'
)


DEFAULT_WORKER_URL = "https://tutor.sapple0403.workers.dev"  # 和 AI 助教共用的 Cloudflare Worker



def gemini_keys() -> list:
    """所有 Gemini 金鑰（去掉重複和空白），GEMINI_API_KEY 的排前面。
    GEMINI_API_KEY 和 GEMINI_API_KEYS 都可以用逗號（或換行）放好幾把，填在哪一個都行。"""
    raw = (os.getenv("GEMINI_API_KEY", "") + "," + os.getenv("GEMINI_API_KEYS", "")).replace("\n", ",").split(",")
    keys = []
    for k in (x.strip() for x in raw):
        if k and k not in keys:
            keys.append(k)
    return keys


_QUOTA_WORDS = ("額度", "太頻繁", "429", "quota", "rate limit", "resource_exhausted", "exhausted", "too many requests")


def friendly_ai_error(raw: Optional[str]) -> str:
    """把 AI 服務的原始錯誤（英文、狀態碼、模型名稱）換成老師看得懂的一句話。
    原始內容只寫進後端的紀錄（黑色視窗），不顯示在畫面上。"""
    # 已經是 quota_message() 寫好給老師看的話（有寫幾點恢復）：照原樣，不要換成「明天早上 8 點」
    if str(raw or "").startswith(("今天的 AI 免費額度都用完了（", "AI 現在請求太頻繁")):
        return str(raw)
    parts = [p for p in str(raw or "").split("；") if p.strip()]
    if parts and all(any(w in p.lower() for w in _QUOTA_WORDS) for p in parts):
        # 「太頻繁」是每分鐘次數上限，過一兩分鐘就好；不要叫老師等到明天
        if any("太頻繁" in p for p in parts):
            return "AI 現在請求太頻繁（每分鐘次數上限），請過 1、2 分鐘再試。"
        return "今天的 AI 免費額度用完了，請明天早上 8 點後再試。"
    if any("太忙" in p for p in parts):
        return "AI 現在使用的人太多，請過幾分鐘再試。"
    return "AI 暫時沒有回應，請稍後再試；如果一直這樣，請聯絡系統管理員。"

class AIQuotaError(Exception):
    """AI 回 429。daily＝今天的免費額度真的用完了（要等重置）；否則只是每分鐘次數上限（wait 秒後就好）。"""
    def __init__(self, msg: str, daily: bool = False, wait: float = 0):
        super().__init__(msg)
        self.daily, self.wait = daily, wait


TW = timezone(timedelta(hours=8))


def next_reset(provider: str) -> float:
    """這個 AI 的每日免費額度下次什麼時候重置（epoch 秒）。
    Cloudflare：UTC 0 點＝台灣早上 8 點。Gemini：美國太平洋時間午夜（台灣下午 3、4 點）。"""
    now = datetime.now(timezone.utc)
    if provider == "cloudflare":
        tz = timezone.utc
    else:
        try:
            from zoneinfo import ZoneInfo
            tz = ZoneInfo("America/Los_Angeles")
        except Exception:   # 沒有時區資料（Python 3.8、Windows 沒裝 tzdata）：用冬令時間
            tz = timezone(timedelta(hours=-8))
    loc = now.astimezone(tz)
    return (loc + timedelta(days=1)).replace(hour=0, minute=0, second=0, microsecond=0).timestamp()


def tw_time(ts: float) -> str:
    """epoch 秒 → 「今天 16:00」／「明天 08:00」（台灣時間）"""
    t, today = datetime.fromtimestamp(ts, TW), datetime.now(TW).date()
    day = "今天" if t.date() == today else "明天" if t.date() == today + timedelta(days=1) else t.strftime("%m/%d")
    return f"{day} {t:%H:%M}"


# 最近幾次遇到 AI 額度問題（這台伺服器啟動後），健康檢查頁會顯示，出問題不用猜是哪一種
QUOTA_LOG: List[dict] = []


def _note_quota(provider: str, daily: bool, detail: str, until: float) -> None:
    QUOTA_LOG.append({"at": time.time(), "provider": provider, "daily": daily, "detail": detail[:200], "until": until})
    del QUOTA_LOG[:-10]


class _BadGeminiKey(Exception):
    """這把 Gemini 金鑰打錯或沒有權限（換下一把）。"""


class AIService:
    images: tuple = ()   # 讀圖：這次呼叫附的圖片 [{mime, data}]（FigureService 看圖、看圖驗算用；空的就是一般文字）
    key_offset: int = 0  # 從第幾把 Gemini 金鑰開始試（看圖驗算換另一把，分散額度）
    _cooldown: Dict[str, float] = {}  # 額度用完的服務先跳過一段時間（所有出題共用，知道今天哪個服務沒額度了）
    _cool_kind: Dict[str, str] = {}   # 上面那段冷卻是 daily（今天用完）還是 rate（每分鐘次數上限）
    def __init__(self):
        # AI_PROVIDER：cloudflare（預設，和 AI 助教共用，不需要金鑰）或 gemini（需要 GEMINI_API_KEY）
        self.provider = (os.getenv("AI_PROVIDER") or "cloudflare").strip().lower()
        # 免費的兩個哪個先試（AI_PROVIDER）；有設老師的付費 AI（ATP_API_KEY）就讓它當主要的（品質比較好），
        # 今天到上限、點數用完、模型沒開通時自動退回免費的。ATP_FIRST=0 可以改回免費的優先、付費的當最後備用
        self.free_first = self.provider if self.provider in ("cloudflare", "gemini") else "cloudflare"
        if atp.key() and (os.getenv("ATP_FIRST") or "1").strip() != "0":
            self.provider = "atp"
        self.worker_url = (os.getenv("WORKER_URL") or DEFAULT_WORKER_URL).rstrip("/")
        self.last_error: Optional[str] = None

        # Gemini 金鑰可以有好幾把：GEMINI_API_KEY（原本那把）＋ GEMINI_API_KEYS（同學的，逗號或換行隔開）。
        # 一把次數用完（429）就換下一把，全部用完才算 Gemini 沒額度。每把都會去掉前後空白（Render 後台貼上常多空格）
        self.api_keys = gemini_keys()
        self.api_key = self.api_keys[0] if self.api_keys else ""
        self.model = os.getenv("GEMINI_MODEL", "").strip() or "gemini-3.5-flash-lite"   # 2.5-flash 新帳號已經不能用；變數清空也用預設
        if self.provider == "cloudflare":
            self.throttle_ms = int(os.getenv("WORKER_THROTTLE_MS", "0"))
            # Worker 單次回覆上限約 2048 tokens，一次只出幾題，避免題目被截斷
            self.batch_size = 3
        elif self.provider == "atp":
            self.throttle_ms = int(os.getenv("ATP_THROTTLE_MS", "0"))
            self.batch_size = 10
        else:
            self.throttle_ms = int(os.getenv("GEMINI_THROTTLE_MS", "7000"))
            self.batch_size = 10
        self._last_call = 0.0
        self._lock = threading.Lock()
        self.api_url = (
            f"https://generativelanguage.googleapis.com/v1beta/models/"
            f"{self.model}:generateContent"
        )
        logger.info("AIService 初始化：provider=%s, throttle=%dms", self.provider, self.throttle_ms)

        # 備用 AI：主要的失敗就改用另一個（Cloudflare ⇄ Gemini）。AI_FALLBACK=0 可以關掉
        self.fallback = os.getenv("AI_FALLBACK", "1").strip() != "0"
        # 每把 Gemini 金鑰各自有每分鐘次數限制：金鑰越多，間隔可以越短
        self._throttles = {"cloudflare": int(os.getenv("WORKER_THROTTLE_MS", "0")),
                           "gemini": int(os.getenv("GEMINI_THROTTLE_MS", "7000")) // max(1, len(self.api_keys)),
                           **{n: int(os.getenv("ATP_THROTTLE_MS", "0")) for n in ATP_ROLE}}
        self.last_provider: Optional[str] = None  # 最近一次真的出題的是哪一個
        self.last_solver: Optional[str] = None       # 最近一次驗算是哪一個 AI 驗的（solve）
        self.last_solve_error: Optional[str] = None  # 最近一次驗算為什麼沒驗成
        self.last_ask_error: Optional[str] = None    # 最近一次 ask_only（例如 Gemini 判斷洩題）為什麼沒問到
        self.chosen = False   # 老師這次有沒有自己選「先用哪個 AI」

    def choose_first(self, name: Optional[str]) -> None:
        """老師在出題畫面選的「先用哪個 AI」：gemini 或 cloudflare；auto／沒選就照 .env 的 AI_PROVIDER。
        選的那個沒設定（例如 Render 沒有 GEMINI_API_KEY）就照舊；另一個還是當備用。"""
        name = (name or "").strip().lower()
        if name not in ("cloudflare", "gemini", "atp") or not self._has(name):
            return
        self.provider, self.chosen = name, True
        if name != "atp":   # 選了免費的：免費的兩個互為備用，付費的排最後
            self.free_first = name
        self.batch_size = 3 if name == "cloudflare" else 10   # 和 __init__ 一樣：Worker 一次回覆的長度有限
        self.throttle_ms = self._throttles[name]

    def _has(self, name: str) -> bool:
        if name in ATP_ROLE:   # 付費 AI：有金鑰、模型合規定、沒被 402/403 擋、今天還沒到上限
            return atp.usable(ATP_ROLE[name]) is None
        return bool(self.worker_url) if name == "cloudflare" else bool(self.api_key)

    @staticmethod
    def label(name: Optional[str]) -> Optional[str]:
        """給老師看的名稱：付費 AI 顯示模型名稱（例如 claude-haiku-5-5（付費））"""
        if name in ATP_ROLE:
            return f"{atp.model_for(ATP_ROLE[name])}（付費）"
        return name

    def exhausted(self) -> bool:
        """有設定的 AI 全部都在「額度用完」的冷卻中：再叫也只會失敗，出題應該立刻停下來告訴老師。"""
        names = self._usable()
        now = time.time()
        return bool(names) and all(self._cooldown.get(n, 0) > now for n in names)

    def _usable(self) -> list:
        return [n for n in ("atp", "cloudflare", "gemini") if self._has(n) and (n == self.provider or self.fallback)]

    def quota_kind(self) -> str:
        """全部都在冷卻時：daily＝每一個都是今天額度用完；rate＝至少有一個只是太頻繁，等一下就能再用"""
        names = self._usable()
        return "daily" if names and all(self._cool_kind.get(n) == "daily" for n in names) else "rate"

    def quota_wait(self) -> float:
        """最快幾秒後會有一個 AI 恢復可以用"""
        names = self._usable()
        return max(0.0, min((self._cooldown.get(n, 0) for n in names), default=0) - time.time())

    def quota_message(self, saved: Optional[int] = None) -> str:
        """AI 都不能用時給老師看的話：今天用完說幾點恢復；只是太頻繁就說等一兩分鐘"""
        tail = f"（已經停止出題，已存 {saved} 題）" if saved is not None else ""
        if self.quota_kind() == "daily":
            back = tw_time(time.time() + self.quota_wait())
            paid = ""
            if atp.key():   # 有付費 AI 卻也不能用：說是為什麼（到每日上限、點數用完…）
                paid = f"；老師的付費 AI 也不能用（{atp.usable('gen') or '暫時沒有回應'}）"
            return f"今天的 AI 免費額度都用完了（Cloudflare 和 Gemini）{paid}，請{back} 後再試{tail}。"
        return f"AI 現在請求太頻繁（每分鐘次數上限），請過 1、2 分鐘再試{tail}。"

    def _ready(self) -> bool:
        return self._has(self.provider) or (self.fallback and any(self._has(p) for p in ("atp", "cloudflare", "gemini")))

    def _order(self, prefer: Optional[str] = None) -> list:
        """要試的順序：主要的在前；有設定備用才加上另一個。額度用完、還在冷卻的排到最後。
        prefer：這次想先用哪一個（驗算時用，和出題不同的模型才是獨立檢查）。"""
        free = [self.free_first] + [n for n in ("cloudflare", "gemini") if n != self.free_first]
        if self.provider == "atp":
            names = ["atp"] + free
        else:   # 老師選了免費的先用：另一個免費的備用，付費的排最後
            names = [self.provider] + [n for n in free if n != self.provider] + ["atp"]
        if not self.fallback:
            names = names[:1]
        if prefer == "atp-verify":
            # 驗算：付費的驗算模型（和出題不同公司）優先；它不能用時先用免費的（也和出題的不同），最後才用出題那個模型
            names = ["atp-verify"] + [n for n in names if n != "atp"] + (["atp"] if "atp" in names else [])
        elif prefer in names or prefer in ATP_ROLE:
            names = [prefer] + [n for n in names if n != prefer]
        names = [n for n in names if self._has(n)]
        now = time.time()
        return sorted(names, key=lambda n: self._cooldown.get(n, 0) > now)  # sorted 是穩定排序，其他順序不變

    def _complete(self, system: str, user: str, schema: Optional[Dict], max_tokens: int,
                  temperature: float, timeout: int, prefer: Optional[str] = None, only: bool = False) -> Optional[str]:
        """【第 6 週 韌性】依序試主要、備用的 AI，回傳第一個成功的文字；全部失敗回 None（原因在 last_error）。
        only：只用 prefer 那一個，不退回另一個（ask_only 用）。"""
        if self.exhausted():   # 全部都在額度冷卻中：不用再敲一次（Gemini 每次還要等節流間隔）
            self.last_error = self.quota_message()
            return None
        errors = []
        names = self._order(prefer)
        if only:
            names = [n for n in names if n == prefer]
        if self.images:   # 看圖：只有 Gemini 看得懂圖片（Cloudflare 的 Llama 只吃文字）
            # 看圖先用老師付費的 Gemini（atp-review）：免費的常常額度用完、課本原圖就讀不到（12/18 決定）；
            # 付費的不能用（沒設定、到上限）才用免費的 Gemini。洩題、重複這些檢查還是先用免費的（ask_only）
            now = time.time()
            names = sorted([n for n in ("atp-review", "gemini") if self._has(n)],
                           key=lambda n: self._cooldown.get(n, 0) > now)
            if not names:
                self.last_error = "讀圖要用 Gemini，但 .env 沒有設定 GEMINI_API_KEY"
                return None
        for name in names:
            try:
                if name in ATP_ROLE:
                    result = self._call_atp(name, system, user, schema, max_tokens, temperature, timeout)
                    if result is None and self.images and name == "atp-review":
                        logger.warning("看圖改用付費 Gemini 也失敗：%s", self.last_error)
                elif name == "cloudflare":
                    # Worker 單次回覆上限 2048 tokens
                    result = self._call_worker(system, user, schema, max_tokens=min(max_tokens, 2048), timeout=timeout)
                else:
                    parts: List[Dict[str, Any]] = [{"inline_data": {"mime_type": im["mime"], "data": im["data"]}} for im in self.images]
                    if self.images:
                        user = f"（上面依序是教材的第 1～{len(self.images)} 張圖片）\n\n" + user
                    body: Dict[str, Any] = {
                        "contents": [{"role": "user", "parts": parts + [{"text": user}]}],
                        "generationConfig": {"maxOutputTokens": max_tokens, "temperature": temperature, "topP": 0.95},
                    }
                    if system:
                        body["system_instruction"] = {"parts": [{"text": system}]}
                    if schema:
                        body["generationConfig"]["responseMimeType"] = "application/json"
                        body["generationConfig"]["responseSchema"] = schema
                    result = self._call_gemini(body, timeout=timeout)
            except AIQuotaError as e:
                # 今天用完：跳過到重置；只是太頻繁：照 AI 說的秒數（30 秒～3 分鐘）就再試，不要一律鎖 10 分鐘
                until = next_reset(name) if e.daily else time.time() + max(30, min(e.wait or 60, 180))
                self._cooldown[name], self._cool_kind[name] = until, ("daily" if e.daily else "rate")
                _note_quota(name, e.daily, str(e), until)
                logger.warning("%s %s，%s 前先不用", name, "今天的額度用完" if e.daily else "請求太頻繁", tw_time(until))
                result, self.last_error = None, str(e)
            if result:
                result = strip_foreign(result)   # Llama 偶爾在中文裡混進越南文等外文字（「短文 đều 是」），先拿掉
                if errors:
                    logger.warning("出題改用備用 %s（前面失敗：%s）", name, "；".join(errors))
                self.last_provider = name
                return result
            errors.append(f"{name}：{self.last_error or '沒有回應'}")
        if errors:
            self.last_error = "；".join(errors)
        return None

    # ── 老師的付費 AI（atptoken，OpenAI 格式）──────────────────────────────

    def _call_atp(self, name: str, system: str, user: str, schema: Optional[Dict], max_tokens: int,
                  temperature: float, timeout: int) -> Optional[str]:
        """白名單、每日上限、用量紀錄都在 services/atp.py。不能用（上限到了、點數用完）回 None，_complete 會換免費的。"""
        self._throttle(name)
        if schema:   # GPT／Claude／Gemini 看得懂 JSON Schema，直接附上（比範例精確：必填、選項數量）
            system = (system + "\n\n請直接回傳一個 JSON 物件，不要 markdown、不要其他文字，結構照這個 JSON Schema：\n"
                      + json.dumps(schema, ensure_ascii=False, separators=(",", ":")))
        if self.images:
            user = f"（上面依序是教材的第 1～{len(self.images)} 張圖片）\n\n" + user
        messages = ([{"role": "system", "content": system}] if system else []) + [{"role": "user", "content": user}]
        if name == "atp-verify":   # 實測 Claude 驗算一批常寫到 2,048 token 被截斷（輸出便宜，放寬到 4,096）
            max_tokens = max(max_tokens, 4096)
        try:
            out = atp.chat(ATP_ROLE[name], messages, max_tokens=max_tokens, temperature=min(temperature, 1.0),
                           json_mode=bool(schema), timeout=timeout, images=list(self.images) or None)
        except atp.AtpError as e:
            if e.kind == "rate":
                raise AIQuotaError(str(e), daily=False, wait=e.wait)
            self.last_error = str(e)
            logger.warning("付費 AI 這次不能用，改用免費的：%s", e)
            return None
        except Exception as e:   # 付費 AI 的程式意外出錯：改用免費的，不可以讓整份出題變成「系統發生問題」
            logger.exception("付費 AI 呼叫時程式出錯，改用免費的")
            self.last_error = f"付費 AI 這次出錯（{type(e).__name__}），改用免費的"
            return None
        text = atp._text_of(out.get("content")).strip()
        if not text:
            self.last_error = f"付費 AI（{out.get('model')}）回了空的內容"
            return None
        return self._pick_json(text) if schema else text

    # ── Cloudflare Worker（和 AI 助教同一個）────────────────────────────────

    def _call_worker(
        self, system: str, user: str, schema: Optional[Dict] = None, max_tokens: int = 2048, timeout: int = 120
    ) -> Optional[str]:
        self._throttle("cloudflare")
        # 不把 JSON Schema 交給 Worker：Worker 會把 schema 原文接在提示詞後面，Llama 常常直接把 schema 抄回來
        # （實測國文填充題幾乎每次都這樣）。改成在提示詞附一個「填好的範例」，回來後自己挑出答案那段 JSON。
        if schema:
            system = (system + "\n\n請直接回傳一個 JSON 物件，不要 markdown、不要其他文字。"
                      "欄位和結構照下面的範例，括號裡的文字要換成真正的內容：\n"
                      + json.dumps(self._schema_example(schema), ensure_ascii=False))
        payload: Dict[str, Any] = {
            "system": system,
            "messages": [{"role": "user", "content": user}],
            "maxTokens": max_tokens,
        }
        try:
            resp = requests.post(self.worker_url, json=payload, timeout=timeout)
            self._last_call = time.time() * 1000
            try:
                data = resp.json()
            except Exception:
                data = {}
            if resp.status_code == 429:
                msg = data.get("error") or "今天的 Workers AI 免費額度已用完，台灣時間早上 8 點會重置。"
                self.last_error = msg
                raise AIQuotaError(msg, daily=True)
            err = str(data.get("error") or "")
            gemini_err = err.split("備用也失敗", 1)[1].lower() if "額度已用完" in err and "備用也失敗" in err else ""
            if resp.status_code != 200 and any(w in gemini_err for w in _QUOTA_WORDS):
                # Workers AI 額度用完、Worker 裡的 Gemini 備用也額度用完：Worker 回 502，其實就是額度用完
                # （線上實測：當成一般錯誤，沒有進冷卻，出題一題一題重試了 8 分鐘，最後只說「AI 暫時沒有回應」）
                self.last_error = "今天的 Workers AI 免費額度已用完（Worker 裡的 Gemini 備用也用完了）"
                raise AIQuotaError(self.last_error, daily=True)
            if resp.status_code != 200 or "result" not in data:
                self.last_error = err or f"AI 服務錯誤（{resp.status_code}）"
                logger.error("Worker 錯誤 %d: %s", resp.status_code, str(data)[:500])
                return None
            result = data["result"]
            if isinstance(result, str):
                return self._pick_json(result) if schema else result
            return json.dumps(result, ensure_ascii=False)
        except AIQuotaError:
            raise
        except Exception as e:
            self.last_error = f"連不到 AI 服務：{e}"
            logger.error("呼叫 Worker 例外：%s", e)
            return None

    # 範例裡各欄位的說明文字（沒列到的欄位用欄位名稱）
    _EXAMPLE_TEXT = {"type": "題型", "stem": "題幹", "answer": "答案", "answers": "答案", "options": "選項",
                     "explanation": "解析", "model_answer": "參考答案", "scoring_points": "評分要點",
                     "solution_steps": "計算過程", "context": "共用題材", "work": "計算過程"}

    @classmethod
    def _schema_example(cls, schema: Dict, key: str = "") -> Any:
        """把 JSON Schema 變成一個「填好的範例」給 Llama 看（它看範例比看 schema 穩定）。"""
        t = schema.get("type")
        if t == "object":
            return {k: cls._schema_example(v, k) for k, v in (schema.get("properties") or {}).items()}
        if t == "array":
            item = schema.get("items") or {"type": "string"}
            if key == "options":
                return [f"{c}. （選項）" for c in "ABCD"]
            return [cls._schema_example(item, key)]
        return f"（{cls._EXAMPLE_TEXT.get(key, key or '內容')}）"

    @staticmethod
    def _pick_json(text: str) -> str:
        """從回覆裡挑出答案那段 JSON：可能夾著 markdown、說明文字，或先抄了一段 schema 才回答。
        找出所有完整的 JSON 物件，跳過 schema（有 "properties" 的），回傳最後一個。都找不到就原樣回傳。"""
        dec = json.JSONDecoder()
        found, i = [], 0
        while True:
            i = text.find("{", i)
            if i == -1:
                break
            try:
                obj, end = dec.raw_decode(text, i)
            except ValueError:
                i += 1
                continue
            if isinstance(obj, dict) and not ("properties" in obj and obj.get("type") == "object"):
                found.append(obj)
            i = end
        return json.dumps(found[-1], ensure_ascii=False) if found else text

    # ── 節流 ─────────────────────────────────────────────────────────────────

    def _throttle(self, name: Optional[str] = None):
        # 每個服務各自的節流間隔（Gemini 免費版每分鐘次數少，Worker 不用等）
        ms = self._throttles.get(name, self.throttle_ms) if name else self.throttle_ms
        if ms <= 0:
            return
        with self._lock:
            now = time.time() * 1000
            wait = ms - (now - self._last_call)
            if wait > 0:
                logger.info("節流等待 %.0fms", wait)
                time.sleep(wait / 1000)
            self._last_call = time.time() * 1000

    # ── 核心呼叫 ─────────────────────────────────────────────────────────────

    _key_cooldown: Dict[str, float] = {}  # 每把 Gemini 金鑰：到什麼時候之前先跳過（所有出題共用）
    _key_daily: Dict[str, bool] = {}      # 這把金鑰的冷卻是不是「今天的額度用完」
    KEY_QUOTA_SKIP = 120     # 次數用完：先換下一把，2 分鐘後再試這把（每分鐘限制很快就恢復）
    KEY_BAD_SKIP = 3600      # 金鑰錯誤／沒權限：1 小時內不要再用

    def _call_gemini(self, body: Dict[str, Any], timeout: int = 120) -> Optional[str]:
        """照順序試每把 Gemini 金鑰：次數用完或金鑰錯誤就換下一把；全部都用完才丟 AIQuotaError。"""
        if not self.api_keys:
            return None
        now = time.time()
        keys = [k for k in self.api_keys if self._key_cooldown.get(k, 0) <= now]
        if keys and self.key_offset:
            off = self.key_offset % len(keys)
            keys = keys[off:] + keys[:off]
        if not keys:
            raise self._gemini_quota()
        bad = 0
        for n, key in enumerate(keys, 1):
            try:
                # 只剩一把時才照舊「等 15 秒再試一次」；還有別把就直接換
                return self._call_gemini_key(body, key, timeout, _retry=(len(keys) == 1))
            except AIQuotaError as e:
                self._key_daily[key] = e.daily
                self._key_cooldown[key] = next_reset("gemini") if e.daily else time.time() + max(15, min(e.wait or self.KEY_QUOTA_SKIP, self.KEY_QUOTA_SKIP))
                logger.warning("Gemini 第 %d 把金鑰%s，換下一把", n, "今天的額度用完" if e.daily else "請求太頻繁")
            except _BadGeminiKey as e:
                bad += 1
                self._key_cooldown[key] = time.time() + self.KEY_BAD_SKIP
                self.last_error = str(e)
                logger.error("Gemini 第 %d 把金鑰不能用：%s", n, e)
        if bad == len(keys):
            return None   # 全部都是金鑰錯誤，不是額度問題（last_error 已經寫好）
        raise self._gemini_quota()

    def _gemini_quota(self) -> AIQuotaError:
        """Gemini 每把金鑰都在冷卻：全部是今天用完才算 daily；否則等最快恢復的那把"""
        now = time.time()
        cooling = [k for k in self.api_keys if self._key_cooldown.get(k, 0) > now]
        quota = [k for k in cooling if k in self._key_daily]   # 金鑰錯誤的不算
        if quota and all(self._key_daily[k] for k in quota):
            return AIQuotaError("Gemini 今天的免費額度用完了。", daily=True)
        wait = min((self._key_cooldown[k] - now for k in quota if not self._key_daily[k]), default=60)
        return AIQuotaError("Gemini 請求太頻繁（每分鐘次數上限），等一下就會恢復。", wait=wait)

    def _call_gemini_key(self, body: Dict[str, Any], key: str, timeout: int = 120, _retry: bool = True, _busy: int = 0) -> Optional[str]:
        self._throttle("gemini")
        try:
            resp = requests.post(
                self.api_url,
                json=body,
                timeout=timeout,
                # key 放在標頭（Google 建議的方式）：新格式（AQ. 開頭）和舊格式（AIza 開頭）都能用，也不會出現在網址和 log 裡
                headers={"Content-Type": "application/json", "x-goog-api-key": key},
            )
            self._last_call = time.time() * 1000

            if resp.status_code in (401, 403) or (resp.status_code == 400 and "API_KEY" in resp.text.upper()):
                raise _BadGeminiKey(f"Gemini 金鑰錯誤或沒有權限（{resp.status_code}）")

            if resp.status_code == 429:
                # Google 的 429 會寫撞到哪個上限：quotaId 有 PerDay＝今天用完；PerMinute＝每分鐘次數，retryDelay 秒後就好
                daily = "perday" in resp.text.lower()
                m = re.search(r'"retryDelay"\s*:\s*"(\d+)', resp.text)
                wait = float(m.group(1)) if m else 0
                if daily:
                    raise AIQuotaError("Gemini 今天的免費額度用完了。", daily=True)
                # 只重試一次：以前會無限重試，每日額度用完時整個出題會卡住
                if _retry:
                    pause = max(5, min(wait or 15, 30))
                    logger.warning("Gemini 每分鐘次數上限 429，等待 %d 秒後重試一次", pause)
                    time.sleep(pause)
                    return self._call_gemini_key(body, key, timeout, _retry=False)
                raise AIQuotaError("Gemini 請求太頻繁（每分鐘次數上限），等一下就會恢復。", wait=wait)

            if resp.status_code in (500, 502, 503, 504):
                # Google 那邊暫時太忙（503 high demand）：通常幾秒就好，等一下再試，最多再試兩次
                if _busy < 2:
                    wait = (3, 8)[_busy]
                    logger.warning("Gemini 暫時太忙（%d），%d 秒後再試", resp.status_code, wait)
                    time.sleep(wait)
                    return self._call_gemini_key(body, key, timeout, _retry, _busy + 1)
                self.last_error = f"Gemini 太忙（{resp.status_code}）"
                logger.error("Gemini 一直太忙 %d: %s", resp.status_code, resp.text[:300])
                return None

            if resp.status_code != 200:
                self.last_error = f"Gemini 錯誤（{resp.status_code}）"
                logger.error("Gemini API 錯誤 %d: %s", resp.status_code, resp.text[:500])
                return None

            data = resp.json()
            candidates = data.get("candidates", [])
            if not candidates:
                logger.error("Gemini 無 candidates")
                return None
            # 長一點的回覆 Gemini 會拆成好幾段 parts，只拿第一段會被切掉（家長報告實測過）；思考過程（thought）不要
            parts = candidates[0].get("content", {}).get("parts") or []
            text = "".join(p.get("text", "") for p in parts if not p.get("thought"))
            if candidates[0].get("finishReason") not in (None, "STOP"):
                logger.warning("Gemini 沒有正常結束：%s（%d 字）", candidates[0].get("finishReason"), len(text))
            return text or None
        except (AIQuotaError, _BadGeminiKey):
            raise
        except Exception as e:
            self.last_error = f"連不到 Gemini：{e}"
            logger.error("呼叫 Gemini 例外：%s", e)
            return None

    # ── 出題（單題）──────────────────────────────────────────────────────────

    def generate_question(
        self,
        system_prompt: str,
        user_prompt: str,
        subject: str,
        topic: str,
        question_number: int,
        question_type: str,
        response_schema: Optional[Dict] = None,
        prefer: Optional[str] = None,
    ) -> str:
        if not self._ready():
            logger.warning("AI 未設定，使用示範題")
            return self._mock(subject, topic, question_number, question_type)

        result = self._complete(system_prompt, user_prompt, response_schema, max_tokens=4096, temperature=0.7, timeout=120,
                                prefer=prefer)
        if result is None:
            logger.warning("主要和備用 AI 都失敗，單題改用示範題：%s", self.last_error)
            return self._mock(subject, topic, question_number, question_type)
        logger.info("題目產生成功（%s），題號=%d", self.last_provider, question_number)
        return result

    # ── 批次出題 ─────────────────────────────────────────────────────────────

    def generate_batch(
        self,
        system_prompt: str,
        user_prompt: str,
        subject: str,
        topic: str,
        batch_start: int,
        count: int,
        question_type: str,
        batch_schema: Optional[Dict] = None,
        prefer: Optional[str] = None,
    ) -> str:
        if not self._ready():
            return self._mock_batch(subject, topic, batch_start, count, question_type)

        result = self._complete(system_prompt, user_prompt, batch_schema, max_tokens=8192, temperature=0.75, timeout=180,
                                prefer=prefer)
        if result is None:
            # 回空字串：exam_service 會重試、再改逐題出；真的都不行會把 last_error 告訴老師
            logger.warning("主要和備用 AI 都失敗（批次）：%s", self.last_error)
            return ""
        logger.info("批次出題成功（%s）：type=%s count=%d", self.last_provider, question_type, count)
        return result

    # ── 圖片分析 ─────────────────────────────────────────────────────────────

    def solve(self, system_prompt: str, user_prompt: str, schema: Dict) -> Optional[str]:
        """【System 2 解題 Agent】驗算用：用和剛剛出題「不同」的 AI 獨立解題（看不到出題者的答案），
        那個用不了才退回同一個。不影響 last_provider / last_error（那是出題用的紀錄）。"""
        made_by, err = self.last_provider, self.last_error
        # 交叉驗證：Cloudflare 出的題給 Gemini 驗，Gemini 出的題給 Cloudflare 驗（不同的 AI 才抓得到對方的錯）。
        # 另一個用不了（額度用完）才退回同一個。
        # 有老師的付費 AI：一律先用付費的驗算模型（Claude，和出題的 GPT／Llama／Gemini 都不同公司）
        if self._has("atp-verify"):
            prefer = "atp-verify"
        else:
            prefer = "gemini" if made_by == "cloudflare" else "cloudflare" if made_by == "gemini" else None
        # 記下這次驗算是誰驗的、為什麼沒驗成（出題結果和題目上都會顯示，不再「沒驗到也不知道」）
        self.last_solver, self.last_solve_error = None, None
        self.last_provider, self.last_error = None, None
        try:
            out = self._complete(system_prompt, user_prompt, schema, max_tokens=2048, temperature=0.1,
                                 timeout=120, prefer=prefer)
            if out:
                self.last_solver = self.label(self.last_provider)
            else:
                self.last_solve_error = friendly_ai_error(self.last_error) if self.last_error else "AI 沒有回應"
            return out
        except Exception as e:
            logger.warning("驗算失敗：%s", e)
            self.last_solve_error = f"驗算出錯（{type(e).__name__}）"
            return None
        finally:
            self.last_provider, self.last_error = made_by, err

    def ask_only(self, name: str, system_prompt: str, user_prompt: str, schema: Dict) -> Optional[str]:
        """【System 2 第二意見】只問指定的 AI，不退回另一個。
        題組洩題要 Gemini 判斷：Cloudflare 的 Llama 連正常的判讀題也說洩題，分不出來。
        沒設定、額度冷卻中、沒回應都回 None，原因在 last_ask_error。不影響出題的 last_provider / last_error。"""
        made_by, err = self.last_provider, self.last_error
        self.last_ask_error = None
        try:
            # 要 Gemini 判斷：先用免費的 Gemini 金鑰；沒額度、沒設定才用老師付費的 Gemini（同一系列的模型，判斷品質一樣）
            cands = [name] + (["atp-review"] if name == "gemini" else [])
            why = []
            for n in cands:
                if not self._has(n):
                    if n in ATP_ROLE:
                        if atp.key():
                            why.append(f"付費的 Gemini 不能用（{atp.usable(ATP_ROLE[n])}）")
                    else:
                        why.append(f"後端沒有設定 {n}" + ("（GEMINI_API_KEY）" if n == "gemini" else ""))
                    continue
                if self._cooldown.get(n, 0) > time.time():
                    why.append(f"{n} 的額度暫時用完了")
                    continue
                out = self._complete(system_prompt, user_prompt, schema, max_tokens=2048, temperature=0.1,
                                     timeout=120, prefer=n, only=True)
                if out:
                    return out
                why.append(friendly_ai_error(self.last_error) if self.last_error else f"{n} 沒有回應")
            self.last_ask_error = "；".join(why) or f"{name} 沒有回應"
            return None
        except Exception as e:
            logger.warning("%s 判斷失敗：%s", name, e)
            self.last_ask_error = f"{name} 判斷出錯（{type(e).__name__}）"
            return None
        finally:
            self.last_provider, self.last_error = made_by, err

    def analyze_image(self, image_bytes: bytes, mime_type: str) -> str:
        if not self.api_key:
            # Cloudflare 上的 Llama 看不懂圖片，圖片分析仍需要 Gemini
            return "（示範模式）圖片分析需要 Gemini：請在 .env 設定 GEMINI_API_KEY；或改用「文件上傳」「直接輸入」。"
        b64 = base64.b64encode(image_bytes).decode()
        body: Dict[str, Any] = {
            "contents": [{
                "role": "user",
                "parts": [
                    {"text": (
                        "你是一位教學助理。請仔細識別這張圖片中的所有文字內容（包含題目、圖表說明、公式、表格），"
                        "以繁體中文整理成結構化的教材摘要，供後續智能出題使用。"
                        "請保留所有關鍵概念、數據和知識點，若有數學公式請以文字描述。"
                        "直接輸出摘要內容，不需要前言或解釋。"
                    )},
                    {"inline_data": {"mime_type": mime_type, "data": b64}},
                ],
            }],
            "generationConfig": {"maxOutputTokens": 4096, "temperature": 0.2},
        }
        try:
            result = self._call_gemini(body)
        except AIQuotaError as e:
            logger.warning("圖片分析失敗：%s", e)
            return "圖片分析失敗：" + friendly_ai_error(str(e))
        return result or "圖片分析失敗，請確認圖片格式是否支援。"

    # ── AI 修題建議 ───────────────────────────────────────────────────────────

    def suggest_improvement(
        self,
        q_type: str,
        stem: str,
        options: Optional[list],
        answer: str,
        explanation: str,
    ) -> str:
        if not self._ready():
            return "AI 修題功能尚未設定 AI 服務。"
        type_label = {"multiple": "多選題", "fill": "填充題", "calculation": "計算題", "short": "簡答題"}.get(
            q_type or "single", "單選題"
        )
        lines = [
            f"你是一位資深教師兼命題委員，擅長依據台灣 108 課綱設計高品質的評量題目。\n\n"
            f"請針對以下【{type_label}】提供修改建議：\n\n",
            f"【題幹】{stem or '（無）'}\n\n",
        ]
        if options:
            lines.append("【選項】\n" + "\n".join(f"  - {o}" for o in options) + "\n\n")
        if answer:
            lines.append(f"【答案】{answer}\n\n")
        if explanation:
            lines.append(f"【解析】{explanation}\n\n")
        lines.append(
            "請從以下角度逐項分析並給出具體改寫建議（繁體中文，400 字以內）：\n"
            "1. 題幹表達是否清晰、無歧義\n"
        )
        if options:
            lines.append("2. 干擾選項設計是否合理（是否太明顯或太相似）\n")
        lines.append(
            "3. 難度是否適中、是否符合 Bloom 認知層次\n"
            "4. 若有改寫空間，請直接提供改寫後的題幹或選項建議\n"
        )
        prompt = "".join(lines)
        result = self._complete("你是一位資深教師兼命題委員，請用繁體中文回答。", prompt, None,
                                max_tokens=1024, temperature=0.5, timeout=60)
        if not result:
            logger.warning("AI 修題建議失敗：%s", self.last_error)
        return result or friendly_ai_error(self.last_error)

    # ── Mock ─────────────────────────────────────────────────────────────────

    def _mock(self, subject: str, topic: str, num: int, q_type: str) -> str:
        s, t = subject or "", topic or ""
        mocks = {
            "multiple": (
                f'{{"type":"multiple","stem":"根據{s}「{t}」，下列敘述哪些正確？（Mock #{num}）",'
                f'"options":["A. 選項甲","B. 選項乙","C. 選項丙","D. 選項丁","E. 選項戊"],'
                f'"answers":["A","C"],"explanation":"此為未設定 API 金鑰時的多選示範題。"}}'
            ),
            "fill": (
                f'{{"type":"fill","stem":"___（1）是{s}中「{t}」的重要概念，其特性為___（2）。（Mock #{num}）",'
                f'"answers":["填空答案一","填空答案二"],"explanation":"此為填充示範題。"}}'
            ),
            "calculation": (
                f'{{"type":"calculation","stem":"某{s}題目涉及「{t}」，請計算相關數值。（Mock #{num}）",'
                f'"solution_steps":"步驟一：列出已知條件\\n步驟二：套用公式\\n步驟三：計算結果",'
                f'"answer":"42（單位）","explanation":"此為計算示範題。"}}'
            ),
            "short": (
                f'{{"type":"short","stem":"請說明{s}「{t}」的核心概念及其應用。（Mock #{num}）",'
                f'"model_answer":"參考答案：概念定義 + 舉例說明 + 應用場景。",'
                f'"scoring_points":["正確說明核心概念（2分）","舉出適當例子（2分）","說明應用場景（1分）"],'
                f'"explanation":"此為簡答示範題。"}}'
            ),
        }
        return mocks.get(
            q_type,
            f'{{"type":"single","stem":"根據108課綱，下列關於{s}「{t}」的敘述，何者正確？（Mock #{num}）",'
            f'"options":["A. 選項一","B. 選項二","C. 選項三","D. 選項四"],'
            f'"answer":"B","explanation":"此為單選示範題。","_isDemo":true}}',
        )

    def _mock_batch(self, subject: str, topic: str, start: int, count: int, q_type: str) -> str:
        questions = [self._mock(subject, topic, start + i, q_type) for i in range(count)]
        return '{"questions":[' + ",".join(questions) + "]}"
