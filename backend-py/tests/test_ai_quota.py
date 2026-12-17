# -*- coding: utf-8 -*-
"""AI 額度：分清楚「今天用完」和「太頻繁（每分鐘次數上限）」，冷卻時間和給老師看的話都不一樣"""
import os as _os
_os.environ["ATP_API_KEY"] = ""   # 測試不可以花老師的錢：清空付費 AI 金鑰（.env 不會蓋掉已經設定的值）
import time
import unittest
from unittest import mock

from services import ai_service
from services.ai_service import AIService, AIQuotaError, friendly_ai_error

PER_DAY = '{"error":{"code":429,"details":[{"violations":[{"quotaId":"GenerateRequestsPerDayPerProjectPerModel-FreeTier"}]}]}}'
PER_MIN = ('{"error":{"code":429,"details":[{"violations":[{"quotaId":"GenerateRequestsPerMinutePerProjectPerModel-FreeTier"}]},'
           '{"@type":"type.googleapis.com/google.rpc.RetryInfo","retryDelay":"37s"}]}}')


def fresh():
    AIService._cooldown.clear(); AIService._cool_kind.clear()
    AIService._key_cooldown.clear(); AIService._key_daily.clear()
    ai = AIService()
    ai.api_keys, ai.api_key, ai.provider, ai.fallback = ["k1"], "k1", "gemini", True
    ai._throttle = lambda name: None
    return ai


def resp429(text):
    r = mock.Mock(status_code=429, text=text)
    r.json.return_value = {}
    return r


class GeminiQuota(unittest.TestCase):
    def test_per_day_is_daily_without_waiting(self):
        ai = fresh()
        with mock.patch("services.ai_service.requests.post", return_value=resp429(PER_DAY)), \
                mock.patch("services.ai_service.time.sleep") as slept:
            with self.assertRaises(AIQuotaError) as c:
                ai._call_gemini({})
        self.assertTrue(c.exception.daily)
        slept.assert_not_called()   # 今天用完了，等 15 秒也沒用
        self.assertGreater(AIService._key_cooldown["k1"], time.time() + 600)

    def test_per_minute_is_rate_with_retry_delay(self):
        ai = fresh()
        with mock.patch("services.ai_service.requests.post", return_value=resp429(PER_MIN)), \
                mock.patch("services.ai_service.time.sleep"):
            with self.assertRaises(AIQuotaError) as c:
                ai._call_gemini({})
        self.assertFalse(c.exception.daily)
        self.assertLessEqual(AIService._key_cooldown["k1"], time.time() + 120)


class ServiceCooldown(unittest.TestCase):
    def _both(self, cf_daily, gm_daily):
        ai = fresh()
        ai._call_worker = mock.Mock(side_effect=AIQuotaError("今天的 Workers AI 免費額度已用完", daily=cf_daily))
        ai._call_gemini = mock.Mock(side_effect=AIQuotaError("Gemini 今天的免費額度用完了。" if gm_daily else "Gemini 請求太頻繁（每分鐘次數上限），等一下就會恢復。", daily=gm_daily, wait=40))
        self.assertIsNone(ai._complete("s", "u", None, 100, 0.5, 10))
        self.assertTrue(ai.exhausted())
        return ai

    def test_both_daily_says_when(self):
        ai = self._both(True, True)
        self.assertEqual(ai.quota_kind(), "daily")
        msg = ai.quota_message(3)
        self.assertIn("今天的 AI 免費額度都用完了", msg)
        self.assertIn("已存 3 題", msg)

    def test_gemini_rate_is_short_and_says_retry_soon(self):
        ai = self._both(True, False)
        self.assertEqual(ai.quota_kind(), "rate")
        self.assertLessEqual(ai.quota_wait(), 41)
        self.assertIn("太頻繁", ai.quota_message())
        self.assertIn("太頻繁", friendly_ai_error(ai.last_error))
        gm = [q for q in ai_service.QUOTA_LOG if q["provider"] == "gemini"][-1]   # 健康檢查頁看得到是哪一種
        self.assertFalse(gm["daily"])

    def test_cloudflare_daily_resets_at_8_taiwan(self):
        self._both(True, True)
        until = AIService._cooldown["cloudflare"]
        self.assertTrue(ai_service.tw_time(until).endswith("08:00"))


if __name__ == "__main__":
    unittest.main()
