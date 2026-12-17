"""數學科智能出題的程式驗算（services/math_check.py）。題目都是 12/17 實測出錯的題目，和不可以誤擋的正常題目。"""
import os as _os
_os.environ["ATP_API_KEY"] = ""   # 測試不可以花老師的錢：清空付費 AI 金鑰（.env 不會蓋掉已經設定的值）
import unittest
from fractions import Fraction

from services import math_check as mc


class MathCheck(unittest.TestCase):
    def test_answer_not_in_options(self):
        stem = "若方程式 3(x－2)－5(2x＋1)＝14 的解為 x＝a，則 a 之值為何？"
        self.assertEqual(mc.equation_answer(stem), ("a", Fraction(-25, 7), False))
        why = mc.check("single", stem, ["A. －3", "B. －2", "C. 2", "D. 3"], "A")
        self.assertIn("四個選項都不對", why)

    def test_wrong_letter(self):
        why = mc.check("single", "計算算式 48－3×[ 5－2×( 7－11 ) ] 的值為何？", ["A. －15", "B. 9", "C. 57", "D. 75"], "C")
        self.assertIn("應該選 B", why)

    def test_correct_passes(self):
        self.assertIsNone(mc.check("fill", "已知一元一次方程式 3(x－2)－2(2x＋1)＝5，若將括號展開並利用移項法則化簡後，"
                                           "可求得此方程式的解為 x＝___。", [], ["-13"]))
        self.assertIsNone(mc.check("fill", "計算式 ｜－15｜＋(－8)－|－3|×2 的值為 ___。", [], ["1"]))
        self.assertIsNone(mc.check("single", "若方程式 2x＋3＝－7 的解為 x＝a，則 a 之值為何？",
                                   ["A. －5", "B. －2", "C. 2", "D. 5"], "A"))

    def test_self_correcting_explanation(self):
        why = mc.check("single", "下列何者正確？", ["A. 1", "B. 2", "C. 3", "D. 4"], "A",
                       "展開得 x＝－25/7。重新檢查題目與計算過程：為了符合選項中的整數設計…")
        self.assertIn("在改題目", why)

    def test_broken_fraction(self):
        self.assertIn("分數寫壞了", mc.check("fill", "已知一元一次方程式 － 3 4 x＝12，則 x 之值為 ___。", [], ["-16"]))
        self.assertIsNone(mc.broken_fraction("已知 －3/4 x＝12，則 x＝___。"))
        self.assertIsNone(mc.broken_fraction("小明 3 月 4 日買了 2 枝筆"))

    def test_simplified_form_in_stem(self):
        why = mc.check("fill", "已知方程式 5x－8＝2x＋7，化簡後可得 3x＝15，則此方程式的解為 x＝___。", [], ["5"])
        self.assertIn("化簡後的式子", why)

    def test_not_judged(self):
        # 有其他未知數（參數 a）：問的是 a，不是 x 的解，不判斷
        self.assertIsNone(mc.check("fill", "若 x＝3 是方程式 2x＋a＝11 的解，則 a＝___。", [], ["5"]))
        # 問的不是解（移項後的式子）：不判斷
        self.assertIsNone(mc.check("single", "已知方程式 7x－4＝3x＋16，下列移項何者正確？",
                                   ["A. 7x＋3x＝16＋4", "B. 7x－3x＝16－4", "C. 7x－3x＝16＋4", "D. 7x＋3x＝16－4"], "C"))
        # 解出 x 之後再問別的式子：不判斷
        self.assertIsNone(mc.check("single", "若 2x＋3＝7，則 3x＋1 之值為何？", ["A. 2", "B. 7", "C. 5", "D. 9"], "B"))
        # 文字題、觀念題
        self.assertIsNone(mc.check("single", "下列哪一個選項是線對稱圖形的特性？",
                                   ["A. 對稱角不相等", "B. 對稱線段不相等", "C. 對稱角相等、對稱線段相等", "D. 對稱軸不通過中心"], "C"))

    def test_word_problem_with_fraction_not_judged(self):
        # 12/17 本機實測誤擋：5/6 只是一個分數，不是要算的算式
        self.assertIsNone(mc.check("single", "如果將分數 5/6 的分母加上 18，那麼分子要加上多少，其值才不會改變？",
                                   ["A. 15", "B. 18", "C. 5", "D. 6"], "A"))

    def test_mixed_numbers(self):
        self.assertEqual(mc.arithmetic_answer("計算式子 3又1/2－[ 2又1/4＋(－1又3/8) ] 的值為何？"), Fraction(21, 8))
        self.assertIsNone(mc.check("single", "計算式子 3又1/2－[ 2又1/4＋(－1又3/8) ] 的值為何？",
                                   ["A. 2又5/8", "B. 1又3/8", "C. 4又3/8", "D. 2又3/8"], "A"))
        self.assertIn("應該選 A", mc.check("single", "計算式子 3又1/2－[ 2又1/4＋(－1又3/8) ] 的值為何？",
                                          ["A. 2又5/8", "B. 1又3/8", "C. 4又3/8", "D. 2又3/8"], "B"))

    def test_only_math(self):
        self.assertTrue(mc.is_math("數學"))
        for s in ("國文", "英文", "社會", "自然科學", ""):
            self.assertFalse(mc.is_math(s))


if __name__ == "__main__":
    unittest.main()
