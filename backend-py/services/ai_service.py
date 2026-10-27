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


class AIService:
    def __init__(self):
        self.api_key = os.getenv("GEMINI_API_KEY", "")
        self.model = os.getenv("GEMINI_MODEL", "gemini-2.5-flash")
        self.throttle_ms = int(os.getenv("GEMINI_THROTTLE_MS", "7000"))
        self._last_call = 0.0
        self._lock = threading.Lock()
        self.api_url = (
            f"https://generativelanguage.googleapis.com/v1beta/models/"
            f"{self.model}:generateContent?key="
        )
        logger.info("AIService 初始化：model=%s, throttle=%dms", self.model, self.throttle_ms)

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
        if not self.api_key:
            logger.warning("GEMINI_API_KEY 未設定，使用示範題")
            return self._mock(subject, topic, question_number, question_type)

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
        if not self.api_key:
            return self._mock_batch(subject, topic, batch_start, count, question_type)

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
            return "（示範模式）圖片分析功能需要設定 GEMINI_API_KEY。"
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
        if not self.api_key:
            return "AI 修題功能需要設定 GEMINI_API_KEY。"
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
