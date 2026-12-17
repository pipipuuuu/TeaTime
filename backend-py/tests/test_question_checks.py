# ======================================================================
# 檔案：backend-py/tests/test_question_checks.py
# 這是什麼：Question Bank MCP 檢查規則的自動化測試（邊界案例）。每個案例都是 Verification Log 裡真的出現過的錯，
#          或容易誤判的情況。只測程式規則，不呼叫 AI，所以每次都一樣、幾秒跑完。
# 怎麼跑（在 backend-py 資料夾）：python -m unittest discover tests -v
# 對應課程（PPT）：【期末 System 2】邊界案例測試：建立自動化檢查機制與防護欄
# ======================================================================
import os as _os
_os.environ["ATP_API_KEY"] = ""   # 測試不可以花老師的錢：清空付費 AI 金鑰（.env 不會蓋掉已經設定的值）
# 免費的也不可以花：程式預設連線上共用的 Cloudflare Worker（和正式站同一份額度），測試一律連不出去。
# 以前智能出題的測試會真的叫 Worker 對課綱考點，額度用完那天測試還會因此失敗
_os.environ["WORKER_URL"] = "http://127.0.0.1:9"
_os.environ["GEMINI_API_KEY"] = ""
_os.environ["GEMINI_API_KEYS"] = ""
import unittest
from fractions import Fraction

from mcp_servers.questions import arithmetic_value, check_question, fix_question, mark_duplicates, number_value
import json

from models import ExamEntity
from schemas import ExamGenerateReq
from services.exam_service import ExamService
from services.validation_service import answer_in_context, missing_context, needs_figure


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


class GroupLeak(unittest.TestCase):
    """題組的答案不能直接寫在題材裡（實測：社會題組把課本重點寫成題材，小題再照著問，學生照抄就答得出來）"""
    CTX = ("十七世紀初，荷蘭聯合東印度公司為拓展貿易曾占領澎湖，但被明朝將領沈有容勸退。"
           "荷蘭人轉往臺灣南部發展，建立熱蘭遮城作為統治中心。西元1642年，荷蘭人驅逐西班牙人，進占臺灣北部。")
    SOURCE = "《臺灣外記》載：「崇禎年間，紅毛番築城於大員，名曰熱蘭遮，設官收稅，漢人與番人皆往貿易。」"

    def test_answers_copied_from_context_are_caught(self):
        for stem, ans in [("荷蘭聯合東印度公司最初試圖占領哪個島嶼？", "澎湖"),
                          ("荷蘭人在臺灣南部建立的統治中心稱為什麼？", "熱蘭遮城"),
                          ("哪一年荷蘭人驅逐西班牙人，進占臺灣北部？", "1642年"),
                          ("荷蘭人在臺灣南部建立 ___ 作為統治中心。", "熱蘭遮城"),
                          ("根據題材，下列敘述何者正確？", "荷蘭人驅逐西班牙人進占臺灣北部")]:
            self.assertTrue(answer_in_context(stem, ans, self.CTX), stem)

    def test_reworded_or_spread_out_leaks_are_caught(self):
        # 本機實測漏掉的：答案「日本和歐洲」題材寫「日本與歐洲」；題幹前半抄另一句，答案那句只對到「鹿皮」「收購」
        ctx = ("1624年，荷蘭人在臺灣南部大員建立熱蘭遮城，作為統治中心。荷蘭人招募漢人來臺開墾，並以臺灣作為轉口貿易站，"
               "將中國的生絲、瓷器轉賣到日本與歐洲。同時，荷蘭人也向原住民收購鹿皮出口到日本。")
        for stem, ans in [("荷蘭人在臺灣的轉口貿易中，中國的生絲和瓷器主要是轉賣到哪兩個地區？", "日本和歐洲"),
                          ("荷蘭人在臺灣進行轉口貿易的主要商品中，鹿皮是從哪裡收購的？", "原住民"),
                          ("荷蘭人在臺灣的轉口貿易中，鹿皮是主要出口到哪個地區？", "日本")]:
            self.assertTrue(answer_in_context(stem, ans, ctx), stem)

    def test_inference_questions_pass(self):
        for stem, ans in [("資料中築城的「紅毛番」是指哪一國人？", "荷蘭"),
                          ("資料中「設官收稅」反映當時統治者的哪一項目的？", "經濟利益"),
                          ("文中「大員」最可能是現今哪一個地方？", "臺南安平")]:
            self.assertFalse(answer_in_context(stem, ans, self.SOURCE), stem)

    def test_numbers_and_english_are_not_checked(self):
        self.assertFalse(answer_in_context("小明一共要付多少元？", "500", "小明買了500元的書"))
        self.assertFalse(answer_in_context("What did Tom buy?", "an umbrella", "Tom bought an umbrella."))

    def test_data_table_reading_passes(self):
        self.assertFalse(answer_in_context("第5分鐘時的溫度是多少？", "35°C", "時間(分)｜溫度(°C)\n0｜20\n5｜35"))

    def test_reworded_leak_from_checker_blocks_the_question(self):
        # 換句話說的洩題程式抓不到，要靠驗算的 AI 判斷：判斷洩題就回傳 LEAK_MARK 開頭的原因（存題時會擋下來重出）
        svc = ExamService()
        asked = {}
        def fake_checker(system, user, props, required, n):
            asked.update(system=system, props=props)
            svc._checked_by = "cloudflare"
            return [{"work": "", "answer": "B", "issue": "", "leak": True, "leak_quote": "荷蘭人對漢人徵收人頭稅"}]
        svc._ask_checker = fake_checker
        raw = json.dumps({"stem": "荷蘭人在臺灣對漢人的政策主要是什麼？", "answer": "B",
                          "options": ["A. 傳教", "B. 徵收人頭稅並招募來臺開墾", "C. 驅逐", "D. 通婚"]}, ensure_ascii=False)
        req = ExamGenerateReq(subject="社會", grade="國一")
        out = svc._verify(req, "single", [raw], "荷蘭人對漢人徵收人頭稅，並招募漢人來臺開墾。", leak_check=True)
        self.assertTrue(out[0].startswith(ExamService.LEAK_MARK), out[0])
        self.assertIn("leak", asked["props"])
        svc._verify(req, "single", [raw], "荷蘭人對漢人徵收人頭稅。")   # 閱讀類題組不問洩題
        self.assertNotIn("leak", asked["props"])

    def test_checker_leak_without_evidence_is_ignored(self):
        # 線上實測：題材沒寫出組織名稱、要用課本知識推論，驗算的 AI 還是判洩題；答案的內容題材裡找不到就不算
        svc = ExamService()
        def fake_checker(system, user, props, required, n):
            svc._checked_by = "cloudflare"
            return [{"work": "", "answer": "B", "issue": "", "leak": True,
                     "leak_quote": "吾等之船隊隸屬於某大型遠東貿易聯合組織，於大員建立據點後，積極串聯東亞各海港"}]
        svc._ask_checker = fake_checker
        raw = json.dumps({"stem": "根據手札內容判斷，該大型遠東貿易聯合組織是下列何者？", "answer": "B",
                          "options": ["A. 西班牙王室", "B. 荷蘭東印度公司", "C. 英國東印度公司", "D. 葡萄牙商會"]},
                         ensure_ascii=False)
        ctx = "吾等之船隊隸屬於某大型遠東貿易聯合組織，於大員建立據點後，積極串聯東亞各海港。"
        out = svc._verify(ExamGenerateReq(subject="社會", grade="國一"), "single", [raw], ctx, leak_check=True)
        self.assertIsNone(out[0])
        # 換句話說的洩題答案的字詞還在題材裡：照樣擋
        self.assertTrue(svc._leak_backed("single", ["A. 日本和歐洲", "B. 印度"], "A", "將中國的生絲、瓷器轉賣到日本與歐洲。"))
        self.assertTrue(svc._leak_backed("single", ["A. 傳教", "B. 向漢人收人頭稅"], "B", "荷蘭人對漢人徵收人頭稅。"))
        self.assertFalse(svc._leak_backed("single", ["A. 臺南安平", "B. 雞籠"], "A", "1624年他們在大員建立了一座城堡。"))
        # 線上實測：答案是一整句敘述、把題材換句話說 → 字詞只對上兩成多也算有根據；答案是名稱的還是要對上一半
        ctx2 = ("紀錄甲：『特令教士指導特定社群使用羅馬拼音字母，將其口語轉寫記錄，藉此讓原住民具備書寫契約及公文書信之能力。』"
                "紀錄乙：『經總督府統計，本區受教士指導並接受洗禮之原住民人數日益增加，多數已改信基督教，並開始放棄部分傳統祭儀。』")
        self.assertTrue(svc._leak_backed("single", ["A. 僅在澎湖設立商館", "B. 曾派遣傳教士向臺灣原住民傳播基督教並進行文化治理"],
                                         "B", ctx2))
        self.assertFalse(svc._leak_backed("single", ["A. 新港文書", "B. 臺灣府志"], "A", ctx2))

    def test_same_answer_reworded_is_duplicate(self):
        def q(stem):
            return ExamEntity(stem_text=stem, options_data=["A. 臺灣", "B. 澎湖", "C. 金門", "D. 馬尼拉"], answer_text="B")
        first = q("荷蘭聯合東印度公司最初試圖占領哪個島嶼？")
        again = q("荷蘭聯合東印度公司為拓展貿易曾占領哪個島嶼，但被明朝將領沈有容勸退？")
        other = q("明朝將領沈有容曾勸退荷蘭人離開哪裡？")
        self.assertEqual(ExamService._duplicate_of(again, [first]), 1)
        self.assertIsNone(ExamService._duplicate_of(other, [q("十七世紀時，西班牙人在臺灣北部建立據點的原因為何？")]))


class AnswerRequired(unittest.TestCase):
    """線上實測：題組整組單選題 AI 都沒寫答案，存進題庫顯示「尚無答案」，驗算和洩題檢查都沒做（12浬的洩題就這樣漏掉）"""
    CTX = "我國沿海向外12浬範圍內的領域屬於領海，領海向外延伸至距基線200浬則為經濟海域。"
    OPTS = ["A. 12浬", "B. 24浬", "C. 100浬", "D. 200浬"]

    def test_group_schema_requires_answer(self):
        from services.prompt_service import PromptService
        p = PromptService()
        req = p.get_group_schema(["single", "single"])["properties"]["questions"]["items"]["required"]
        self.assertIn("answer", req)
        self.assertIn("options", req)
        self.assertIn("answers", p.get_group_schema(["fill"])["properties"]["questions"]["items"]["required"])
        self.assertNotIn("answer", p.get_group_schema()["properties"]["questions"]["items"]["required"])

    def test_group_prompt_keeps_causes_out_of_passage(self):
        # 線上實測：題材寫「丙測站因地處高海拔，氣溫偏低」又問成因，答案「地勢愈高氣溫越低」只是換句話說
        from services.prompt_service import PromptService
        p = PromptService()
        for concise in (False, True):
            text = p.build_group_user_prompt("社會", "國一", "臺灣的氣候", "soc_source_group", "single", "題組",
                                             ["single"] * 3, "講義", None, concise=concise)
            self.assertIn("不要寫出原因", text)
        reading = p.build_group_user_prompt("英文", "國一", "閱讀", "en_reading_group", "single", "閱讀測驗",
                                            ["single"] * 3, "", None)
        self.assertNotIn("不要寫出原因", reading)

    def test_raw_and_saved_question_without_answer(self):
        self.assertFalse(ExamService._raw_has_answer({"stem": "x", "options": self.OPTS}, "single"))
        self.assertFalse(ExamService._raw_has_answer({"stem": "x", "options": self.OPTS, "answer": ""}, "single"))
        self.assertTrue(ExamService._raw_has_answer({"stem": "x", "options": self.OPTS, "answer": "Ａ"}, "single"))
        self.assertFalse(ExamService._raw_has_answer({"stem": "x", "answers": []}, "fill"))
        self.assertTrue(ExamService._raw_has_answer({"stem": "x", "answers": ["12"]}, "fill"))
        e = ExamEntity(stem_text="領海是幾浬？", options_data=self.OPTS, answer_text=None)
        self.assertEqual(ExamService()._bad_format(e, "single"), ExamService.NO_ANSWER)
        e.answer_text = "A"
        self.assertNotEqual(ExamService()._bad_format(e, "single"), ExamService.NO_ANSWER)
        # 實測：AI 只回「B」解析不出題目，不可以存成沒有題幹的無效題
        self.assertIn("不是題目", ExamService()._bad_format(ExamEntity(stem_text=None, options_data=None), "single"))

    def test_group_without_answers_is_rewritten(self):
        from types import SimpleNamespace
        svc = ExamService()
        q = {"type": "single", "stem": "根據我國現行法規，我國的領海範圍是距離海岸向外延伸多遠？", "options": self.OPTS,
             "explanation": "領海 12 浬"}
        good_ctx = "漁民老陳出海捕魚，看著衛星定位器上的數字，擔心越界被扣船。"
        answers = iter([
            json.dumps({"context": good_ctx, "questions": [dict(q), dict(q, stem=q["stem"] + "（二）")]}, ensure_ascii=False),
            json.dumps({"context": good_ctx, "questions": [dict(q, answer="A"), dict(q, stem=q["stem"] + "（二）", answer="A")]},
                       ensure_ascii=False),
        ])
        prompts = []
        def fake_batch(system, user, *args, **kw):
            prompts.append(user)
            return next(answers)
        svc.ai.generate_batch = fake_batch
        svc._verify = lambda *a, **k: [None, None]
        sec = SimpleNamespace(groupType="soc_source_group", subType="single", title="題組")
        ctx, items, _ = svc._group_with_retry(ExamGenerateReq(subject="社會", grade="國一", topic="領海"), sec,
                                              ["single", "single"], 1)
        self.assertEqual(len(prompts), 2)
        self.assertIn("沒有寫正確答案", prompts[1])
        self.assertEqual(json.loads(items[0])["answer"], "A")


class GeminiLeakJudge(unittest.TestCase):
    """題組洩題的第二意見：Gemini 判斷（線上實測：題材「灌注水庫」→ 答案「增加水庫蓄水量」，Cloudflare 和程式都擋不到）"""
    CTX = "某次強烈颱風通過後，隨即帶來豐沛的水氣灌注水庫，但也在低窪地區造成淹水。"
    RAW = json.dumps({"stem": "從水資源管理的角度來看，此類颱風降水對臺灣最重要的正面影響為何？", "answer": "A",
                      "options": ["A. 增加水庫蓄水量並緩解乾旱威脅", "B. 解決地層下陷", "C. 擴大海岸平原", "D. 消除寒害"]},
                     ensure_ascii=False)

    def _svc(self, judge_reply, checker_leak=False):
        svc = ExamService()
        def fake_checker(system, user, props, required, n):
            svc._checked_by = "cloudflare"
            return [{"work": "", "answer": "A", "issue": "", "also_correct": "", "leak": checker_leak,
                     "leak_quote": "隨即帶來豐沛的水氣灌注水庫" if checker_leak else ""}]
        svc._ask_checker = fake_checker
        self.asked = []
        def fake_ask(name, system, user, schema):
            self.asked.append((name, user))
            if judge_reply is None:
                svc.ai.last_ask_error = "Gemini 的額度暫時用完了"
                return None
            return json.dumps({"results": [judge_reply]}, ensure_ascii=False)
        svc.ai.ask_only = fake_ask
        return svc

    def _verify(self, svc, leak_check=True):
        return svc._verify(ExamGenerateReq(subject="社會", grade="國一"), "single", [self.RAW], self.CTX, leak_check=leak_check)[0]

    def test_gemini_leak_with_real_quote_blocks(self):
        svc = self._svc({"leak": True, "quote": "隨即帶來豐沛的水氣灌注水庫", "why": "題材已寫灌注水庫"})
        out = self._verify(svc)
        self.assertTrue(out.startswith(ExamService.LEAK_MARK))
        self.assertEqual(self.asked[0][0], "gemini")
        self.assertIn("增加水庫蓄水量", self.asked[0][1])   # 給 Gemini 看的是答案的內容，不只是字母
        self.assertEqual(svc._vlog[self.RAW]["leak_by"], "gemini")

    def test_gemini_quote_not_in_passage_is_ignored(self):
        svc = self._svc({"leak": True, "quote": "颱風帶來的雨水全部流進了水庫裡面", "why": "x"})
        self.assertIsNone(self._verify(svc))

    def test_gemini_no_leak_passes(self):
        svc = self._svc({"leak": False, "quote": "", "why": ""})
        self.assertIsNone(self._verify(svc))
        e = ExamEntity(stem_text="x", options_data=[], answer_text="A", content={})
        svc._attach_check(e, self.RAW)
        self.assertEqual(e.content["ai_check"]["leak_by"], "gemini")
        self.assertEqual(e.content["ai_check"]["leak_note"], "沒有洩題")

    def test_gemini_unavailable_is_recorded_not_silent(self):
        svc = self._svc(None)
        self.assertIsNone(self._verify(svc))
        e = ExamEntity(stem_text="x", options_data=[], answer_text="A", content={})
        svc._attach_check(e, self.RAW)
        self.assertIsNone(e.content["ai_check"]["leak_by"])
        self.assertIn("額度", e.content["ai_check"]["leak_note"])
        summary = svc.verification_summary(ExamGenerateReq(subject="社會"), [e])
        self.assertEqual(summary["leak_unjudged"], 1)
        self.assertIn("Gemini 沒判斷到洩題", summary["message"])

    def test_only_groups_ask_gemini(self):
        svc = self._svc({"leak": True, "quote": "隨即帶來豐沛的水氣灌注水庫", "why": "x"})
        self.assertIsNone(self._verify(svc, leak_check=False))
        self.assertEqual(self.asked, [])

    def test_quote_and_answer_helpers(self):
        self.assertTrue(ExamService._quote_in("隨即帶來豐沛的水氣灌注水庫。", self.CTX))
        self.assertTrue(ExamService._quote_in("帶來豐沛水氣灌注水庫", self.CTX))
        self.assertFalse(ExamService._quote_in("水庫", self.CTX))
        self.assertEqual(ExamService._shown_answer("single", ["A. 寒害", "B. 水災"], "B"), "B. 水災")
        self.assertEqual(ExamService._shown_answer("fill", [], ["12浬"]), "12浬")


class TwoCorrect(unittest.TestCase):
    """兩個選項都對的單選題不能存（線上實測：A 熱蘭遮城、D 安平古堡是同一個地方）"""
    RAW = json.dumps({"stem": "荷蘭人在大員建立的第一個主要防禦與行政中心名稱為何？", "answer": "A",
                      "options": ["A. 熱蘭遮城", "B. 普羅民遮城", "C. 聖薩爾瓦多城", "D. 安平古堡"]}, ensure_ascii=False)

    def _run(self, reply):
        svc = ExamService()
        def fake_checker(system, user, props, required, n):
            self.assertIn("also_correct", props)
            svc._checked_by = "cloudflare"
            return [reply]
        svc._ask_checker = fake_checker
        return svc._verify(ExamGenerateReq(subject="社會", grade="國一"), "single", [self.RAW])[0]

    def test_also_correct_blocks(self):
        out = self._run({"work": "", "answer": "A", "issue": "", "also_correct": "D"})
        self.assertTrue(out.startswith(ExamService.TWO_MARK))
        self.assertFalse(out.startswith(("AI 另外算", "AI 檢查覺得")))   # 不是「請老師確認」，是不存

    def test_issue_saying_two_answers_blocks(self):
        out = self._run({"work": "", "answer": "A", "issue": "選項A和D都正確，安平古堡就是熱蘭遮城", "also_correct": ""})
        self.assertTrue(out.startswith(ExamService.TWO_MARK))

    def test_single_answer_passes(self):
        for also in ("", "無", "N/A", "A", "沒有"):
            self.assertIsNone(self._run({"work": "", "answer": "A", "issue": "", "also_correct": also}), also)

    def test_checker_disagrees_is_still_doubt(self):
        out = self._run({"work": "", "answer": "B", "issue": "", "also_correct": ""})
        self.assertTrue(out.startswith("AI 另外算"))



class WeakConceptPractice(unittest.TestCase):
    """學生分析頁勾選常錯觀念出題：每題都只考那個觀念、換不同問法；常錯觀念對到課本單元"""

    def test_focus_goes_into_every_prompt(self):
        svc = ExamService()
        svc.prompt.focus = "氣候圖判讀"
        one = svc.prompt.build_user_prompt("社會", "國一", "氣候圖判讀", 1, "課本", "single", 2, None)
        batch = svc.prompt.build_batch_user_prompt("社會", "國一", "氣候圖判讀", 3, "課本", "single", 2, None)
        for p in (one, batch):
            self.assertIn("這次只考一個觀念：「氣候圖判讀」", p)
        svc.prompt.focus = ""
        self.assertNotIn("只考一個觀念", svc.prompt.build_user_prompt("社會", "國一", "x", 1, None, "single", 2, None))

    def test_focus_keeps_one_syllabus_point_with_different_angles(self):
        import services.exam_service as es
        svc = ExamService()
        two = [{"code": "地Ab-Ⅳ-2", "text": "臺灣的氣候特色", "focus": "季風"},
               {"code": "地Ab-Ⅳ-3", "text": "臺灣的水文", "focus": "河川"}]
        orig = es.syl.plan
        es.syl.plan = lambda *a, **k: (two, 6, None)
        svc.ai._complete = lambda *a, **k: None   # 拆判讀重點失敗：照原本只留一條、每題換問法
        try:
            req = ExamGenerateReq(subject="社會", grade="國一", topic="板塊運動", focusConcept="板塊運動",
                                  questionTypes=[{"type": "single", "count": 3}], questionCount=3)
            svc._plan_syllabus(req)
        finally:
            es.syl.plan = orig
        self.assertEqual({s["code"] for s in svc._slots}, {"地Ab-Ⅳ-2"})
        self.assertTrue(all(s["focus"] == "板塊運動" for s in svc._slots))
        self.assertEqual(len({s["angle"] for s in svc._slots}), 3)   # 三題三種問法

    def test_weak_topic_unit_matching(self):
        from mcp_servers.questions import _match_unit, _unit_core
        self.assertEqual(_unit_core("臺灣的氣候 課後練習"), "臺灣的氣候")
        self.assertEqual(_unit_core("分數的運算（隨堂練習）"), "分數的運算")
        self.assertEqual(_match_unit("社會", "臺灣的氣候")["title"], "臺灣的氣候")
        self.assertEqual(_match_unit("社會", "臺灣的地形 課後練習")["title"], "臺灣的地形")
        self.assertIsNone(_match_unit("英文", "Unit 2 be 動詞"))
        self.assertIsNone(_match_unit("社會", ""))


    def test_textbook_figure_and_table_refs_need_figure(self):
        for t in ("圖1-3-20中，等高線分布愈密集的區域，哪一個坡度最陡？", "圖中甲、乙、丙、丁四個位置，何者坡度最陡？",
                  "根據表格資料，下列何者是三個地點的氣候特徵？",
                  "觀察圖中等高線變化，判斷★標示的兩地屬於何種地形？"):
            self.assertTrue(needs_figure(t), t)
        for t in ("下列關於等高線地形圖的敘述，何者正確？", "繪製氣候圖時，長條代表什麼？", "等高線圖上數值愈大代表海拔愈高",
                  "請根據下列表格判斷：\n月份｜1月｜7月\n氣溫(℃)｜16｜29"):
            self.assertFalse(needs_figure(t), t)

    def _focus_svc(self, reply):
        svc = ExamService()
        svc.prompt.focus = "氣候圖判讀"
        self.seen = {}
        def fake(system, user, props, required, n):
            self.seen.update(system=system, props=props, required=required)
            svc._checked_by = "gemini"
            return [{"work": "", "answer": "B", "issue": "", "also_correct": "", **reply}]
        svc._ask_checker = fake
        return svc

    def test_off_concept_question_is_replaced(self):
        raw = json.dumps({"stem": "臺北日最低氣溫降至10℃以下稱為寒流，下列何者不是寒流？", "answer": "B",
                          "options": ["A. 15→5", "B. 18→12", "C. 20→8", "D. 25→10"]}, ensure_ascii=False)
        svc = self._focus_svc({"on_concept": False, "off_why": "寒流的定義"})
        out = svc._verify(ExamGenerateReq(subject="社會", grade="國一"), "single", [raw], None)[0]
        self.assertTrue(out.startswith(ExamService.OFF_MARK))
        self.assertIn("on_concept", self.seen["required"])
        self.assertIn("只考「氣候圖判讀」", self.seen["system"])
        from services.exam_service import VERIFY_MARKS
        self.assertFalse(out.startswith(VERIFY_MARKS))   # 不是「請確認答案」，是不合格：換一題

    def test_on_concept_or_unsure_passes_and_normal_exam_unchanged(self):
        raw = json.dumps({"stem": "某地 1 月 16℃、7 月 29℃，雨量集中夏季，屬於哪一種氣候？", "answer": "B",
                          "options": ["A. 甲", "B. 乙", "C. 丙", "D. 丁"]}, ensure_ascii=False)
        for reply in ({"on_concept": True}, {"on_concept": "是"}, {}):
            svc = self._focus_svc(reply)
            self.assertIsNone(svc._verify(ExamGenerateReq(subject="社會"), "single", [raw], None)[0])
        svc = self._focus_svc({"on_concept": False})
        svc.prompt.focus = ""   # 一般出題：不問、也不擋
        self.assertIsNone(svc._verify(ExamGenerateReq(subject="社會"), "single", [raw], None)[0])
        self.assertNotIn("on_concept", self.seen["props"])



class ExamJobs(unittest.TestCase):
    """出題工作：連線斷掉後畫面用 get_exam_job 接著等（線上實測：瀏覽器連線 4 分半被切斷，後端照樣出完）"""

    def test_job_progress_result_and_owner(self):
        from types import SimpleNamespace
        from mcp_servers import questions as q
        q._job_set("job-test-0001", owner="t01", status="running", current=0, total=3)
        q._job_set("job-test-0001", current=2, message="出題中（第 2／3 題）")
        job = q._job_of(SimpleNamespace(id="t01"), "job-test-0001")
        self.assertEqual((job["status"], job["current"]), ("running", 2))
        with self.assertRaises(Exception):   # 別的老師查不到
            q._job_of(SimpleNamespace(id="t02"), "job-test-0001")
        q._job_set("job-test-0001", status="done", result={"saved": 3})
        self.assertIn("finished", q.EXAM_JOBS["job-test-0001"])
        q.EXAM_JOBS["job-test-0001"]["finished"] -= q.JOB_KEEP_SECONDS + 1   # 出完超過 1 小時：下次登記時清掉
        q._job_set("job-test-0002", owner="t01", status="running")
        self.assertNotIn("job-test-0001", q.EXAM_JOBS)
        q.EXAM_JOBS.pop("job-test-0002", None)

    def test_job_id_format(self):
        from mcp_servers.questions import _JOB_ID
        self.assertTrue(_JOB_ID.fullmatch("3f2b8c1e-1234-4abc-9def-0123456789ab"))
        self.assertFalse(_JOB_ID.fullmatch("short"))
        self.assertFalse(_JOB_ID.fullmatch("../../etc/passwd"))



class WeakPracticeDiversity(unittest.TestCase):
    """針對弱點出題：題目之間不能重複、不能互相洩題（線上實測：等高線判讀 3 題都是甲乙丙丁四地點模板）"""
    Q1 = ("小華進行等高線判讀練習。甲地等高線呈 V 字型尖端指向高處；乙地 V 字型尖端指向低處；丙地等高線分布極為密集；"
          "丁地等高線分布相當稀疏。下列關於這四個地點地形特徵的敘述，何者正確？")
    Q2 = ("小明進行等高線地形圖平時練習。甲地等高線呈封閉曲線且數值向內遞增；乙地等高線向低處凸出，形成山脊；"
          "丙地等高線分布密集；丁地等高線分布稀疏。關於這四個地點的地形特徵判讀，下列何者正確？")

    def test_near_identical_answers_are_duplicates(self):
        a = ExamEntity(stem_text=self.Q1, options_data=["A. 甲地為山脊", "B. 乙地為河谷", "C. 丙地等高線密集，代表坡度陡峭", "D. 丁地坡度較陡"],
                       answer_text="C")
        b = ExamEntity(stem_text=self.Q2, options_data=["A. 甲地為盆地", "B. 乙地為河谷", "C. 丙地等高線較密集，代表坡度較陡峭", "D. 丁地坡度較陡"],
                       answer_text="C")
        self.assertEqual(ExamService._duplicate_of(b, [a]), 1)
        self.assertTrue(ExamService._same_answer_text("丙地等高線密集代表坡度陡峭", "丙地等高線較密集代表坡度較陡峭"))
        self.assertFalse(ExamService._same_answer_text("澎湖", "臺南"))

    def test_concept_split_into_parts_each_with_own_form(self):
        import services.exam_service as es
        from services.syllabus_service import assign_block
        svc = ExamService()
        parts = [{"focus": "由等高線間距判斷坡度", "form": "兩條步道的間距數據表"},
                 {"focus": "由 V 字判斷山谷或山脊", "form": "溪流流向情境"},
                 {"focus": "計算兩地高度差", "form": "等高距與條數"}]
        svc.ai._complete = lambda *a, **k: json.dumps({"parts": parts}, ensure_ascii=False)
        orig = es.syl.plan
        es.syl.plan = lambda *a, **k: ([{"code": "地Ab-Ⅳ-2", "text": "地形", "focus": ""}], 6, None)
        try:   # 內建子題表裡沒有的觀念：請 AI 拆
            svc._plan_syllabus(ExamGenerateReq(subject="社會", grade="國一", focusConcept="地形剖面",
                                               questionTypes=[{"type": "single", "count": 3}], questionCount=3))
        finally:
            es.syl.plan = orig
        self.assertEqual([s["form"] for s in svc._slots], [p["form"] for p in parts])
        self.assertTrue(all(s["focus"].startswith("地形剖面：") for s in svc._slots))
        block = assign_block(svc._slots)
        self.assertIn("給資料的方式：兩條步道的間距數據表", block)
        self.assertIn("syllabus 欄位", block)
        # 沒有課綱代碼（英文這類科目）：只寫重點，不要求填代碼
        plain = assign_block([{"code": "", "text": "x", "focus": "現在完成式", "form": "對話"}])
        self.assertNotIn("syllabus", plain)
        self.assertIn("重點：現在完成式", plain)

    def test_builtin_parts_assigned_by_program_and_rotate(self):
        import services.exam_service as es
        from services import concept_parts
        svc = ExamService()
        svc.ai._complete = lambda *a, **k: self.fail("內建子題的觀念不該叫 AI 拆")
        orig = es.syl.plan
        es.syl.plan = lambda *a, **k: ([{"code": "地Ab-Ⅳ-1", "text": "地形", "focus": ""}], 6, None)
        req = ExamGenerateReq(subject="社會", grade="國一", focusConcept="等高線判讀",
                              questionTypes=[{"type": "single", "count": 3}], questionCount=3)
        try:
            svc._plan_syllabus(req)
            first = [s["focus"] for s in svc._slots]
            names0 = [p["focus"] for p in concept_parts.parts_for("等高線判讀")]
            # 題庫裡已經有 3 題，記錄考的是前 3 個子題：接著出還沒考過的
            svc._earlier = [ExamEntity(stem_text="舊題", content={"syllabus": {"focus": f"等高線判讀：{n}"}}) for n in names0[:3]]
            svc._plan_syllabus(req)
            second = [s["focus"] for s in svc._slots]
        finally:
            es.syl.plan = orig
        names = [p["focus"] for p in concept_parts.parts_for("等高線判讀")]
        self.assertEqual(first, [f"等高線判讀：{n}" for n in names[:3]])
        self.assertEqual(second, [f"等高線判讀：{n}" for n in names[3:6]])
        self.assertEqual(len(set(first + second)), 6)   # 兩次出題的 6 題 6 個子題
        self.assertIsNone(concept_parts.parts_for("板塊運動"))
        self.assertIsNotNone(concept_parts.parts_for(" 等高線判讀 "))

    def test_same_options_and_earlier_bank(self):
        a = ExamEntity(stem_text=self.Q1, options_data=["A. 甲地為山脊，地勢較周圍高", "B. 乙地為河谷，容易有流水聚集",
                                                        "C. 丙地等高線密集，代表坡度陡峭", "D. 丁地等高線稀疏，代表坡度較陡"], answer_text="A")
        b = ExamEntity(stem_text=self.Q2, options_data=["A. 甲地為盆地地形，中央地勢最低", "B. 乙地為河谷地形，容易匯集流水",
                                                        "C. 丙地等高線較密集，代表坡度較陡峭", "D. 丁地等高線較稀疏，代表坡度較陡峭"], answer_text="B")
        self.assertGreaterEqual(ExamService._same_options(a, b), 2)
        self.assertEqual(ExamService._duplicate_of(b, [a]), 1)
        short = ExamEntity(stem_text="哪一個地點最適合規畫平緩的健行步道？", options_data=["A. 甲地", "B. 乙地", "C. 丙地", "D. 丁地"], answer_text="B")
        self.assertEqual(ExamService._same_options(short, short), 0)   # 「甲地」這種短選項不算
        svc = ExamService()
        svc._earlier = [a]
        self.assertEqual(svc._dup(b, []), ExamService.EARLIER)   # 和題庫裡以前出的題目重複
        self.assertIn("題庫裡以前出過", svc._dup_why(svc._dup(b, [])))
        self.assertIsNone(svc._dup(short, []))

    def _svc(self, reply):
        svc = ExamService()
        svc.prompt.focus = "等高線判讀"
        svc._results_ref = [ExamEntity(stem_text=self.Q1, options_data=["A. 甲", "B. 乙", "C. 丙地等高線密集，代表坡度陡峭", "D. 丁"],
                                       answer_text="C")]
        svc._ask_checker = lambda *a, **k: (setattr(svc, "_checked_by", "cloudflare") or
                                            [{"work": "", "answer": "B", "issue": "", "also_correct": "", "on_concept": True}])
        self.asked = []
        def fake(name, system, user, schema):
            self.asked.append(user)
            if reply is None:
                svc.ai.last_ask_error = "Gemini 的額度暫時用完了"
                return None
            return json.dumps({"results": [reply]}, ensure_ascii=False)
        svc.ai.ask_only = fake
        return svc

    RAW = json.dumps({"stem": "志明要規畫一條平緩的健行步道，甲地等高線極密集、乙地非常稀疏，哪裡最適合？", "answer": "B",
                      "options": ["A. 甲地", "B. 乙地", "C. 丙地", "D. 丁地"]}, ensure_ascii=False)

    def test_overlap_with_saved_question_is_replaced(self):
        svc = self._svc({"overlap": True, "with": "已存第 1 題", "why": "第 1 題選項已寫出疏密和坡度的關係"})
        out = svc._verify(ExamGenerateReq(subject="社會", grade="國一"), "single", [self.RAW], None)[0]
        self.assertTrue(out.startswith(ExamService.OVERLAP_MARK))
        self.assertIn("已存第 1 題", self.asked[0])      # 已經存的題目也給 Gemini 看
        from services.exam_service import VERIFY_MARKS
        self.assertFalse(out.startswith(VERIFY_MARKS))   # 不合格：換一題

    def test_no_overlap_passes_and_unchecked_is_recorded(self):
        svc = self._svc({"overlap": False, "with": "", "why": ""})
        self.assertIsNone(svc._verify(ExamGenerateReq(subject="社會"), "single", [self.RAW], None)[0])
        svc = self._svc(None)
        self.assertIsNone(svc._verify(ExamGenerateReq(subject="社會"), "single", [self.RAW], None)[0])
        e = ExamEntity(stem_text="x", options_data=[], answer_text="B", content={})
        svc._attach_check(e, self.RAW)
        self.assertIn("額度", e.content["ai_check"]["overlap_note"])
        self.assertIn("沒檢查到", svc.verification_summary(ExamGenerateReq(subject="社會"), [e])["message"])

    def test_normal_exam_skips_overlap_check(self):
        svc = self._svc({"overlap": True, "with": "已存第 1 題", "why": "x"})
        svc.prompt.focus = ""
        self.assertIsNone(svc._verify(ExamGenerateReq(subject="社會"), "single", [self.RAW], None)[0])
        self.assertEqual(self.asked, [])



class ProgramDrawnCharts(unittest.TestCase):
    """AI 出資料、程式畫圖：氣候圖、等高線圖。圖上的數字和題目一致，程式算的事實交給驗算的 AI 對答案"""
    TERRAIN = {"interval": 100, "base": 100, "features": [
        {"kind": "山", "x": 40, "y": 60, "height": 800, "radius": 40, "stretch": 1, "angle": 0},
        {"kind": "山", "x": 62, "y": 40, "height": 400, "radius": 18, "stretch": 2.5, "angle": -45}],
        "points": [{"name": "甲", "x": 40, "y": 60}, {"name": "乙", "x": 66, "y": 36}, {"name": "丁", "x": 85, "y": 85}],
        "river": [{"x": 30, "y": 20}, {"x": 15, "y": 10}, {"x": 4, "y": 4}]}
    CLIMATE = {"stations": [{"name": "臺北", "temps": [16, 16.5, 18.5, 22, 25, 28, 30, 29.5, 27.5, 24.5, 21.5, 18],
                             "rains": [95, 170, 180, 175, 235, 330, 245, 325, 360, 150, 85, 75]}]}

    def test_climate_chart_and_facts(self):
        from services import charts
        r = charts.render("climate", self.CLIMATE)
        self.assertTrue(r["image"].startswith("data:image/svg+xml;base64,"))
        self.assertIn("年溫差 14.0°C", r["facts"])
        self.assertIn("最多雨 9 月 360 mm", r["facts"])
        bad = {"stations": [{"name": "x", "temps": [20] * 11, "rains": [100] * 12}]}   # 只有 11 個月
        self.assertIsNone(charts.render("climate", bad))

    def test_contour_chart_facts(self):
        from services import charts
        r = charts.render("contour", self.TERRAIN)
        self.assertIn("<path", __import__("base64").b64decode(r["image"].split(",")[1]).decode("utf-8"))
        f = r["facts"]
        self.assertIn("甲（x=40, y=60）：海拔約", f)
        self.assertIn("地形：山頂", f.split("\n")[0])
        self.assertIn("地形：山脊", f.split("\n")[1])   # 長條形的山：等高線向低處凸出
        self.assertIn("海拔由高到低：甲＞乙＞丁", f)
        self.assertIn("往西南流", f)
        self.assertIsNone(charts.render("contour", {**self.TERRAIN, "interval": 5}))   # 等高線太多
        self.assertIsNone(charts.render("contour", {**self.TERRAIN, "points": [{"name": "甲", "x": 140, "y": 5}]}))

    def test_chart_made_first_then_question_follows_it(self):
        """先做圖再出題：等高線圖整張由程式出（不叫 AI），出題時把圖上的事實給 AI，出好的題目接上這張圖"""
        from services import charts
        from services.prompt_service import PromptService
        from services.syllabus_service import assign_block
        svc = self._svc()
        def no_ai(*a, **k):
            raise AssertionError("等高線圖不應該叫 AI")
        svc.ai._complete = no_ai
        svc._slots = [{"code": "", "text": "x", "focus": "等高線判讀：由 V 字形尖端方向分辨山谷和山脊", "form": "山脊和山谷", "ask": "山谷|山脊"}]
        svc._assign([1])
        slot = svc.prompt.assigned[0]
        self.assertIn("山谷（", slot["facts"])
        self.assertIn("山脊（", slot["facts"])
        self.assertIn("這題的圖（程式已經畫好", assign_block(svc.prompt.assigned))
        self.assertNotIn("chart", svc.prompt.get_response_schema("single")["properties"])   # AI 不用再寫圖的資料
        ridge = next(p["name"] for p in slot["chart"]["points"]
                     if charts._landform(slot["chart"], p["x"], p["y"])[0].startswith("山脊"))
        raw = json.dumps({"stem": f"下圖中{ridge}地位在哪一種地形上？", "options": ["A. 山頂", "B. 山脊", "C. 山谷", "D. 台地"],
                          "answer": "B"}, ensure_ascii=False)
        got = json.loads(svc._inject_charts([raw])[0])
        self.assertEqual(got["chart"]["points"], slot["chart"]["points"])
        self.assertEqual(charts.check_answer("contour", got["chart"], got["stem"], got["options"], "B")[0], "ok")   # 「台地」是誘答
        svc._assign([1], draw=False)   # 題組：考點裡不列圖
        self.assertNotIn("facts", svc.prompt.assigned[0])
        p = PromptService(); p.focus, p.chart = "等高線判讀", "contour"
        self.assertIn("程式已經畫好", p.focus_block())
        self.assertIn("文字表格", p.focus_block(chart_ok=False))

    def test_climate_chart_made_by_program_without_ai(self):
        """氣候圖也由程式出資料（不叫 AI）：最暖月比第二名明顯，事實裡算好最暖月"""
        svc = ExamService()
        svc.prompt.focus, svc.prompt.chart = "氣候圖判讀", "climate"
        def no_ai(*a, **k):
            raise AssertionError("氣候圖不應該叫 AI")
        svc.ai._complete = no_ai
        svc._slots = [{"code": "", "text": "x", "focus": "氣候圖判讀：由氣溫折線讀出最暖月、最冷月和年溫差", "form": "一個測站", "ask": "最暖"}]
        svc._assign([1])
        slot = svc.prompt.assigned[0]
        self.assertEqual([s["name"] for s in slot["chart"]["stations"]], ["甲地"])
        self.assertRegex(slot["facts"], r"最暖 [78] 月")

    def _svc(self):
        from services import concept_parts
        svc = ExamService()
        svc.prompt.focus = "等高線判讀"
        svc.prompt.chart = concept_parts.chart_kind("等高線判讀")
        return svc

    def test_saved_question_gets_drawn_figure(self):
        svc = self._svc()
        raw = json.dumps({"type": "single", "stem": "下圖是某座山的等高線地形圖，甲、乙、丁三地哪裡坡度最陡？",
                          "options": ["A. 甲", "B. 乙", "C. 丁", "D. 一樣陡"], "answer": "B", "explanation": "乙附近等高線最密",
                          "chart": self.TERRAIN}, ensure_ascii=False)
        req = ExamGenerateReq(subject="社會", grade="國一", topic="等高線判讀", focusConcept="等高線判讀")
        e = svc._build_exam(req, raw, svc.validator.run_pipeline(raw, "single"), "single", 5, 1, 1, __import__("uuid").uuid4())
        fig = e.content["figure"]
        self.assertTrue(fig["image"].startswith("data:image/svg+xml"))
        self.assertNotIn("chart", e.content)
        self.assertIsNone(ExamService._unanswerable(e))   # 題目寫「下圖」，但有附圖：可以作答
        bad = json.loads(raw); bad["chart"] = {"interval": 100, "features": [], "points": []}
        e2 = svc._build_exam(req, json.dumps(bad, ensure_ascii=False), svc.validator.run_pipeline(raw, "single"),
                             "single", 5, 1, 1, __import__("uuid").uuid4())
        self.assertNotIn("figure", e2.content)
        self.assertIsNotNone(ExamService._unanswerable(e2))   # 畫不出來：當成缺圖，重出

    def test_checker_gets_program_facts(self):
        svc = self._svc()
        seen = []
        def checker(system, user, *a, **k):
            seen.append(user)
            svc._checked_by = "cloudflare"
            return [{"work": "", "answer": "B", "issue": "", "also_correct": "", "on_concept": True}]
        svc._ask_checker = checker
        svc.ai.ask_only = lambda *a, **k: json.dumps({"results": [{"overlap": False, "with": "", "why": ""}]})
        raw = json.dumps({"stem": "下圖是某座山的等高線地形圖，哪一地坡度最陡？", "options": ["A. 甲", "B. 乙", "C. 丁", "D. 一樣"],
                          "answer": "B", "chart": self.TERRAIN}, ensure_ascii=False)
        svc._verify(ExamGenerateReq(subject="社會", grade="國一"), "single", [raw], None)
        self.assertIn("坡度由陡到緩", seen[0])
        self.assertIn("一定正確", seen[0])


    def test_program_computes_answers(self):
        from services import charts
        T = self.TERRAIN
        self.assertEqual(charts.check_answer("contour", T, "哪一地坡度最陡？", ["A. 甲地", "B. 乙地", "C. 丁地"], "B")[0], "ok")
        bad = charts.check_answer("contour", T, "哪一地最適合規畫平緩的步道（最省力）？", ["A. 甲", "B. 乙", "C. 丁"], "B")
        self.assertEqual(bad[0], "wrong")
        self.assertIn("C（丁）", bad[1])
        self.assertEqual(charts.check_answer("contour", T, "乙地位在什麼地形上？", ["A. 山頂", "B. 山脊", "C. 山谷", "D. 窪地"], "B")[0], "ok")
        self.assertEqual(charts.check_answer("contour", T, "河水大致往哪個方向流？", ["A. 東北", "B. 西南", "C. 東南", "D. 西北"], "B")[0], "ok")
        same = {"interval": 100, "base": 0, "features": [{"kind": "山", "x": 50, "y": 50, "height": 800, "radius": 40}],
                "points": [{"name": "甲", "x": 30, "y": 50}, {"name": "乙", "x": 70, "y": 50}]}   # 圓的山、左右對稱：坡度一樣
        self.assertEqual(charts.check_answer("contour", same, "哪一地坡度較陡？", ["A. 甲", "B. 乙"], "A")[0], "unclear")
        C = self.CLIMATE
        self.assertEqual(charts.check_answer("climate", C, "哪個月雨量最多？", ["A. 6月", "B. 7月", "C. 8月", "D. 9月"], "D")[0], "ok")
        self.assertEqual(charts.check_answer("climate", C, "年溫差約為多少？", ["A. 10°C", "B. 14°C", "C. 18°C", "D. 30°C"], "A")[0], "wrong")
        self.assertIsNone(charts.check_answer("climate", C, "這個地方的氣候屬於哪一種？", ["A. 熱帶", "B. 溫帶"], "A"))
        # 本機實測漏掉的：「最暖月和最冷月分別是」答 7月和1月，圖上最暖是 8 月
        A = {"stations": [{"name": "甲地", "temps": [15, 16, 18, 20, 22, 25, 28, 30, 28, 25, 22, 18], "rains": [50] * 12}]}
        self.assertEqual(charts.check_answer("climate", A, "甲地的最暖月和最冷月分別是哪兩個月？",
                                             ["A. 7月和1月", "B. 8月和2月", "C. 6月和12月", "D. 8月和1月"], "A")[0], "wrong")
        B = {"stations": [{"name": "甲地", "temps": [15, 18, 22, 25, 30, 32, 35, 32, 28, 22, 18, 15], "rains": [50] * 12},
                          {"name": "乙地", "temps": [5, 8, 12, 15, 18, 20, 22, 20, 18, 15, 12, 8], "rains": [20] * 12}]}
        self.assertEqual(charts.check_answer("climate", B, "哪個地方的緯度或海拔較高？",
                                             ["A. 甲地", "B. 乙地", "C. 甲地和乙地相同", "D. 無法判斷"], "B")[0], "ok")
        self.assertEqual(charts.check_answer("climate", B, "哪個地方的緯度或海拔較高？",
                                             ["A. 甲地", "B. 乙地", "C. 甲地和乙地相同", "D. 無法判斷"], "C")[0], "wrong")
        # 本機實測漏掉的：兩地都不在等高線上，卻問確切的高度差
        H = {"interval": 50, "base": 0, "features": [{"kind": "山", "x": 50, "y": 50, "height": 400, "radius": 40}],
             "points": [{"name": "甲", "x": 30, "y": 40}, {"name": "乙", "x": 70, "y": 60}]}
        self.assertEqual(charts.check_answer("contour", H, "甲、乙兩地的高度差為多少？",
                                             ["A. 100公尺", "B. 150公尺", "C. 200公尺", "D. 250公尺"], "C")[0], "unclear")

    def test_program_wrong_answer_is_regenerated_not_flagged(self):
        svc = self._svc()
        svc._ask_checker = lambda *a, **k: (setattr(svc, "_checked_by", "cloudflare") or
                                            [{"work": "", "answer": "B", "issue": "", "also_correct": "", "on_concept": True}])
        svc.ai.ask_only = lambda *a, **k: json.dumps({"results": [{"overlap": False, "with": "", "why": ""}]})
        raw = json.dumps({"stem": "下圖是某座山的等高線地形圖，哪一地坡度最緩？", "options": ["A. 甲", "B. 乙", "C. 丁"],
                          "answer": "B", "chart": self.TERRAIN}, ensure_ascii=False)
        out = svc._verify(ExamGenerateReq(subject="社會", grade="國一"), "single", [raw], None)[0]
        from services.exam_service import VERIFY_MARKS
        self.assertTrue(out.startswith("程式依圖算出"))   # AI 說 B 對也一樣：以程式算的為準
        self.assertFalse(out.startswith(VERIFY_MARKS))
        ok = raw.replace("坡度最緩", "坡度最陡")
        self.assertIsNone(svc._verify(ExamGenerateReq(subject="社會", grade="國一"), "single", [ok], None)[0])
        e = ExamEntity(stem_text="x", options_data=[], answer_text="B", content={})
        svc._attach_check(e, ok)
        self.assertIn("程式依圖算過", e.content["ai_check"]["program"])

    def test_textbook_figure_number_blocked_even_with_chart(self):
        e = ExamEntity(stem_text="圖1-3-20中，哪些位置位在河谷？", options_data=[], content={"figure": {"kind": "chart", "image": "data:x"}})
        self.assertIn("課本的圖", ExamService._unanswerable(e))
        e.stem_text = "圖中甲、乙兩地，哪一地坡度較陡？"
        self.assertIsNone(ExamService._unanswerable(e))


    def test_question_must_not_tell_what_the_chart_shows(self):
        from services import charts
        T = self.TERRAIN
        self.assertIsNotNone(charts.tells_chart("contour", T, "圖中甲地位於等高線向低處凸出的山脊上，乙地呢？", []))
        self.assertIsNotNone(charts.tells_chart("contour", T, "甲地海拔為 250 公尺，乙地呢？", []))
        self.assertIsNotNone(charts.tells_chart("contour", T, "哪一地最陡？", ["A. 甲地（等高線最為密集）", "B. 乙地"]))
        self.assertIsNone(charts.tells_chart("contour", T, "若要從甲地走到山頂，哪條路線最省力？", []))
        self.assertIsNone(charts.tells_chart("contour", T, "甲地位在什麼地形上？", []))
        C = {"stations": [{"name": "甲地"}, {"name": "乙地"}]}
        self.assertIsNone(charts.tells_chart("climate", C, "甲地的最暖月是幾月？", []))
        self.assertIsNotNone(charts.tells_chart("climate", C, "甲地的最暖月為 8 月，年溫差為多少？", []))

    def test_many_points_statement_options_rejected(self):
        bad = ["A. 甲地為山脊，地勢較周圍高", "B. 乙地為河谷，容易有流水聚集", "C. 丙地等高線密集，代表坡度陡峭", "D. 丁地等高線稀疏，代表坡度較陡"]
        self.assertIsNotNone(ExamService._many_points_statement(bad))
        self.assertIsNone(ExamService._many_points_statement(["A. 甲地", "B. 乙地", "C. 丙地", "D. 丁地"]))
        svc = self._svc()
        svc._ask_checker = lambda *a, **k: (setattr(svc, "_checked_by", "cloudflare") or
                                            [{"work": "", "answer": "C", "issue": "", "also_correct": "", "on_concept": True}])
        svc.ai.ask_only = lambda *a, **k: json.dumps({"results": [{"overlap": False, "with": "", "why": ""}]})
        raw = json.dumps({"stem": "下圖是某座山的等高線地形圖，下列敘述何者正確？", "options": bad, "answer": "C", "chart": self.TERRAIN},
                         ensure_ascii=False)
        out = svc._verify(ExamGenerateReq(subject="社會", grade="國一"), "single", [raw], None)[0]
        from services.exam_service import VERIFY_MARKS
        self.assertTrue(out and not out.startswith(VERIFY_MARKS))   # 擋下來重出（這例子選項也在描述圖，兩個原因都算）
        no_chart = json.loads(raw); no_chart.pop("chart")
        svc.prompt.chart = ""
        out = svc._verify(ExamGenerateReq(subject="社會", grade="國一"), "single", [json.dumps(no_chart, ensure_ascii=False)], None)[0]
        self.assertIn("何者正確", out)   # 沒附圖的針對弱點出題也擋


    def test_question_must_follow_assigned_part(self):
        """線上實測：指定「河流流向」卻問哪裡最平緩、指定「登山路線」卻問河水流向 → 程式擋下來重出"""
        import services.exam_service as es
        svc = ExamService()
        svc.ai._complete = lambda *a, **k: None
        orig = es.syl.plan
        es.syl.plan = lambda *a, **k: ([{"code": "地Ab-Ⅳ-1", "text": "地形", "focus": ""}], 6, None)
        try:
            svc.prompt.focus = "等高線判讀"
            from services import concept_parts
            names0 = [p["focus"] for p in concept_parts.parts_for("等高線判讀")]
            svc._earlier = [ExamEntity(stem_text="舊題", content={"syllabus": {"focus": f"等高線判讀：{n}"}})
                            for n in names0[:3]]   # 前 3 個子題考過了：從第 4 個（登山路線）開始
            svc._plan_syllabus(ExamGenerateReq(subject="社會", grade="國一", focusConcept="等高線判讀",
                                               questionTypes=[{"type": "single", "count": 3}], questionCount=3))
        finally:
            es.syl.plan = orig
        gentle = ExamEntity(stem_text="下圖是某山區的等高線地形圖，若要在坡度最平緩的地點興建涼亭，應選擇哪一個地點？",
                            options_data=["A. 甲地", "B. 乙地", "C. 丙地", "D. 丁地"])
        self.assertIn("登山路線", svc._off_part(gentle, 1))
        river = ExamEntity(stem_text="下圖中有一條河流，河水大致往哪個方向流？", options_data=["A. 東", "B. 西", "C. 南", "D. 北"])
        self.assertIsNone(svc._off_part(river, 2))
        self.assertIsNotNone(svc._off_part(river, 1))
        svc.prompt.focus = ""
        self.assertIsNone(svc._off_part(gentle, 1))   # 一般出題不檢查

    def test_summit_not_on_innermost_line(self):
        from services import charts
        c = {"interval": 100, "base": 0, "features": [{"kind": "山", "x": 50, "y": 50, "height": 750, "radius": 40}],
             "points": [{"name": "甲", "x": 50, "y": 50}]}
        clean = charts._clean_contour(c)
        self.assertTrue(charts._landform(clean, 50, 50)[0].startswith("山頂"))
        import math
        # 找一個剛好在 700 公尺線上的點：在線上不算山頂
        r = next(r / 10 for r in range(1, 400) if charts.elevation(clean, 50 + r / 10, 50) <= 700)
        self.assertFalse(charts._landform(clean, 50 + r, 50)[0].startswith("山頂"))


    def test_parts_ranked_by_what_earlier_questions_covered(self):
        """老師原本的舊題沒有子題記錄：看題目內容考過哪些子題，考過的排後面；用不到的留著補題時換"""
        import services.exam_service as es
        svc = ExamService()
        svc.ai._complete = lambda *a, **k: None
        svc._earlier = [ExamEntity(stem_text="志明要規畫一條省力平緩的健行步道，哪一個地點最適合？", options_data=["A. 甲地", "B. 乙地"])]
        orig = es.syl.plan
        es.syl.plan = lambda *a, **k: ([{"code": "地Ab-Ⅳ-1", "text": "地形", "focus": ""}], 6, None)
        try:
            svc.prompt.focus = "等高線判讀"
            svc._plan_syllabus(ExamGenerateReq(subject="社會", grade="國一", focusConcept="等高線判讀",
                                               questionTypes=[{"type": "single", "count": 3}], questionCount=3))
        finally:
            es.syl.plan = orig
        chosen = " ".join(x["focus"] for x in svc._slots)
        self.assertNotIn("登山路線", chosen)    # 舊題考過「步道」
        self.assertNotIn("坡度陡緩", chosen)    # 舊題考過「平緩」
        self.assertEqual(len(svc._spare), 3)
        # 補題時換子題：第 1 題改考備用的子題
        svc._slot_override[1] = svc._spare.pop(0)
        self.assertEqual(svc._slot(1)["focus"], svc._slot_override[1]["focus"])


    def test_copied_facts_and_principle_only_questions_blocked(self):
        from services import charts
        T = self.TERRAIN
        self.assertIsNotNone(charts.tells_chart("contour", T, "下圖是某地區的等高線地形圖。【地圖資料】甲地：海拔約 482 公尺", []))
        self.assertIsNotNone(charts.tells_chart("contour", T, "甲地：位於最內圈封閉等高線內的山頂附近，乙地呢？", []))
        self.assertIsNotNone(charts.uses_chart("contour", T, "圖中有一條河流流經山區。當等高線通過河谷時，其彎曲方向有什麼特點？",
                                               ["A. V 字形，尖端指向高處", "B. V 字形，尖端指向低處"]))
        self.assertIsNone(charts.uses_chart("contour", T, "下圖中，甲地位在哪一種地形上？", ["A. 山頂", "B. 山脊"]))
        self.assertIsNone(charts.uses_chart("contour", T, "下圖中的河流，河水大致往哪個方向流？", ["A. 東北", "B. 西南", "C. 東南", "D. 西北"]))



class WorkerQuota(unittest.TestCase):
    def test_worker_502_with_both_quotas_used_is_quota(self):
        """Worker：Workers AI 額度用完、Gemini 備用也額度用完時回 502；要當成額度用完（進冷卻、馬上停下來說原因）"""
        from unittest import mock
        from services.ai_service import AIService, AIQuotaError
        ai = AIService()
        resp = mock.Mock(status_code=502)
        resp.json.return_value = {"error": "Workers AI 額度已用完，Gemini 備用也失敗：You exceeded your current quota (429)"}
        with mock.patch("services.ai_service.requests.post", return_value=resp):
            with self.assertRaises(AIQuotaError):
                ai._call_worker("s", "u")
        resp.json.return_value = {"error": "Workers AI 額度已用完，Gemini 備用也失敗：連線逾時"}   # Gemini 是別的錯：不算
        with mock.patch("services.ai_service.requests.post", return_value=resp):
            self.assertIsNone(ai._call_worker("s", "u"))



class ProgramContourMaps(unittest.TestCase):
    """等高線圖由程式出：每個子題都畫得出來、地點擺在該擺的地方、答案程式算得出來"""
    PARTS = None

    def setUp(self):
        from services import concept_parts
        self.parts = [p["focus"] for p in concept_parts.parts_for("等高線判讀")]

    def _maps(self, part, n=8):
        import random
        from services import charts
        out = [charts.make_contour(part, random.Random(seed)) for seed in range(n)]
        self.assertTrue(all(out), f"{part} 有畫不出來的")
        return out

    def test_every_part_draws_and_supports(self):
        from services import charts
        for part in self.parts:
            for c in self._maps(part):
                self.assertIsNone(charts.supports("contour", part, c), part)
                self.assertIsNotNone(charts.render("contour", c))

    def test_ridge_valley_points_really_on_ridge_and_valley(self):
        from services import charts
        for c in self._maps("由 V 字形尖端方向分辨山谷和山脊"):
            forms = sorted(charts._landform(c, p["x"], p["y"])[0][:2] for p in c["points"])
            self.assertEqual(forms, ["山坡", "山脊", "山谷"])
            valley = next(p["name"] for p in c["points"] if charts._landform(c, p["x"], p["y"])[0].startswith("山谷"))
            r = charts.check_answer("contour", c, f"下圖中，{valley}地位在哪一種地形？", ["A. 山頂", "B. 山脊", "C. 山谷", "D. 平原"], "C")
            self.assertEqual(r[0], "ok", r)

    def test_answers_vary_and_program_can_check(self):
        """答案不會老是甲；河流方位八方位都有可能；坡度、山頂、高度差程式都算得出答案"""
        from services import charts
        steepest, flows = set(), set()
        for c in self._maps("由等高線疏密判斷坡度陡緩", 10):
            names = [p["name"] for p in c["points"]]
            g = {p["name"]: charts._landform(c, p["x"], p["y"])[1] for p in c["points"]}
            best = max(g, key=g.get)
            steepest.add(best)
            opts = [f"{'ABC'[i]}. {n}地" for i, n in enumerate(names)]
            r = charts.check_answer("contour", c, "下圖中甲、乙、丙三地，哪一地的坡度最陡？", opts, "ABC"[names.index(best)])
            self.assertEqual(r[0], "ok", r)
        self.assertGreater(len(steepest), 1)
        for c in self._maps("由河谷等高線判斷河流流向", 16):
            flows.add(charts.contour_facts(c).split("河水大致往")[1].split("流")[0])
        self.assertGreaterEqual(len(flows), 4)
        for c in self._maps("由封閉等高線的數值判斷山頂或窪地", 10):
            hits = [p for p in c["points"] if charts._landform(c, p["x"], p["y"])[0][:2] in ("山頂", "窪地")]
            self.assertEqual(len(hits), 1)
        for c in self._maps("由等高距讀出兩地的海拔和高度差"):
            a, b = c["points"]
            za, zb = (round(charts.elevation(c, p["x"], p["y"]) / c["interval"]) * c["interval"] for p in (a, b))
            diff = abs(za - zb)
            opts = [f"A. {diff:g} 公尺", f"B. {diff + c['interval']:g} 公尺", f"C. {diff * 2:g} 公尺", f"D. {c['interval']:g} 公尺"]
            r = charts.check_answer("contour", c, f"下圖中{a['name']}、{b['name']}兩地的高度差約為多少公尺？", opts, "A")
            self.assertEqual(r[0], "ok", r)

    def test_route_facts_give_average_slope(self):
        from services import charts
        for c in self._maps("比較幾條路線選最省力的登山路線"):
            self.assertIn("平均坡度", charts.contour_facts(c))

    def test_contour_labels_do_not_overlap(self):
        import base64, re
        from services import charts
        for part in self.parts:
            for c in self._maps(part, 5):
                svg = base64.b64decode(charts.render("contour", c)["image"].split(",")[1]).decode()
                xy = [(float(x), float(y)) for x, y in re.findall(r"<text x='([\d.]+)' y='([\d.]+)' font-size='10'", svg)]
                for i in range(len(xy)):
                    for j in range(i + 1, len(xy)):
                        self.assertFalse(abs(xy[i][0] - xy[j][0]) < 26 and abs(xy[i][1] - xy[j][1]) < 12, (part, xy[i], xy[j]))
                for x, y in xy:   # 右上角的「N↑」
                    self.assertFalse(x > 20 + 86 * 4 and y < 20 + 11 * 4 + 3.5, (part, x, y))
                for p in c["points"]:   # 數字不蓋到地名（地名在點的右上方）
                    X, Y = 20 + p["x"] * 4, 20 + (100 - p["y"]) * 4
                    for x, y in xy:
                        self.assertFalse(abs(x - (X + 13)) < 19 and abs(y - 3.5 - (Y - 10)) < 13, (part, p["name"], x, y))

    def test_version_endpoint_does_not_call_ai(self):
        from routers import health
        self.assertIn("commit", health.version())


    def test_stem_must_not_state_elevations_and_on_line_points_use_line_value(self):
        import random
        from services import charts
        c = charts.make_contour("由等高距讀出兩地的海拔和高度差", random.Random(3))
        a, b = (p["name"] for p in c["points"])
        self.assertIsNotNone(charts.tells_chart("contour", c, f"下圖中{a}地的海拔高度約為400公尺，{b}地約為199公尺。兩地高度差是多少？", []))
        self.assertIsNotNone(charts.tells_chart("contour", c, "甲、乙、丙、丁四個地點的海拔高度分別為 835 公尺、299 公尺。", []))
        self.assertIsNone(charts.tells_chart("contour", c, f"下圖中{a}、{b}兩地的高度差約為多少公尺？", ["A. 200 公尺", "B. 300 公尺"]))
        facts = charts.contour_facts(c)
        self.assertIn("剛好在", facts)
        self.assertNotRegex(facts, r"海拔約 \d+ 公尺（剛好")
        for d in __import__("re").findall(r"高度差約 (\d+) 公尺", facts):
            self.assertEqual(int(d) % int(c["interval"]), 0)   # 兩個都在線上：高度差是等高距的倍數


    def test_live_questions_2026_12_15(self):
        """線上實測的三題：登山路線程式要算得出答案、「正南」選項要認得、寫出「250 公尺的等高線上」要擋"""
        from services import charts
        route = charts._clean_contour({"base": 50, "interval": 50, "features": [
            {"x": 51.84, "y": 46.26, "kind": "山", "angle": 166.27, "height": 522.27, "radius": 28.3, "stretch": 1.88}],
            "points": [{"x": 51.8, "y": 46.3, "name": "丁"}, {"x": 56.7, "y": 65.3, "name": "乙"},
                       {"x": 22, "y": 40.1, "name": "甲"}, {"x": 85.8, "y": 33.7, "name": "丙"}]})
        stem = ("下圖是某一地區的等高線地形圖，圖中有一座海拔最高的地點為丁，另有甲、乙、丙三處地點位於山腳。"
                "若登山隊預計從山腳直直爬到山頂的丁，在哪一個地點出發的平均坡度最為平緩、爬起來最省力？")
        opts = ["A. 甲地", "B. 乙地", "C. 丙地", "D. 丁地"]
        self.assertEqual(charts.check_answer("contour", route, stem, opts, "C")[0], "ok")
        self.assertEqual(charts.check_answer("contour", route, stem, opts, "D")[0], "wrong")   # 山頂不是出發點
        river = charts._clean_contour({"base": 300, "interval": 100, "features": [
            {"x": 45.7, "y": 52.04, "kind": "山", "angle": 152.06, "height": 956.16, "radius": 39.01, "stretch": 1.24},
            {"x": 60, "y": 66.34, "kind": "窪地", "angle": 45, "height": 260.83, "radius": 10.99, "stretch": 3.06}],
            "points": [{"x": 55.2, "y": 61.6, "name": "乙"}, {"x": 70.7, "y": 77, "name": "甲"}],
            "river": [{"x": 50.5, "y": 56.8}, {"x": 64.7, "y": 71.1}, {"x": 79, "y": 85.3}]})
        r = charts.check_answer("contour", river, "這條河流的河水大致會流向哪一個方位？", ["A. 東北", "B. 西南", "C. 正南", "D. 正西"], "A")
        self.assertEqual(r[0], "ok", r)
        leak = "在一張等高距為50公尺的等高線地形圖上，甲地剛好坐落在標示為250公尺的等高線上，而乙地則剛好坐落在標示為400公尺的等高線上。請問高度差？"
        self.assertIsNotNone(charts.tells_chart("contour", route, leak, []))
        self.assertIsNone(charts.tells_chart("contour", route, "在一張等高距為50公尺的等高線地形圖上，甲、乙兩地的高度差約為多少公尺？", []))
        self.assertIsNotNone(charts.tells_chart("contour", route, "甲、乙、丙三個地點的坡度由陡到緩的排序為甲＞丙＞乙，請判斷是否正確。", []))
        self.assertIsNone(charts.tells_chart("contour", route, "甲、乙、丙三地的坡度由陡到緩為何？", ["A. 甲＞丙＞乙", "B. 乙＞甲＞丙"]))


class LeakChecksEveryType(unittest.TestCase):
    """各類題目洩題：全部由程式判斷（不花 AI 額度），程式擋下來的題目也不送去 AI 驗算"""

    def test_climate_charts_made_by_program_for_every_part(self):
        import random
        from services import charts, concept_parts
        for part in (p["focus"] for p in concept_parts.parts_for("氣候圖判讀")):
            for seed in range(10):
                c = charts.make_climate(part, random.Random(seed))
                self.assertIsNotNone(c, part)
                self.assertIsNone(charts.supports("climate", part, c), part)
                self.assertEqual([s["name"] for s in c["stations"]][:1], ["甲地"])
                self.assertIsNotNone(charts.render("climate", c), part)

    def test_climate_answers_vary(self):
        """兩測站：誰比較冷、誰是夏雨都由亂數決定（不會永遠是甲地）"""
        import random
        from services import charts
        colder, summer = set(), set()
        for seed in range(12):
            a, b = charts.make_climate("比較兩測站的氣溫判斷誰的緯度或海拔較高", random.Random(seed))["stations"]
            colder.add(a["name"] if sum(a["temps"]) < sum(b["temps"]) else b["name"])
            a, b = charts.make_climate("比較兩測站雨量判斷冬雨或夏雨", random.Random(seed))["stations"]
            summer.add(a["name"] if charts._share(a["rains"]) > charts._share(b["rains"]) else b["name"])
        self.assertEqual(colder, {"甲地", "乙地"})
        self.assertEqual(summer, {"甲地", "乙地"})

    def test_climate_leaks(self):
        import random
        from services import charts
        c1 = charts.make_climate("由氣溫折線讀出最暖月、最冷月和年溫差", random.Random(1))
        c2 = charts.make_climate("比較兩測站的氣溫判斷誰的緯度或海拔較高", random.Random(2))
        t = c1["stations"][0]["temps"]
        for c, stem in [(c1, "甲地 8 月最熱，請問甲地的年溫差約多少？"),
                        (c1, f"甲地 7 月均溫 {t[6]}°C，1 月均溫 {t[0]}°C，年溫差為何？"),
                        (c1, f"甲地最熱月的均溫是 {max(t)}，請問最熱的是幾月？"),
                        (c1, "甲地的降水集中在夏季，請問下列哪一個月雨量最多？"),
                        (c1, "已知甲地屬於夏雨型氣候，請判斷甲地最多雨的季節？"),
                        (c2, "甲地位於臺灣北部的平地，乙地位於高山上，哪一地的海拔較高？"),
                        (c2, "甲地位於臺北，乙地位於阿里山，請比較兩地氣溫？"),
                        (c2, "甲地比乙地冷，請問哪一地的緯度或海拔可能較高？"),
                        (c2, "甲地的氣溫較低，請問哪一地海拔較高？")]:
            self.assertIsNotNone(charts.tells_chart("climate", c, stem, ["A. 甲地", "B. 乙地"]), stem)
        for c, stem in [(c1, "下圖是甲地的氣候圖，甲地最暖的月份是哪一個月？"),
                        (c1, "下圖是甲地的氣候圖，甲地最多雨的月份，最可能是下列哪一個月？"),
                        (c1, "根據圖中甲地的降水集中情形，判斷甲地的雨季在哪一季？"),
                        (c1, "下圖為甲地全年 12 個月的氣候圖，請問最冷月是幾月？"),
                        (c1, "下圖為甲地的氣候圖，圖中長條代表雨量、折線代表氣溫。若要在甲地種植需要夏季多水的作物，下列敘述何者正確？"),
                        (c2, "甲、乙兩地的氣溫折線如下圖，兩地中何者較冷？")]:
            self.assertIsNone(charts.tells_chart("climate", c, stem, ["A. 甲地", "B. 乙地"]), stem)

    def test_contour_options_that_tell_the_answer(self):
        """本機實測：選項寫「等高線最密集的甲地」；正確選項「河水由海拔高處流向海拔低處」不用看圖"""
        import random
        from services import charts
        c = charts.make_contour("由等高線疏密判斷坡度陡緩", random.Random(3))
        self.assertIsNotNone(charts.tells_chart("contour", c, "小明想走訪坡度最陡峭的路段，應該選擇哪一個地點？",
                                                ["A. 等高線最密集的甲地", "B. 等高線最稀疏的乙地"]))
        self.assertIsNotNone(charts.uses_chart("contour", c, "圖中甲、乙兩地附近有河流，河水流向應為下列何者？",
                                               ["A. 河水由海拔高處流向海拔低處", "B. 河水由低處流向高處"], "A"))
        self.assertIsNone(charts.uses_chart("contour", c, "圖中甲、乙、丙三地，哪一地坡度最陡？", ["A. 甲地", "B. 乙地"], "A"))
        self.assertIsNone(charts.tells_chart("contour", c, "從甲、乙、丙出發爬到山頂的丁，哪一條路線最省力？",
                                             ["A. 從甲地出發", "B. 從乙地出發"]))

    def test_answer_written_in_the_stem(self):
        from services.validation_service import answer_in_stem
        self.assertTrue(answer_in_stem("single", "冬季時臺灣吹東北季風，請問冬季吹的是什麼季風？",
                                       ["(A)東北季風", "(B)西南季風", "(C)東南季風", "(D)西北季風"], "A", None))
        self.assertTrue(answer_in_stem("fill", "臺灣最高的山是玉山，海拔約 3952 公尺。臺灣最高的山是（　　）。", None, "", ["玉山"]))
        for q, stem, opts, ans, answers in [
                ("single", "圖中標示了甲地、乙地、丙地、丁地，哪一地坡度最陡？", ["甲地", "乙地", "丙地", "丁地"], "B", None),
                ("single", "下列何者是臺灣冬季的季風？", ["東北季風", "西南季風"], "A", None),
                ("single", "小明說：「東北季風和西南季風哪一個在冬天吹？」老師回答東北季風，請問冬天吹哪一個？", ["東北季風", "西南季風"], "A", None),
                ("fill", "臺灣最高的山是（　　）。", None, "", ["玉山"]),
                ("fill", "3 + 5 = （　）", None, "", ["8"]),
                ("single", "Choose the correct word: I ___ to school every day.", ["go", "goes"], "A", None)]:
            self.assertFalse(answer_in_stem(q, stem, opts, ans, answers), stem)

    def test_season_answer_checked_by_program(self):
        """本機實測（12/15）：圖上冬天雨多，AI 出的答案是「夏季」，驗算的 AI 也說對。程式要算出來"""
        from services import charts
        c = {"stations": [{"name": "甲地", "temps": [9.4, 7.9, 9.8, 12.6, 16.5, 20.7, 23.7, 25.3, 23.6, 20.9, 16.8, 12.6],
                           "rains": [412, 351, 265, 185, 155, 136, 112, 132, 149, 193, 271, 338]}]}
        opts = ["A. 冬季", "B. 春季", "C. 夏季", "D. 秋季"]
        stem = "根據下圖的氣候圖，甲地的降水量最集中的季節是？"
        self.assertEqual(charts.check_answer("climate", c, stem, opts, "C")[0], "wrong")
        self.assertEqual(charts.check_answer("climate", c, stem, opts, "A")[0], "ok")
        self.assertEqual(charts.check_answer("climate", c, "甲地哪一個季節最乾燥？", opts, "C")[0], "ok")

    def test_question_never_saved_without_verification(self):
        """線上實測（12/17）：整批驗算前程式先判定不合格（沒送驗算），存題時卻又都通過，
        一題把氣候圖數字整段寫進題幹的題目就沒驗算直接存了。現在存之前要補驗算，洩題的換一題"""
        from sqlalchemy import create_engine
        from sqlalchemy.orm import sessionmaker
        from database import Base
        from schemas import ExamSectionEntry
        import models  # noqa
        eng = create_engine("sqlite://")
        Base.metadata.create_all(eng)
        db = sessionmaker(bind=eng)()
        svc = ExamService()
        def question(prefix):   # 直接問最暖月（程式算得出答案）；答案照這一題分到的圖
            t = svc.prompt.assigned[0]["chart"]["stations"][0]["temps"]
            hot = max(range(12), key=lambda i: t[i]) + 1
            others = [m for m in (1, 4, 10, 12) if m != hot][:3]
            return [json.dumps({"stem": prefix + "甲地最暖的是哪一個月？", "answer": "A", "explanation": "看折線最高點",
                                "options": [f"A. {hot}月"] + [f"{'BCD'[k]}. {m}月" for k, m in enumerate(others)]},
                               ensure_ascii=False)]
        from unittest import mock   # 別的測試把「額度用完」記在共用的冷卻表裡：這個測試先當作還有額度
        cool = mock.patch.dict(svc.ai._cooldown, {}, clear=True)
        cool.start()
        self.addCleanup(cool.stop)
        svc.ai._complete = lambda *a, **k: (_ for _ in ()).throw(AssertionError("不應該叫出題的 AI"))
        svc._batch_with_retry_raw = lambda *a, **k: question("下圖是甲地的氣候圖，甲地年均溫 21.3°C，")
        svc._fallback_single_raw = lambda *a, **k: question("下圖是甲地的氣候圖，")
        checked = []
        def checker(system, user, props, required, n):
            checked.append(user)
            svc._checked_by = "cloudflare"
            return [{"work": "", "answer": "A", "issue": "", "also_correct": "", "ok": True, "leak": False}] * n
        svc._ask_checker = checker
        svc._overlap_check = lambda *a, **k: None
        real_off, calls = svc._off_part, []
        def off_once(exam, order):   # 第一次（整批驗算前）判不合格，存題時判通過：兩邊不一樣
            calls.append(order)
            return "這題考的不是指定的子題" if len(calls) == 1 else real_off(exam, order)
        svc._off_part = off_once
        req = ExamGenerateReq(subject="社會", grade="國一", topic="氣候圖判讀", focusConcept="氣候圖判讀",
                              sections=[ExamSectionEntry(kind="single", title="單選題", type="single", count=1)])
        done = {}
        svc.generate_with_progress(req, lambda ev, d: done.update(event=ev, **d) if ev in ("done", "error") else None, db)
        saved = db.query(ExamEntity).all()
        self.assertEqual(done.get("event"), "done", done)
        self.assertEqual(len(saved), 1, done.get("skipped"))
        self.assertNotIn("21.3", saved[0].stem_text)
        check = saved[0].content["ai_check"]
        self.assertNotEqual(check.get("note"), "這題沒有經過 AI 驗算", check)
        self.assertTrue(checked)

    def test_statement_chart_question_redone_without_ai(self):
        """讀圖題問「下列敘述何者正確」：程式算不出答案，不可以只靠 AI 驗算（線上實測 AI 會看錯）→ 不送 AI、直接重出"""
        import random
        from services import charts
        svc = ExamService()
        svc.prompt.chart, svc.prompt.focus = "climate", "氣候圖判讀"
        c = charts.make_climate("比較兩測站雨量判斷冬雨或夏雨", random.Random(4))
        sent = []
        def checker(system, user, props, required, n):
            sent.append(user)
            svc._checked_by = "cloudflare"
            return [{"work": "", "answer": "B", "issue": "", "also_correct": ""}] * n
        svc._ask_checker = checker
        svc._overlap_check = lambda *a, **k: None
        req = ExamGenerateReq(subject="社會", grade="國一")
        raw = json.dumps({"stem": "根據兩地的氣候圖進行判讀與比較，下列敘述何者正確？", "answer": "B", "chart": c,
                          "options": ["A. 甲地的年溫差大於乙地", "B. 兩地的年均溫相近", "C. 乙地冬季降水較多", "D. 兩地最暖月都在冬季"]},
                         ensure_ascii=False)
        self.assertEqual(svc._verify(req, "single", [raw]), [ExamService.STATEMENT_REASON])
        self.assertEqual(sent, [])
        # 程式算不出、但直接問的（長條代表什麼）還是交給 AI 驗算
        raw = json.dumps({"stem": "下圖是甲地和乙地的氣候圖，圖中的長條代表什麼？", "answer": "B", "chart": c,
                          "options": ["A. 各月氣溫", "B. 各月雨量", "C. 各月日照", "D. 各月風速"]}, ensure_ascii=False)
        self.assertEqual(svc._verify(req, "single", [raw]), [None])
        self.assertTrue(sent)

    def test_question_must_match_its_chart(self):
        """線上實測（12/17）：題目比較甲地、乙地，附的圖只有甲地（AI 調換題目順序，圖接到別題上）"""
        import random
        from services import charts
        one = charts.make_climate("由雨量長條判斷降水集中的季節", random.Random(1))
        two = charts.make_climate("比較兩測站雨量判斷冬雨或夏雨", random.Random(1))
        stem, opts = "下圖是甲地和乙地的氣候圖，哪一地屬於冬雨型？", ["A. 甲地", "B. 乙地"]
        self.assertIn("乙", charts.uses_chart("climate", one, stem, opts) or "")
        self.assertIsNone(charts.uses_chart("climate", two, stem, opts))
        self.assertIsNone(charts.uses_chart("climate", one, "下圖是甲地的氣候圖，雨最多的是哪一季？", ["A. 春季", "B. 夏季"]))
        c = charts.make_contour("由等高線疏密判斷坡度陡緩", random.Random(3))
        names = "".join(p["name"][:1] for p in c["points"])
        extra = next(x for x in "甲乙丙丁戊" if x not in names)
        self.assertIsNotNone(charts.uses_chart("contour", c, f"圖中{names[0]}、{extra}兩地哪一地較陡？", [f"A. {names[0]}地", f"B. {extra}地"], "A"))

    def test_teacher_edit_changes_stem_shown_in_bank(self):
        """編輯畫面改題幹：以前只改 content，題庫畫面讀的 stemText 還是舊的"""
        from sqlalchemy import create_engine
        from sqlalchemy.orm import sessionmaker
        from database import Base
        from schemas import ExamUpdateReq
        import models  # noqa
        eng = create_engine("sqlite://")
        Base.metadata.create_all(eng)
        db = sessionmaker(bind=eng)()
        e = ExamEntity(teacher_id="t01", question_type="single", stem_text="舊題幹", options_data=["A. 1", "B. 2"],
                       answer_text="A", explanation_text="舊詳解", content={"stem": "舊題幹"})
        db.add(e)
        db.commit()
        svc = ExamService()
        out = svc.update_exam(e.id, ExamUpdateReq(content={"stem": "新題幹", "options": ["A. 3", "B. 4"], "answer": "B",
                                                            "explanation": "新詳解"}), db, "t01")
        self.assertEqual((out.stem_text, out.options_data, out.answer_text, out.explanation_text),
                         ("新題幹", ["A. 3", "B. 4"], "B", "新詳解"))

    def test_program_rejected_questions_skip_the_ai(self):
        """程式已經擋下來的題目（題幹寫出海拔）不送 AI 驗算，省額度"""
        import random
        from services import charts
        svc = ExamService()
        svc.prompt.chart, svc.prompt.focus = "contour", "等高線判讀"
        c = charts.make_contour("由等高距讀出兩地的海拔和高度差", random.Random(5))
        sent = []
        svc._ask_checker = lambda system, user, props, required, n: sent.append(user) or [{"work": "", "answer": "A", "issue": ""}] * n
        svc._overlap_check = lambda *a, **k: None
        raw = json.dumps({"stem": "甲地的海拔高度約為 400 公尺，乙地呢？甲、乙兩地的高度差是多少？", "answer": "A",
                          "options": ["A. 100 公尺", "B. 150 公尺"], "chart": c}, ensure_ascii=False)
        out = svc._verify(ExamGenerateReq(subject="社會", grade="國一"), "single", [raw])
        self.assertIn("海拔", out[0])
        self.assertEqual(sent, [])


class SocialStudiesBank(unittest.TestCase):
    """案例來自線上題庫已存的社會題（2026-12-18 用現在的程式規則重跑一次，沒叫 AI）"""

    def test_numbers_with_units_keep_their_order(self):
        """「12浬、24浬、100浬、200浬」這種數字選項照大小排是慣例，答案平均分配時不可以打亂"""
        from services.answer_balance import can_shuffle
        for opts in (["A. 12浬", "B. 24浬", "C. 100浬", "D. 200浬"],
                     ["A. 西元1624年", "B. 西元1642年", "C. 西元1652年", "D. 西元1661年"],
                     ["A. 約150公尺", "B. 250公尺", "C. 400公尺", "D. 650公尺"],
                     ["A. 1,968毫米", "B. 2,500毫米", "C. 3,000毫米", "D. 4,800毫米"]):
            self.assertFalse(can_shuffle(opts), opts)

    # 12/18 線上歷史卷：題組寫「1723 年中部、北部、澎湖都設了新官署」，答案「彰化縣、淡水廳、澎湖廳」，
    # 課本寫澎湖廳是 1727 年設的；驗算的 AI 只看得到題材，照題材解出同一個答案就判通過
    _BOOK = ("清帝國將臺灣納入版圖後，設置臺灣府，府下設諸羅、臺灣、鳳山三縣。" * 20
             + "雍正元年(1723年) 設置彰化縣、淡水廳。雍正5年(1727年) 設置澎湖廳。"
             + "沈葆楨奏請清廷廢除渡臺禁令，鼓勵漢人來臺拓墾。" * 20
             + "人性尊嚴是人權的核心，兒童有表達意見的權利。" * 20)
    _GROUP = "1721年｜臺灣南部發生大規模民變。1723年｜中部平原、北部沿海與澎湖群島，分別有新的地方官署。"
    _Q = json.dumps({"stem": "根據表中的時間與地點判斷，1723年清廷在臺灣增設的行政區，應為下列何者？", "answer": "A",
                     "options": ["A. 彰化縣、淡水廳、澎湖廳", "B. 嘉義縣、噶瑪蘭廳、臺東直隸州",
                                 "C. 臺北府、恆春縣、卑南廳", "D. 臺灣縣、鳳山縣、諸羅縣"]}, ensure_ascii=False)

    def test_textbook_refs_pick_the_matching_passage(self):
        svc = ExamService()
        req = ExamGenerateReq(subject="社會", grade="國一", documentContext=self._BOOK)
        items = [(0, "1723年清廷在臺灣增設的行政區，應為下列何者？", ["A. 彰化縣、淡水廳、澎湖廳"], "A")]
        refs = svc._textbook_refs(req, items, self._GROUP)
        self.assertIn("1727年) 設置澎湖廳", refs)
        self.assertLessEqual(len(refs), ExamService.TEXTBOOK_REF_LIMIT + 20)
        self.assertNotIn("人性尊嚴", refs)   # 不相關的段落不附
        # 濃縮過的教材少了那一句：用出題前留下的完整教材挑
        svc._ref_doc = self._BOOK
        short = req.model_copy(update={"documentContext": self._BOOK.replace("雍正5年(1727年) 設置澎湖廳。", "")})
        self.assertIn("1727年) 設置澎湖廳", svc._textbook_refs(short, items, self._GROUP))
        # 別的科目、沒有教材：不附
        self.assertEqual(ExamService()._textbook_refs(req.model_copy(update={"subject": "數學"}), items, ""), "")
        self.assertEqual(ExamService()._textbook_refs(ExamGenerateReq(subject="社會", grade="國一"), items, ""), "")

    def test_social_checker_sees_textbook_and_flags_wrong_fact(self):
        svc = ExamService()
        asked = {}
        def fake_checker(system, user, props, required, n):
            asked.update(system=system, user=user)
            svc._checked_by = "claude-haiku-5-5（付費）"
            return [{"work": "", "answer": "A", "issue": "課本寫澎湖廳是1727年設置，不是1723年", "also_correct": ""}]
        svc._ask_checker = fake_checker
        req = ExamGenerateReq(subject="社會", grade="國一", documentContext=self._BOOK)
        out = svc._verify(req, "single", [self._Q], self._GROUP)
        self.assertIn("課本相關內容", asked["user"])
        self.assertIn("1727年) 設置澎湖廳", asked["user"])
        self.assertIn("和課本一致", asked["system"])
        self.assertIn("1727", out[0])   # 答案對得上題材也要擋：事實和課本不合
        self.assertEqual(svc._vlog[self._Q]["how"], "獨立解題（對照課本）")
        # 自然、數學不附課本（自然有自己的科學內容規則）
        svc2 = ExamService()
        def fake2(system, user, *a):
            svc2._checked_by = "cloudflare"
            return fake_checker(system, user, *a)
        svc2._ask_checker = fake2
        svc2._verify(ExamGenerateReq(subject="數學", grade="國一", documentContext=self._BOOK), "single", [self._Q], None)
        self.assertNotIn("課本相關內容", asked["user"])

    def test_everyday_words_do_not_stop_balancing(self):
        """「海拔 1000 公尺以上」「單位相同皆是使用…」不是在指別的選項，答案位置照樣要打散；真的「以上皆是」才不動"""
        from services.answer_balance import can_shuffle
        self.assertTrue(can_shuffle(["A. 海拔 1000 公尺以上的高山", "B. 沿海的沙岸", "C. 河口的沖積平原", "D. 盆地底部"]))
        self.assertTrue(can_shuffle(["A. 鋒面雨的雨時較短", "B. 水氣凝結成固體落下包含雪與冰雹",
                                     "C. 地形雨是冷暖氣團勢力相當造成", "D. 降水的單位與氣溫相同皆是使用攝氏度數"]))
        self.assertFalse(can_shuffle(["A. 沙岸", "B. 岩岸", "C. 珊瑚礁海岸", "D. 以上皆是"]))
        self.assertFalse(can_shuffle(["A. 甲", "B. 乙", "C. 丙", "D. 甲乙都對"]))

    def test_explanation_that_only_mentions_other_options_is_a_warning(self):
        """社會的解析常順帶講到其他選項（歷史敘事、分類列舉、方向）：只提醒，不可以當錯誤——
        generate_questions 會把有錯誤的題目從題庫刪掉，以前好的社會題因此被丟掉（白花出題額度）"""
        cases = [
            ("十七世紀時，某個外來政權在臺灣北部建立據點並傳播天主教，後來被另一支歐洲勢力驅離。該政權為何？",
             ["A.西班牙", "B.荷蘭", "C.葡萄牙", "D.英國"], "A",
             "西元1626年起，西班牙人為與荷蘭人競爭東亞貿易，進占臺灣北部，最後於1642年被荷蘭人驅離。"),
            ("下列哪一類海岸通常具有海岸線曲折、海水較深的特點？", ["A. 沙岸", "B. 岩岸", "C. 岬灣海岸", "D. 斷層海岸"], "C",
             "臺灣的海岸可以分為四類：沙岸、岩岸、岬灣海岸和斷層海岸。岬灣海岸海岸線曲折、海水較深。"),
            ("等高線圖上的河流大致流向哪一個方位？", ["A. 東北", "B. 西南", "C. 正南", "D. 正西"], "A",
             "河流由高處的乙地流向低處的甲地，河水流動的方向是由西南往東北。"),
        ]
        for stem, opts, ans, expl in cases:
            r = check_question(stem, opts, ans, expl)
            self.assertEqual(failed(r).get("解析沒有肯定未標示的選項"), "warning", stem)
            self.assertTrue(r["valid"], (stem, failed(r)))

    def test_balanced_answer_letters_in_explanation_follow_the_swap(self):
        """12/18 線上歷史卷：答案從 B 換到 D 以後，解析還寫「D以建省為目的，不符合」（6 題錯 3 題）。
        社會科的解析常直接寫字母（「B錯在…」「C、D都不是」），對調時也要跟著換"""
        from services.answer_balance import AnswerBalancer
        from services.prompt_service import is_social
        self.assertTrue(all(is_social(s) for s in ("社會", "歷史", "地理", "公民")))
        self.assertFalse(is_social("數學") or is_social("英文"))
        b = AnswerBalancer()
        b.loose_refs = True
        b.counts.update({"A": 1, "B": 1, "C": 1})   # 最少用的是 D：答案 B 會換到 D
        node = {"stem": "這種統治思維最符合下列何者？", "answer": "B",
                "options": ["A. 為通商而治臺", "B. 為防臺而治臺", "C. 為開墾而治臺", "D. 為建省而治臺"],
                "explanation": "清廷限制移民，符合「為防臺而治臺」。A以通商為目的，C以開墾為目的，D以建省為目的，均不符合。"}
        b.balance_node(node)
        self.assertEqual(node["answer"], "D")
        self.assertEqual(node["options"][3], "D. 為防臺而治臺")
        self.assertIn("B以建省為目的", node["explanation"])
        self.assertNotIn("D以建省", node["explanation"])
        # 國文卷（12/17 線上）：「正解為 A」這種寫法以前也不會跟著換
        n2 = {"stem": "下列哪一項最能涵蓋文中雨勢的特色？", "answer": "A", "options": ["A. 甲", "B. 乙", "C. 丙", "D. 丁"],
              "explanation": "正解為 A。A 將三項線索轉化為比喻，最為完整。B 誤將雨勢理解為持續時間長。"}
        b2 = AnswerBalancer()
        b2.loose_refs = True
        b2.counts.update({"A": 1, "C": 1, "D": 1})   # 最少用的是 B：答案 A 換到 B
        b2.balance_node(n2)
        self.assertEqual(n2["answer"], "B")
        self.assertTrue(n2["explanation"].startswith("正解為 B。B 將三項線索"), n2["explanation"])
        self.assertIn("A 誤將雨勢", n2["explanation"])
        # 題目裡的代號（A國、D地）不是選項，不換
        from services.answer_balance import _swap_letters
        self.assertEqual(_swap_letters("A國出口較多，故選D。", "A", "D", True), "A國出口較多，故選A。")

    def test_syllabus_plan_sees_every_unit(self):
        """12/18 線上：選「歷史第4課＋公民第1課」，對考點只看教材前 5000 字，公民全在後面 → 7 題全是歷史"""
        from services import syllabus_service as syl
        from services.ai_service import AIService
        text = "清帝國設一府三縣，渡臺禁令限制移民。" * 300 + "人性尊嚴是人權的核心，兒童有表達意見的權利。" * 200
        seen = {}
        def fake(self, system, user, *a, **k):
            seen["user"] = user
            return None
        from unittest import mock
        with mock.patch.object(AIService, "_complete", fake):
            syl.plan("社會", "國一", "歷史 第4課、公民 第1課", text, 7)
        self.assertIn("清帝國", seen["user"])
        self.assertIn("人性尊嚴", seen["user"])
        self.assertLess(len(seen["user"]), 5000 + 12000)   # 還是有上限（取樣），不是整份送

    def test_syllabus_plan_spreads_points_over_lessons(self):
        """12/18 線上第二次：教材平均取樣以後，6 個考點還是全挑歷史（提示詞要「依教材順序」、名額只有 6 個）。
        選好幾課時提示詞要寫每一課都要分到；社會科的考點依歷／地／公輪流排，題數少也每科都考到"""
        from services import syllabus_service as syl
        from services.ai_service import AIService
        from unittest import mock
        self.assertEqual(syl._lessons("歷史 第4課 清帝國時期的行政治理、公民 第1課 人性尊嚴與人權保障"),
                         ["歷史 第4課 清帝國時期的行政治理", "公民 第1課 人性尊嚴與人權保障"])
        self.assertEqual(syl._lessons("等差數列"), [])
        seen = {}
        def fake(self, system, user, *a, **k):
            seen["system"] = system
            return None
        with mock.patch.object(AIService, "_complete", fake):
            syl.plan("社會", "國一", "歷史 第4課 清帝國時期的行政治理、公民 第1課 人性尊嚴與人權保障", "清帝國" * 100, 6)
        self.assertIn("每一課至少 3 個", seen["system"])
        pts = [{"code": c, "focus": f} for c, f in (("歷Ca-Ⅳ-1", "h1"), ("歷Ca-Ⅳ-1", "h2"), ("歷Ca-Ⅳ-2", "h3"),
                                                     ("公Aa-Ⅳ-1", "c1"), ("公Aa-Ⅳ-2", "c2"))]
        self.assertEqual([p["focus"] for p in syl._interleave(pts)], ["h1", "c1", "h2", "c2", "h3"])
        sci = [{"code": "Ba-Ⅳ-2", "focus": "a"}, {"code": "Bb-Ⅳ-1", "focus": "b"}]
        self.assertEqual(syl._interleave(sci), sci)

    def test_explanation_saying_another_option_is_also_right_is_an_error(self):
        r = check_question("十七世紀在臺灣建立據點的歐洲國家是哪一個？", ["A. 荷蘭", "B. 西班牙", "C. 英國", "D. 法國"], "A",
                           "荷蘭在臺灣南部建立據點，西班牙在北部建立據點也正確。")
        self.assertEqual(failed(r).get("解析沒有肯定未標示的選項"), "error")


if __name__ == "__main__":
    unittest.main()
