# ======================================================================
# 檔案：backend-py/tests/test_zh_bank.py
# 國文命題素材（services/zh_bank.py）和程式查辭典判斷字音選擇題。只查專案裡的簡編本，不呼叫 AI、不花錢。
# 怎麼跑（在 backend-py 資料夾）：python -m unittest tests.test_zh_bank -v
# ======================================================================
import os as _os
_os.environ["ATP_API_KEY"] = ""   # 測試不可以花老師的錢：清空付費 AI 金鑰（.env 不會蓋掉已經設定的值）
import random
import unittest
from types import SimpleNamespace

from services import moe_dict, zh_bank
from services.exam_service import ExamService


class Bank(unittest.TestCase):
    def test_pairs_differ_by_one_char(self):
        for right, wrong in zh_bank.PAIRS:
            self.assertEqual(len(right), len(wrong), right)
            self.assertEqual(sum(a != b for a, b in zip(right, wrong)), 1, right)

    def test_misread_readings_match_concised(self):
        for word, bopo in zh_bank.MISREAD:
            self.assertEqual(moe_dict.marked_readings(word), [[bopo]], word)

    def test_shape_pairs_count_as_similar(self):
        self.assertTrue(moe_dict._similar("栗", "粟"))
        self.assertTrue(moe_dict._similar("崇", "祟"))

    def test_plan_correction_uses_material_words_first(self):
        specs = zh_bank.plan("zh_correction", 2, "這一課講「再接再厲」和「破釜沉舟」的精神。", random.Random(1))
        self.assertEqual(len(specs), 2)
        self.assertTrue(all("再接再厲" in s or "破釜沉舟" in s for s in specs))

    def test_plan_single_rotates_kinds(self):
        specs = zh_bank.plan("single", 6, None, random.Random(2))
        kinds = {s.split("【")[1].split("】")[0] for s in specs}
        self.assertEqual(len(kinds), 6)   # 6 題 6 種考法，不會整份同一種


class SoundOptions(unittest.TestCase):
    def test_same_reading_picked_by_dictionary(self):
        stem = "下列各組「」內的字，讀音相同的選項是："
        opts = ["(A)「蛻」變／「說」服", "(B)遊「說」／「稅」金", "(C)「參」差／參「差」", "(D)「暴」躁／「瀑」布"]
        picks, why = ExamService._zh_sound_options(stem, opts)
        self.assertEqual(picks, {"B"})   # 遊說的說讀ㄕㄨㄟˋ、稅讀ㄕㄨㄟˋ
        self.assertIn("ㄕㄨㄟˋ", why)

    def test_not_a_sound_question(self):
        self.assertIsNone(ExamService._zh_sound_options("下列成語使用恰當的是", ["A", "B", "C", "D"]))


class Plan(unittest.TestCase):
    def test_exam_assigns_zh_specs_per_question(self):
        svc = ExamService()
        S = lambda **k: SimpleNamespace(kind="normal", count=k["count"], type=k["type"], subType=k["sub"])
        req = SimpleNamespace(subject="國文", focusConcept="", documentContext="", sections=[
            S(count=2, type="fill", sub="zh_correction"), S(count=1, type="fill", sub="zh_annotation"),
            S(count=3, type="single", sub="single")])
        svc._section_count = lambda s: s.count
        svc._slots = []
        svc._plan_zh(req)
        self.assertEqual(sorted(svc._zh_plan), [1, 2, 4, 5, 6])   # 注釋（第 3 題）不指定
        self.assertIn("改錯字", svc._slot(1)["angle"])
        self.assertIn("國文選擇題", svc._slot(4)["angle"])
        self.assertIsNone(svc._slot(3))


if __name__ == "__main__":
    unittest.main()
