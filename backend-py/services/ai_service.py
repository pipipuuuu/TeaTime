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
from typing import Optional, Dict, Any

logger = logging.getLogger(__name__)

MOCK_SINGLE = (
    '{{"type":"single","stem":"根據108課綱素養導向，下列關於{subject}「{topic}」的敘述，何者正確？（Mock 示範題 #{num}）",'
    '"options":["A. 選項一（待 AI 產生）","B. 選項二（待 AI 產生）","C. 選項三（待 AI 產生）","D. 選項四（待 AI 產生）"],'
    '"answer":"B","explanation":"此為未設定 API 金鑰時的單選示範題。","_isDemo":true}}'
)


DEFAULT_WORKER_URL = "https://tutor.sapple0403.workers.dev"  # 和 AI 助教共用的 Cloudflare Worker


class AIQuotaError(Exception):
    """Cloudflare Workers AI 今日免費額度用完。"""


class AIService:
    def __init__(self):
        # AI_PROVIDER：cloudflare（預設，和 AI 助教共用，不需要金鑰）或 gemini（需要 GEMINI_API_KEY）
        self.provider = (os.getenv("AI_PROVIDER") or "cloudflare").strip().lower()
        self.worker_url = (os.getenv("WORKER_URL") or DEFAULT_WORKER_URL).rstrip("/")
        self.last_error: Optional[str] = None

        self.api_key = os.getenv("GEMINI_API_KEY", "")
        self.model = os.getenv("GEMINI_MODEL", "gemini-2.5-flash")
        if self.provider == "cloudflare":
            self.throttle_ms = int(os.getenv("WORKER_THROTTLE_MS", "0"))
            # Worker 單次回覆上限約 2048 tokens，一次只出幾題，避免題目被截斷
            self.batch_size = 3
        else:
            self.throttle_ms = int(os.getenv("GEMINI_THROTTLE_MS", "7000"))
            self.batch_size = 10
        self._last_call = 0.0
        self._lock = threading.Lock()
        self.api_url = (
            f"https://generativelanguage.googleapis.com/v1beta/models/"
            f"{self.model}:generateContent?key="
        )
        logger.info("AIService 初始化：provider=%s, throttle=%dms", self.provider, self.throttle_ms)

    def _ready(self) -> bool:
        return bool(self.worker_url) if self.provider == "cloudflare" else bool(self.api_key)

    # ── Cloudflare Worker（和 AI 助教同一個）────────────────────────────────

    def _call_worker(
        self, system: str, user: str, schema: Optional[Dict] = None, max_tokens: int = 2048, timeout: int = 120
    ) -> Optional[str]:
        self._throttle()
        payload: Dict[str, Any] = {
            "system": system,
            "messages": [{"role": "user", "content": user}],
            "maxTokens": max_tokens,
        }
        if schema:
            payload["schema"] = schema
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
                raise AIQuotaError(msg)
            if resp.status_code != 200 or "result" not in data:
                self.last_error = data.get("error") or f"AI 服務錯誤（{resp.status_code}）"
                logger.error("Worker 錯誤 %d: %s", resp.status_code, str(data)[:500])
                return None
            result = data["result"]
            return result if isinstance(result, str) else json.dumps(result, ensure_ascii=False)
        except AIQuotaError:
            raise
        except Exception as e:
            self.last_error = f"連不到 AI 服務：{e}"
            logger.error("呼叫 Worker 例外：%s", e)
            return None

    # ── 節流 ─────────────────────────────────────────────────────────────────

    def _throttle(self):
        if self.throttle_ms <= 0:
            return
        with self._lock:
            now = time.time() * 1000
            wait = self.throttle_ms - (now - self._last_call)
            if wait > 0:
                logger.info("節流等待 %.0fms", wait)
                time.sleep(wait / 1000)
            self._last_call = time.time() * 1000

    # ── 核心呼叫 ─────────────────────────────────────────────────────────────

    def _call_gemini(self, body: Dict[str, Any], timeout: int = 120) -> Optional[str]:
        if not self.api_key:
            return None
        self._throttle()
        try:
            resp = requests.post(
                self.api_url + self.api_key,
                json=body,
                timeout=timeout,
                headers={"Content-Type": "application/json"},
            )
            self._last_call = time.time() * 1000

            if resp.status_code == 429:
                logger.warning("rate limit 429，等待 15 秒後重試")
                time.sleep(15)
                return self._call_gemini(body, timeout)

            if resp.status_code != 200:
                logger.error("Gemini API 錯誤 %d: %s", resp.status_code, resp.text[:500])
                return None

            data = resp.json()
            candidates = data.get("candidates", [])
            if not candidates:
                logger.error("Gemini 無 candidates")
                return None
            return candidates[0]["content"]["parts"][0]["text"]
        except Exception as e:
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
    ) -> str:
        if not self._ready():
            logger.warning("AI 未設定，使用示範題")
            return self._mock(subject, topic, question_number, question_type)

        if self.provider == "cloudflare":
            try:
                result = self._call_worker(system_prompt, user_prompt, response_schema, max_tokens=2048)
            except AIQuotaError as e:
                self.last_error = str(e)
                logger.warning("Workers AI 額度用完，單題改用 mock：%s", e)
                return self._mock(subject, topic, question_number, question_type)
            if result is None:
                return self._mock(subject, topic, question_number, question_type)
            logger.info("題目產生成功，題號=%d", question_number)
            return result

        body: Dict[str, Any] = {
            "system_instruction": {"parts": [{"text": system_prompt}]},
            "contents": [{"role": "user", "parts": [{"text": user_prompt}]}],
            "generationConfig": {
                "maxOutputTokens": 4096,
                "temperature": 0.7,
                "topP": 0.95,
            },
        }
        if response_schema:
            body["generationConfig"]["responseMimeType"] = "application/json"
            body["generationConfig"]["responseSchema"] = response_schema

        result = self._call_gemini(body)
        if result is None:
            return self._mock(subject, topic, question_number, question_type)
        logger.info("題目產生成功，題號=%d", question_number)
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
    ) -> str:
        if not self._ready():
            return self._mock_batch(subject, topic, batch_start, count, question_type)

        if self.provider == "cloudflare":
            try:
                result = self._call_worker(system_prompt, user_prompt, batch_schema, max_tokens=2048, timeout=180)
            except AIQuotaError as e:
                self.last_error = str(e)
                logger.warning("Workers AI 額度用完，批次改用 mock：%s", e)
                return self._mock_batch(subject, topic, batch_start, count, question_type)
            if result is None:
                return ""
            logger.info("批次出題成功：type=%s count=%d", question_type, count)
            return result

        body: Dict[str, Any] = {
            "system_instruction": {"parts": [{"text": system_prompt}]},
            "contents": [{"role": "user", "parts": [{"text": user_prompt}]}],
            "generationConfig": {
                "maxOutputTokens": 8192,
                "temperature": 0.75,
                "topP": 0.95,
            },
        }
        if batch_schema:
            body["generationConfig"]["responseMimeType"] = "application/json"
            body["generationConfig"]["responseSchema"] = batch_schema

        result = self._call_gemini(body, timeout=180)
        if result is None:
            return self._mock_batch(subject, topic, batch_start, count, question_type)
        logger.info("批次出題成功：type=%s count=%d", question_type, count)
        return result

    # ── 圖片分析 ─────────────────────────────────────────────────────────────

    def analyze_image(self, image_bytes: bytes, mime_type: str) -> str:
        if not self.api_key:
            # Cloudflare 上的 Llama 看不懂圖片，圖片分析仍需要 Gemini
            return "（示範模式）圖片分析需要 Gemini：請在 .env 設定 GEMINI_API_KEY；或改用「文件上傳」「直接輸入」。"
        self._throttle()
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
        result = self._call_gemini(body)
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
        if self.provider == "cloudflare":
            try:
                result = self._call_worker("你是一位資深教師兼命題委員，請用繁體中文回答。", prompt, None, max_tokens=1024, timeout=60)
            except AIQuotaError as e:
                return str(e)
            return result or "AI 修題建議暫時無法使用，請稍後再試。"
        body: Dict[str, Any] = {
            "contents": [{"role": "user", "parts": [{"text": prompt}]}],
            "generationConfig": {"maxOutputTokens": 1024, "temperature": 0.5},
        }
        result = self._call_gemini(body, timeout=60)
        return result or "AI 修題建議暫時無法使用，請稍後再試。"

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
