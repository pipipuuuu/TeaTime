# ======================================================================
# 檔案：backend-py/tests/test_atp.py
# 老師的付費 AI（services/atp.py）：全部用假的回覆測，不會真的呼叫付費 API、不花錢。
# 怎麼跑（在 backend-py 資料夾）：python -m unittest tests.test_atp -v
# ======================================================================
import os as _os
_os.environ["ATP_API_KEY"] = ""   # 測試不可以花老師的錢：清空付費 AI 金鑰（.env 不會蓋掉已經設定的值）
import json
import os
import unittest
from unittest import mock

from services import atp
from services.ai_service import AIService


class FakeResp:
    def __init__(self, status=200, body=None, headers=None):
        self.status_code, self._body, self.headers = status, body or {}, headers or {}
        self.text = json.dumps(self._body, ensure_ascii=False)

    def json(self):
        return self._body


def ok_body(content='{"answer":"B"}', pt=1000, ct=500, tool_calls=None):
    return {"choices": [{"message": {"content": content, "tool_calls": tool_calls}}],
            "usage": {"prompt_tokens": pt, "completion_tokens": ct}}


def claude_body(text='{"answer":"B"}', pt=1000, ct=500):
    return {"content": [{"type": "text", "text": text}], "usage": {"input_tokens": pt, "output_tokens": ct}}


def gemini_body(text='{"r":2}', pt=1000, ct=500, think=0):
    return {"candidates": [{"content": {"parts": [{"text": text}]}}],
            "usageMetadata": {"promptTokenCount": pt, "candidatesTokenCount": ct, "thoughtsTokenCount": think}}


ENV = {"ATP_API_KEY": "atp-test", "ATP_DAILY_USD": "1", "AI_PROVIDER": "cloudflare"}


class AtpBase(unittest.TestCase):
    def setUp(self):
        self.env = mock.patch.dict(os.environ, ENV)
        self.env.start()
        for k in ("ATP_MODEL", "ATP_VERIFY_MODEL", "ATP_REVIEW_MODEL", "ATP_AGENT_MODEL", "ATP_FIRST", "ATP_REASONING"):
            os.environ.pop(k, None)
        atp._blocked.clear()
        atp._no_effort.clear()
        atp._no_format.clear()
        # 別的測試（test_ai_quota、出題測試）把「額度用完」記在所有 AIService 共用的冷卻表：這裡當作還有額度，
        # 不然一起跑全部測試時，退回免費 AI 的測試會因為免費的在冷卻中而失敗（單獨跑卻會過）
        for table in (AIService._cooldown, AIService._cool_kind):
            cool = mock.patch.dict(table, {}, clear=True)
            cool.start()
            self.addCleanup(cool.stop)
        self.spent = 0.0
        # 用量不寫進真的資料庫：記在這個測試裡
        self.p1 = mock.patch.object(atp, "_record", side_effect=lambda m, r, pt, ct, usd: setattr(self, "spent", self.spent + usd))
        self.p2 = mock.patch.object(atp, "spent_today", side_effect=lambda fresh=False: self.spent)
        self.p1.start()
        self.p2.start()

    def tearDown(self):
        mock.patch.stopall()
        self.env.stop()


class Rules(AtpBase):
    def test_payload_stream_false_and_no_thinking(self):
        with mock.patch("services.atp.requests.post", return_value=FakeResp(body=ok_body())) as post:
            out = atp.chat("gen", [{"role": "user", "content": "hi"}], max_tokens=300, json_mode=True)
        body = post.call_args.kwargs["json"]
        self.assertIs(body["stream"], False)              # atptoken 預設 true，一定要送 false
        self.assertEqual(body["reasoning_effort"], "low")  # 思考也算錢
        self.assertEqual(body["model"], "gpt-6-luna")
        self.assertEqual(body["max_completion_tokens"], 300)
        self.assertNotIn("response_format", body)   # 實測開 JSON 模式平台多塞 4,400 個輸入 token
        self.assertNotIn("temperature", atp._request("anthropic", "claude-haiku-5-5", [{"role": "user", "content": "x"}],
                                                       10, 0.5, False, None)[1])   # Haiku 5.5 不收 temperature
        self.assertAlmostEqual(out["usd"], (1000 * 0.10 + 500 * 0.50) / 1e6)

    def test_china_model_never_called(self):
        os.environ["ATP_MODEL"] = "qwen-3-7-flash"
        with mock.patch("services.atp.requests.post") as post:
            with self.assertRaises(atp.AtpError) as e:
                atp.chat("gen", [{"role": "user", "content": "hi"}])
        post.assert_not_called()
        self.assertIn("中國大陸", str(e.exception))
        for m in ("deepseek-v4-flash", "glm-5-3-flash", "kimi-k3", "minimax-m3"):
            self.assertIn("中國大陸", atp.model_problem(m))

    def test_expensive_model_not_in_whitelist(self):
        os.environ["ATP_VERIFY_MODEL"] = "claude-fable-5"
        self.assertIn("白名單", atp.usable("verify"))

    def test_cost(self):
        self.assertAlmostEqual(atp.cost("claude-haiku-5-5", 50_000, 0), 0.005)
        self.assertAlmostEqual(atp.cost("claude-haiku-5-5", 200_000, 0), 0.10)   # 超過 10 萬 token：整次 5 倍
        self.assertAlmostEqual(atp.cost("gemini-3-5-flash-lite", 0, 1_000_000), 2.50)

    def test_daily_cap(self):
        os.environ["ATP_DAILY_USD"] = "0.0005"
        with mock.patch("services.atp.requests.post", return_value=FakeResp(body=ok_body())):
            atp.chat("gen", [{"role": "user", "content": "hi"}])   # 花 $0.00035
            atp.chat("gen", [{"role": "user", "content": "hi"}])   # 累計 $0.0007，超過
        self.assertIn("上限", atp.usable("gen"))
        with mock.patch("services.atp.requests.post") as post:
            with self.assertRaises(atp.AtpError) as e:
                atp.chat("gen", [{"role": "user", "content": "hi"}])
        post.assert_not_called()
        self.assertEqual(e.exception.kind, "budget")

    def test_402_stops_without_retry(self):
        with mock.patch("services.atp.requests.post", return_value=FakeResp(402, {"error": "insufficient_quota"})) as post:
            with self.assertRaises(atp.AtpError) as e:
                atp.chat("gen", [{"role": "user", "content": "hi"}])
        self.assertEqual(post.call_count, 1)
        self.assertEqual(e.exception.kind, "credit")
        self.assertIn("點數用完", atp.usable("verify"))   # 整把金鑰都先不用

    def test_403_blocks_only_that_model(self):
        with mock.patch("services.atp.requests.post", return_value=FakeResp(403, {"error": "model not allowed"})):
            with self.assertRaises(atp.AtpError):
                atp.chat("verify", [{"role": "user", "content": "hi"}])
        self.assertIn("沒有開通", atp.usable("verify"))
        self.assertIsNone(atp.usable("gen"))

    def test_model_rejects_reasoning_param(self):
        replies = [FakeResp(400, {"error": "unsupported parameter: reasoning_effort"}), FakeResp(body=ok_body())]
        with mock.patch("services.atp.requests.post", side_effect=replies) as post:
            atp.chat("gen", [{"role": "user", "content": "hi"}])
        self.assertNotIn("reasoning_effort", post.call_args.kwargs["json"])
        self.assertIn("gpt-6-luna", atp._no_effort)

    def test_each_model_uses_its_own_endpoint(self):
        # atptoken 實測（12/17）：claude 在 /v1/chat/completions 回 422，要走 /v1/messages；gemini 要走 generateContent
        msgs = [{"role": "system", "content": "SYS"}, {"role": "user", "content": "hi"}]
        with mock.patch("services.atp.requests.post", return_value=FakeResp(body=claude_body())) as post:
            out = atp.chat("verify", msgs, max_tokens=50)
        url, body = post.call_args.args[0], post.call_args.kwargs["json"]
        self.assertTrue(url.endswith("/v1/messages"))
        self.assertEqual((body["system"], body["stream"], body["messages"]), ("SYS", False, [{"role": "user", "content": "hi"}]))
        self.assertNotIn("thinking", body)
        self.assertEqual(out["content"], '{"answer":"B"}')
        with mock.patch("services.atp.requests.post", return_value=FakeResp(body=gemini_body(think=100))) as post:
            out = atp.chat("review", msgs, max_tokens=50, json_mode=True)
        url, body = post.call_args.args[0], post.call_args.kwargs["json"]
        self.assertTrue(url.endswith("/v1/models/gemini-3-5-flash-lite:generateContent"))
        self.assertEqual(body["generationConfig"]["thinkingConfig"], {"thinkingBudget": 0})
        self.assertEqual(body["systemInstruction"], {"parts": [{"text": "SYS"}]})
        self.assertEqual(out["completion_tokens"], 600)   # 思考的 token 也算錢

    def test_status_never_calls_api(self):
        with mock.patch("services.atp.requests.post") as post:
            st = atp.status()
        post.assert_not_called()
        self.assertTrue(st["configured"])


class Routing(AtpBase):
    def test_no_key_means_old_behaviour(self):
        os.environ["ATP_API_KEY"] = ""
        ai = AIService()
        self.assertEqual(ai.provider, "cloudflare")
        self.assertNotIn("atp", ai._order())

    def test_paid_first_then_free(self):
        ai = AIService()
        self.assertEqual(ai.provider, "atp")
        self.assertEqual(ai._order()[:2], ["atp", "cloudflare"])

    def test_verify_uses_other_company(self):
        ai = AIService()
        ai.last_provider = "atp"
        with mock.patch("services.atp.requests.post", return_value=FakeResp(body=claude_body('{"results":[]}'))) as post:
            ai.solve("sys", "user", {"type": "object", "properties": {"results": {"type": "array"}}})
        self.assertEqual(post.call_args.kwargs["json"]["model"], "claude-haiku-5-5")
        self.assertTrue(post.call_args.args[0].endswith("/messages"))
        self.assertEqual(ai.last_solver, "claude-haiku-5-5（付費）")
        self.assertEqual(ai.last_provider, "atp")   # 不影響出題的紀錄

    def test_falls_back_to_free_when_cap_reached(self):
        self.spent = 5.0
        ai = AIService()
        with mock.patch.object(AIService, "_call_worker", return_value='{"ok":1}') as worker, \
                mock.patch("services.atp.requests.post") as post:
            out = ai._complete("sys", "user", None, 100, 0.3, 30)
        post.assert_not_called()
        worker.assert_called_once()
        self.assertEqual((out, ai.last_provider), ('{"ok":1}', "cloudflare"))

    def test_402_falls_back_to_free(self):
        ai = AIService()
        with mock.patch.object(AIService, "_call_worker", return_value='{"ok":1}'), \
                mock.patch("services.atp.requests.post", return_value=FakeResp(402, {"error": "x"})):
            out = ai._complete("sys", "user", None, 100, 0.3, 30)
        self.assertEqual(ai.last_provider, "cloudflare")
        self.assertEqual(out, '{"ok":1}')

    def test_gemini_review_free_key_first(self):
        os.environ["GEMINI_API_KEY"] = "free-key"
        ai = AIService()
        with mock.patch.object(AIService, "_call_gemini", return_value='{"r":1}') as free, \
                mock.patch("services.atp.requests.post") as post:
            out = ai.ask_only("gemini", "sys", "user", {"type": "object"})
        free.assert_called_once()
        post.assert_not_called()
        self.assertEqual(out, '{"r":1}')

    def test_gemini_review_paid_when_free_is_out(self):
        os.environ["GEMINI_API_KEY"] = ""
        ai = AIService()
        with mock.patch("services.atp.requests.post", return_value=FakeResp(body=gemini_body())) as post:
            out = ai.ask_only("gemini", "sys", "user", {"type": "object"})
        self.assertIn("gemini-3-5-flash-lite", post.call_args.args[0])
        self.assertEqual(json.loads(out), {"r": 2})

    def test_agent_uses_paid_first_and_parses_tool_calls(self):
        from agent import llm
        names = [n for n, _ in llm._providers()]
        self.assertTrue(names[0].startswith("老師的付費 AI"))
        call = [{"id": "c1", "type": "function", "function": {"name": "records.list", "arguments": '{"a":1}'}}]
        with mock.patch("services.atp.requests.post", return_value=FakeResp(body=ok_body("", tool_calls=call))) as post:
            reply = llm._chat_atp([{"role": "user", "content": "hi"}], [{"type": "function", "function": {"name": "x"}}])
        self.assertIs(post.call_args.kwargs["json"]["stream"], False)
        self.assertEqual((reply.tool_calls[0].name, reply.tool_calls[0].arguments), ("records.list", {"a": 1}))

    def test_content_as_list_of_parts(self):
        """12/18 線上出題全部「系統發生問題」：付費 AI 的 content 回成分段列表（思考＋文字）時，
        程式把它當字串 .strip() 就當掉，也沒有改用免費的。現在只取文字段，思考的內容不要"""
        parts = [{"type": "reasoning", "text": "先想一下"}, {"type": "text", "text": '{"answer":"B"}'}]
        ai = AIService()
        with mock.patch("services.atp.requests.post", return_value=FakeResp(body=ok_body(parts))):
            out = ai._complete("sys", "user", {"type": "object"}, 100, 0.3, 30)
        self.assertEqual(json.loads(out), {"answer": "B"})
        self.assertEqual(ai.last_provider, "atp")
        from agent import llm
        with mock.patch("services.atp.requests.post", return_value=FakeResp(body=ok_body(parts))):
            self.assertEqual(llm._chat_atp([{"role": "user", "content": "hi"}], []).content, '{"answer":"B"}')

    def test_unexpected_paid_response_falls_back_to_free(self):
        """付費 AI 回了看不懂的東西、或程式意外出錯：改用免費的，不可以讓整份出題當掉"""
        ai = AIService()
        for resp in (FakeResp(body=["not", "a", "dict"]), FakeResp(body={"choices": ["x"]})):
            with mock.patch.object(AIService, "_call_worker", return_value='{"ok":1}'), \
                    mock.patch("services.atp.requests.post", return_value=resp):
                out = ai._complete("sys", "user", None, 100, 0.3, 30)
            self.assertEqual((out, ai.last_provider), ('{"ok":1}', "cloudflare"))
        with mock.patch.object(AIService, "_call_worker", return_value='{"ok":1}'), \
                mock.patch("services.atp.chat", side_effect=KeyError("boom")):
            out = ai._complete("sys", "user", None, 100, 0.3, 30)
        self.assertEqual((out, ai.last_provider), ('{"ok":1}', "cloudflare"))


class PostgresDecimal(unittest.TestCase):
    """線上 PostgreSQL 的 SUM 回傳 Decimal（本機 SQLite 回 int，測不到）：12/18 線上每一次出題都 TypeError"""
    def test_decimal_sum_is_float(self):
        from decimal import Decimal
        fake = mock.MagicMock()
        fake.query.return_value.filter.return_value.scalar.return_value = Decimal("350")
        with mock.patch("database.SessionLocal", return_value=fake):
            atp._spent_cache = ("", 0.0, 0.0)
            usd = atp.spent_today(fresh=True)
            self.assertIsInstance(usd, float)
        atp._spent_cache = (atp.today(), Decimal("0.00035"), 0.0)
        with mock.patch("database.SessionLocal", return_value=fake):
            atp._record("gpt-6-luna", "unittest", 1, 1, 0.0001)   # Decimal + float 不可以出錯
        self.assertIsInstance(atp._spent_cache[1], float)
        atp._spent_cache = ("", 0.0, 0.0)


class Ledger(unittest.TestCase):
    """用量真的寫進資料庫、每日上限照資料庫算（本機 SQLite；測完刪掉）"""
    def test_record_and_sum(self):
        from database import Base, SessionLocal, engine
        from models import AiUsageEntity
        Base.metadata.create_all(bind=engine)
        atp._spent_cache = ("", 0.0, 0.0)
        before = atp.spent_today(fresh=True)
        atp._record("gpt-6-luna", "unittest", 1000, 500, 0.00035)
        try:
            self.assertAlmostEqual(atp.spent_today(fresh=True) - before, 0.00035, places=6)
        finally:
            db = SessionLocal()
            db.query(AiUsageEntity).filter(AiUsageEntity.role == "unittest").delete()
            db.commit()
            db.close()
            atp._spent_cache = ("", 0.0, 0.0)


if __name__ == "__main__":
    unittest.main()
