# ======================================================================
# 檔案：backend-py/tests/test_question_checks.py
# 這是什麼：Question Bank MCP 檢查規則的自動化測試（邊界案例）。每個案例都是 Verification Log 裡真的出現過的錯，
#          或容易誤判的情況。只測程式規則，不呼叫 AI，所以每次都一樣、幾秒跑完。
# 怎麼跑（在 backend-py 資料夾）：python -m unittest discover tests -v
# 對應課程（PPT）：【期末 System 2】邊界案例測試：建立自動化檢查機制與防護欄
# ======================================================================
import unittest
from fractions import Fraction

from mcp_servers.questions import arithmetic_value, check_question, fix_question, mark_duplicates, number_value
from services.validation_service import missing_context, needs_figure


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


class ExplanationResult(unittest.TestCase):
    STEM = "計算 (－3) + (－2) 的值"
    OPTS = ["A. -1", "B. -5", "C. -6", "D. -7"]

    def test_explanation_with_wrong_result_is_blocked(self):
        # Verification Log：老師把答案改成 B（−5），解析還是 AI 原本寫的「記為 −7」
        r = check_question(self.STEM, self.OPTS, "B", "一共向左移動 2+5=7 個單位長，記為 －7。")
        self.assertEqual(failed(r).get("解析的計算結果正確"), "error")

    def test_correct_explanations_pass(self):
        for ex in ["(−3)+(−2)=−(3+2)=−5", "同號相加，3+2=5，所以是 −5", "−3 加 −2 得 −5，不是 −7", "同號數相加，絕對值相加取原符號。"]:
            self.assertNotIn("解析的計算結果正確", failed(check_question(self.STEM, self.OPTS, "B", ex)), ex)


class AutoFix(unittest.TestCase):
    STEM = "計算 (－3) + (－2) 的值"

    def test_wrong_answer_letter_is_fixed(self):
        q, changes, rewrite = fix_question({"type": "choice", "q": self.STEM, "options": ["-1", "-5", "-6", "-7"],
                                            "answer": 3, "accept": [], "explain": "記為 −7"})
        self.assertEqual(q["answer"], 1)
        self.assertTrue(rewrite)  # 答案改了，解析是照錯的答案寫的，要重寫
        self.assertIn("D（-7） → B（-5）", changes[0])

    def test_no_correct_option_replaces_the_marked_one(self):
        q, changes, _ = fix_question({"type": "choice", "q": self.STEM, "options": ["A. －1", "B. 5", "C. －6", "D. －7"],
                                      "answer": 3, "accept": [], "explain": ""})
        self.assertEqual((q["options"][3], q["answer"]), ("D. －5", 3))  # 保留「D.」和全形負號的寫法

    def test_fill_answer_is_fixed(self):
        q, changes, _ = fix_question({"type": "fill", "q": "計算 (－75) + 47 + (－25) 的值", "options": [], "answer": -1,
                                      "accept": ["-3"], "explain": ""})
        self.assertEqual(q["accept"], ["-53"])

    def test_only_explanation_wrong(self):
        q, changes, rewrite = fix_question({"type": "choice", "q": self.STEM, "options": ["-1", "-5", "-6", "-7"],
                                            "answer": 1, "accept": [], "explain": "記為 −7"})
        self.assertEqual((q["answer"], changes, rewrite), (1, [], True))

    def test_concept_questions_are_left_alone(self):
        # 觀念題程式沒把握：不改，交給老師
        orig = {"type": "choice", "q": "下列哪一項是整數加法的特性？", "options": ["交換律", "分配律", "除法", "開根號"],
                "answer": 2, "accept": [], "explain": ""}
        self.assertEqual(fix_question(orig), (orig, [], False))

    def test_correct_question_is_unchanged(self):
        q, changes, rewrite = fix_question({"type": "choice", "q": self.STEM, "options": ["-1", "-5", "-6", "-7"],
                                            "answer": 1, "accept": [], "explain": "(−3)+(−2)=−5"})
        self.assertEqual((changes, rewrite), ([], False))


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


class Answerable(unittest.TestCase):
    """題目要能單獨作答（Verification Log：教師版考卷出現「此糖水溶液中的溶質有多少公克？」，條件只寫在解析；
    出版社試卷約 9% 要看圖，考卷卻不能附圖）"""
    OPTS = ["A. 30公克", "B. 90公克", "C. 120公克", "D. 20公克"]

    def test_dangling_stem_fails(self):
        r = check_question("此糖水溶液中的溶質有多少公克？", self.OPTS, "A", "溶質是糖，30公克")
        self.assertIn("題目能單獨作答", failed(r))

    def test_stem_with_its_own_conditions_passes(self):
        r = check_question("將30公克的白糖倒入90公克的水中完全溶解，這杯糖水中的溶質有多少公克？", self.OPTS, "A", "溶質是糖，30公克")
        self.assertNotIn("題目能單獨作答", failed(r))

    def test_group_item_with_context_passes(self):
        self.assertFalse(missing_context("此糖水溶液中的溶質有多少公克？", "將30公克的白糖倒入90公克的水中完全溶解"))

    def test_figure_reference_fails(self):
        for stem in ["如附圖所示，量筒中液體的體積為何？", "由圖可知，哪一個物體的密度最大？", "下表為甲乙丙三種物質的密度，何者最大？"]:
            self.assertTrue(needs_figure(stem), stem)

    def test_everyday_words_are_not_figures(self):
        for stem in ["下列關於地圖的敘述何者正確？", "下列何者可以表示速度？", "在表面張力的作用下，水滴會呈現什麼形狀？",
                     "由圖書館借來的書應在幾天內歸還？"]:
            self.assertFalse(needs_figure(stem), stem)

    def test_text_table_counts_as_attached(self):
        # 自然、社會的題組提示詞要求用文字表格（｜分欄）附數據：題目自己附了表，寫「下表」不算缺資料
        self.assertFalse(needs_figure("下表為加熱時間與溫度：\n時間(分)｜0｜2｜4\n溫度(°C)｜20｜35｜50\n何時溫度最高？"))


if __name__ == "__main__":
    unittest.main()
