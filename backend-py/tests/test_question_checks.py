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
            req = ExamGenerateReq(subject="社會", grade="國一", topic="氣候圖判讀", focusConcept="氣候圖判讀",
                                  questionTypes=[{"type": "single", "count": 3}], questionCount=3)
            svc._plan_syllabus(req)
        finally:
            es.syl.plan = orig
        self.assertEqual({s["code"] for s in svc._slots}, {"地Ab-Ⅳ-2"})
        self.assertTrue(all(s["focus"] == "氣候圖判讀" for s in svc._slots))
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
        try:
            svc._plan_syllabus(ExamGenerateReq(subject="社會", grade="國一", focusConcept="等高線判讀",
                                               questionTypes=[{"type": "single", "count": 3}], questionCount=3))
        finally:
            es.syl.plan = orig
        self.assertEqual([s["form"] for s in svc._slots], [p["form"] for p in parts])
        self.assertTrue(all(s["focus"].startswith("等高線判讀：") for s in svc._slots))
        block = assign_block(svc._slots)
        self.assertIn("給資料的方式：兩條步道的間距數據表", block)
        self.assertIn("syllabus 欄位", block)
        # 沒有課綱代碼（英文這類科目）：只寫重點，不要求填代碼
        plain = assign_block([{"code": "", "text": "x", "focus": "現在完成式", "form": "對話"}])
        self.assertNotIn("syllabus", plain)
        self.assertIn("重點：現在完成式", plain)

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


if __name__ == "__main__":
    unittest.main()
