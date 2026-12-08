# ======================================================================
# 檔案：backend-py/tests/test_question_checks.py
# 這是什麼：Question Bank MCP 檢查規則的自動化測試（邊界案例）。每個案例都是 Verification Log 裡真的出現過的錯，
#          或容易誤判的情況。只測程式規則，不呼叫 AI，所以每次都一樣、幾秒跑完。
# 怎麼跑（在 backend-py 資料夾）：python -m unittest discover tests -v
# 對應課程（PPT）：【期末 System 2】邊界案例測試：建立自動化檢查機制與防護欄
# ======================================================================
import unittest
from fractions import Fraction

from mcp_servers.questions import arithmetic_value, check_question, mark_duplicates, number_value


def failed(result):
    """沒通過的規則名稱（error 和 warning）"""
    return {c["rule"]: c["level"] for c in result["checks"] if c["level"] != "ok"}


class ArithmeticValue(unittest.TestCase):
    def test_signed_integers(self):
        self.assertEqual(arithmetic_value("計算 (－3) + (－2) 的值，結果為多少？"), -5)
        self.assertEqual(arithmetic_value("計算 (−23) − 18 的值"), -41)  # U+2212 減號

    def test_order_of_operations_and_brackets(self):
        self.assertEqual(arithmetic_value("計算 12 ÷ (－4) × 3 的值"), -9)
        self.assertEqual(arithmetic_value("計算 [(-2)+5] × (-3) 的值"), -9)

    def test_fractions_are_exact(self):
        self.assertEqual(arithmetic_value("1/2 + 1/3 等於多少"), Fraction(5, 6))

    def test_skips_what_it_cannot_judge(self):
        # 不是計算題、含未知數、只有座標、除以 0：都不判（回傳 None），寧可不檢查也不要誤判
        for stem in ["下列哪一項是整數加法的特性？", "解 2x + 3 = 7，x 等於多少？",
                     "數線上有 A(－5) 和 B(3) 兩點，距離為多少？", "計算 5 ÷ 0 的值"]:
            self.assertIsNone(arithmetic_value(stem), stem)

    def test_number_value(self):
        self.assertEqual(number_value("B. -5"), -5)
        self.assertEqual(number_value("x=3"), 3)
        self.assertEqual(number_value("3/4"), Fraction(3, 4))
        self.assertIsNone(number_value("C. 加法交換律"))


class ChoiceQuestions(unittest.TestCase):
    OPTS = ["A. -1", "B. -5", "C. -7", "D. -6"]
    STEM = "計算 (－3) + (－2) 的值，結果為多少？"

    def test_wrong_answer_letter_is_blocked(self):
        # Verification Log：下課自動出題把 (−3)+(−2) 的答案標成 C（−7）
        r = check_question(self.STEM, self.OPTS, "C")
        self.assertFalse(r["valid"])
        self.assertEqual(failed(r).get("計算題答案正確"), "error")
        detail = next(c["detail"] for c in r["checks"] if c["rule"] == "計算題答案正確")
        self.assertIn("正確的是 B", detail)

    def test_correct_answer_passes(self):
        self.assertTrue(check_question(self.STEM, self.OPTS, "B")["valid"])

    def test_no_correct_option(self):
        r = check_question(self.STEM, ["A. -1", "B. 5", "C. -7", "D. -6"], "A")
        detail = next(c["detail"] for c in r["checks"] if c["rule"] == "計算題答案正確")
        self.assertIn("四個選項都不是正確答案", detail)

    def test_explanation_lists_other_options_as_correct(self):
        # 下課出題第 1 題：A「加法交換律和結合律」和 D「交換律和結合律」，解析把兩個都說成對的
        r = check_question("下列哪一項是整數的加法運算的特性？",
                           ["A. 加法交換律和結合律", "B. 加法交換律", "C. 加法結合律", "D. 交換律和結合律"], "A",
                           "整數的加法運算具有加法交換律和結合律。")
        self.assertFalse(r["valid"])
        self.assertIn("解析沒有肯定未標示的選項", failed(r))

    def test_stem_numbers_are_not_mistaken_for_answers(self):
        # 解析提到題目裡的數字（−3、−2）不代表那是答案
        r = check_question(self.STEM, ["A. -3", "B. -5", "C. -2", "D. 1"], "B", "(−3)+(−2) 同號相加得 −5。")
        self.assertTrue(r["valid"], failed(r))

    def test_expression_options_are_compared_by_value(self):
        # 實測誤判：選項「3+2」是答案「−(3+2)」字串的一部分，不能因此說解析也肯定了它
        r = check_question("下列各式中，何者相等於 (－3)＋(－2)？", ["A. －(3＋2)", "B. 3－2", "C. 3＋2", "D. －3＋2"], "A",
                           "(－3)＋(－2) ＝ －(3＋2) ＝ －5，不是 3＋2。")
        self.assertTrue(r["valid"], failed(r))
        r = check_question("數線上 A(2)、B(－5) 的距離可以寫成？", ["A. ｜2－(－5)｜", "B. 2－5", "C. 2－(－5)", "D. －3"], "A",
                           "距離 ＝ ｜2－(－5)｜ ＝ 7。")
        self.assertNotIn("解析沒有肯定未標示的選項", failed(r))

    def test_expression_options_with_the_same_value(self):
        # 兩個選項值一樣（−5 和 −(3+2)）＝答案不只一個
        r = check_question("計算 (－3)＋(－2) 的值", ["A. －5", "B. －(3＋2)", "C. 5", "D. 1"], "A")
        self.assertEqual(failed(r).get("沒有和答案等值的其他選項"), "error")

    def test_expression_option_answer_checked_by_value(self):
        r = check_question("下列何者等於 (－3)＋(－2)？", ["A. 3＋2", "B. －(3＋2)", "C. 3－2", "D. 2－3"], "A")
        self.assertEqual(failed(r).get("計算題答案正確"), "error")

    def test_duplicate_options(self):
        self.assertIn("選項不重複", failed(check_question("1+1 等於多少？", ["A. 2", "B. 2", "C. 3", "D. 4"], "A")))

    def test_answer_must_exist(self):
        self.assertIn("答案是存在的選項", failed(check_question("1+1 等於多少？", ["A. 2", "B. 3"], "D")))


class FillQuestions(unittest.TestCase):
    STEM = "計算 (－75) + 47 + (－25) 的值，等於多少？"

    def test_correct(self):
        self.assertTrue(check_question(self.STEM, [], "", q_type="fill", accept=["-53"])["valid"])

    def test_wrong(self):
        self.assertIn("計算題答案正確", failed(check_question(self.STEM, [], "", q_type="fill", accept=["-3"])))

    def test_missing_accept(self):
        self.assertIn("填充題有可接受的答案", failed(check_question(self.STEM, [], "", q_type="fill", accept=[])))


class Duplicates(unittest.TestCase):
    def test_same_question_twice(self):
        qs = [{"stem": s, "validation": {"valid": True, "checks": []}}
              for s in ["計算 (－3) + (－2) 的值", "計算 (－3) + (－2) 的值是多少", "計算 (－23) － 18 的值"]]
        mark_duplicates(qs)
        self.assertEqual([q["validation"]["valid"] for q in qs], [True, False, True])

    def test_same_template_different_numbers_is_not_duplicate(self):
        # 實測誤判：一整份計算題格式都一樣，只比文字相似度會把第 2 題以後全當成重複（老師按驗證得到 0 題通過）
        stems = ["計算 (－3) + (－2) 的值，結果為多少？", "計算 (－7) + 15 的值，結果為多少？",
                 "計算 (－23) - 18 的值，結果為多少？", "計算 (－75) + 47 + (－25) 的值，結果為多少？"]
        qs = [{"stem": s, "validation": {"valid": True, "checks": []}} for s in stems]
        mark_duplicates(qs)
        self.assertTrue(all(q["validation"]["valid"] for q in qs))

    def test_same_numbers_different_wording_is_duplicate(self):
        qs = [{"stem": s, "validation": {"valid": True, "checks": []}}
              for s in ["計算 (－3) + (－2) 的值", "(－3) 加上 (－2) 等於多少？"]]
        mark_duplicates(qs)
        self.assertFalse(qs[1]["validation"]["valid"])

    def test_text_questions_still_use_similarity(self):
        qs = [{"stem": s, "validation": {"valid": True, "checks": []}}
              for s in ["下列哪一項是整數加法的特性？", "下列哪一項是整數加法的特性呢？", "數線上兩點的距離怎麼算？"]]
        mark_duplicates(qs)
        self.assertEqual([q["validation"]["valid"] for q in qs], [True, False, True])


if __name__ == "__main__":
    unittest.main()
