# ======================================================================
# 檔案：backend-py/tests/test_zh_exam.py
# 這是什麼：國文出題的程式規則測試（不呼叫 AI）。案例來自線上出的〈夏夜〉考卷（2026-12-17）：
#   ‧ 課本文字的疊字被刪掉（輕輕地→輕地、小弟弟→小弟），題組題材照抄這段錯的課文
#   ‧ 國文題目的課綱被標成自然的「Ba-Ⅳ-2 光合作用」
#   ‧ 字音字形、注釋前面加了一長串說明、有兩組「」，不像出版社課次卷的寫法
#   ‧ 題組把課文整篇貼成題材
# 怎麼跑（在 backend-py 資料夾）：python -m unittest tests.test_zh_exam -v
# ======================================================================
import os as _os
_os.environ["ATP_API_KEY"] = ""   # 測試不叫真的 AI（付費、免費都不花額度），見 test_question_checks.py
_os.environ["WORKER_URL"] = "http://127.0.0.1:9"
_os.environ["GEMINI_API_KEY"] = ""
_os.environ["GEMINI_API_KEYS"] = ""
import json
import unittest

from curriculum.drive import clean
from models import ExamEntity
from schemas import ExamGenerateReq, ExamSectionEntry
from services import syllabus_service as syl, zh_passages, zh_words
from services.exam_service import ExamService
from services.prompt_service import PromptService, ZH_SINGLE_WAYS
from services.scan_service import ScanService
from services.text_clean import non_big5

# 課次卷的格式（內容是自己編的，不是出版社的原文）
PAPER = """一、國字注音：10 分（每題 1 分）

  1. 明鏡高「ㄒㄩㄢˊ」：懸

2.  「蛻」變：ㄊㄨㄟˋ

  3. 「闔」上眼睛：ㄏㄜˊ  4. 才華洋「ㄧˋ」：溢

二、注釋：10 分（每題 2 分）

  1. 樹「梢」：樹枝的末端。

  2. 「闔」上眼睛：閉合。

  3. 緬懷：追念。

三、改錯別字：10 分（每字 1 分）

  1. 這是一個有錯字的句子。…………（  字  ）
"""


def word_exam(stem, answer, sub):
    return ExamEntity(stem_text=stem, answers_data=[answer], content={"_sub_type": sub})


class TextbookText(unittest.TestCase):
    def test_vertical_reduplication_is_kept(self):
        """直排課本一個字一行：「輕／輕」「弟／弟」是疊字，不是同一行印兩次"""
        raw = "\n".join("夏天的夜就輕輕地來了。") + "\n\n" + "\n".join("小弟弟和小妹妹也闔上眼睛")
        out = clean(raw)
        self.assertIn("夏天的夜就輕輕地來了。", out)
        self.assertIn("小弟弟和小妹妹也闔上眼睛", out)

    def test_ruby_duplicate_in_vertical_text(self):
        """課文旁邊的注音抽成同一個字（「藤藤」「蔓蔓」）：留一個"""
        raw = "\n".join(["伸", "長", "了", "藤藤", "蔓蔓", "輕", "輕", "地"])
        self.assertEqual(clean(raw), "伸長了藤蔓輕輕地")

    def test_bleed_duplicate_line_still_removed(self):
        self.assertEqual(clean("第一課　夏夜\n第一課　夏夜\n來了！"), "第一課　夏夜\n來了！")

    def test_horizontal_exam_unchanged(self):
        self.assertEqual(clean(PAPER.strip()), PAPER.strip())

    def test_upload_cleaning_keeps_reduplication(self):
        raw = "\n".join("從山坡上輕輕地爬下來了")
        self.assertIn("輕輕地", ScanService()._clean(raw, pdf=True))


class SyllabusBySubject(unittest.TestCase):
    def test_same_code_different_subject(self):
        """國文和自然都有 Ba-Ⅳ-2：要照科目查"""
        self.assertIn("描寫", syl.lookup("Ba-Ⅳ-2", "國文")["text"])
        self.assertIn("光合作用", syl.lookup("Ba-Ⅳ-2", "自然科學")["text"])
        self.assertIsNone(syl.lookup("Ba-Ⅳ-99", "國文"))

    def test_word_types_have_fixed_codes(self):
        self.assertEqual(ExamService._word_syllabus("zh_phonetic", "國文")["syllabus"]["code"], "Ab-Ⅳ-1")
        self.assertEqual(ExamService._word_syllabus("zh_annotation", "國文")["syllabus"]["code"], "Ab-Ⅳ-4")
        self.assertEqual(ExamService._word_syllabus("zh_phonetic", "英文"), {})

    def test_chinese_does_not_assign_in_order(self):
        """國文不照順序分配課綱、不叫 AI 對考點：AI 從國文課綱挑"""
        svc = ExamService()
        svc.ai._complete = lambda *a, **k: (_ for _ in ()).throw(AssertionError("不應該叫 AI"))
        req = ExamGenerateReq(subject="國文", grade="國一", topic="夏夜", questionCount=5,
                              syllabusPlan=[{"code": "Ab-Ⅳ-5", "focus": "語詞"}])
        svc._plan_syllabus(req)
        self.assertEqual(svc._slots, [])
        self.assertIn("Ad-Ⅳ-1", svc._plan)
        self.assertTrue(svc.prompt.syllabus_on)
        raw = json.dumps({"stem": "x", "syllabus": "Ad-Ⅳ-1"})
        self.assertEqual(svc._syl_extra(raw, 1)["syllabus"]["code"], "Ad-Ⅳ-1")
        self.assertEqual(svc._syl_extra(json.dumps({"syllabus": "Ba-Ⅳ-99"}), 1), {})


class WordBank(unittest.TestCase):
    def setUp(self):
        self.bank = zh_words.parse_bank(PAPER, "測試卷")

    def test_parse(self):
        got = [(b["type"], b["q"], b["a"]) for b in self.bank]
        self.assertIn(("zh_phonetic", "明鏡高「ㄒㄩㄢˊ」", "懸"), got)
        self.assertIn(("zh_phonetic", "「蛻」變", "ㄊㄨㄟˋ"), got)
        self.assertIn(("zh_phonetic", "才華洋「ㄧˋ」", "溢"), got)   # 同一行兩題
        self.assertIn(("zh_annotation", "樹「梢」", "樹枝的末端"), got)
        self.assertIn(("zh_annotation", "緬懷", "追念"), got)
        self.assertEqual(len(got), 7)   # 改錯別字不算

    def test_online_bad_stems(self):
        """線上出過的題目：前面加說明、兩組「」"""
        bad = [("在楊喚的童詩〈夏夜〉中，作者描繪了夏夜溫馨、寧靜與萬物蓬勃的生命力。請根據課文內容回答下列字音字形題："
                "「朦朧」地，山「巒」靜地睡了：___。", "ㄌㄨㄢˊ", "zh_phonetic"),
               ("在楊喚的童詩〈夏夜〉中，「小弟和小妹也闔上眼睛走向夢鄉了」句中的「闔」字，意思是：___。", "閉合", "zh_annotation"),
               ("「朦朧」地，山「巒」：___", "ㄌㄨㄢˊ", "zh_phonetic"),
               ("朦朧：___", "ㄇㄥˊ ㄌㄨㄥˊ", "zh_annotation"),
               ("「巒」：___", "連綿的山峰", "zh_phonetic")]
        for stem, ans, sub in bad:
            self.assertTrue(zh_words.bad_item(stem, [ans], sub, self.bank), stem)

    def test_good_stems(self):
        for stem, ans, sub in [("山「巒」：___", "ㄌㄨㄢˊ", "zh_phonetic"), ("「ㄌㄨㄢˊ」：___", "巒", "zh_phonetic"),
                               ("朦朧：___", "模糊不清的樣子", "zh_annotation"),
                               ("「溜」過彎彎的小橋：___", "流動", "zh_annotation"),
                               ("樹「梢」：___。", "樹枝的末端。", "zh_annotation")]:
            self.assertIsNone(zh_words.bad_item(stem, [ans], sub, self.bank), stem)

    def test_answer_must_match_paper(self):
        self.assertIn("出版社試卷", zh_words.bad_item("「闔」上眼睛：___", ["ㄏㄜˋ"], "zh_phonetic", self.bank))
        # 換方向問也要對得上：試卷是「「闔」上眼睛：ㄏㄜˊ」
        self.assertIsNone(zh_words.bad_item("「ㄏㄜˊ」上眼睛：___", ["闔"], "zh_phonetic", self.bank))
        self.assertIsNone(zh_words.bad_item("洋「溢」：___", ["ㄧˋ"], "zh_phonetic", self.bank))
        self.assertIn("課本注釋", zh_words.bad_item("樹「梢」：___", ["樹木頂端的葉子"], "zh_annotation", self.bank))

    def test_service_checks_and_duplicates(self):
        svc = ExamService()
        svc.prompt.word_bank = self.bank
        self.assertIn("說明", svc._bad_format(word_exam("請根據課文回答：「巒」：___", "ㄌㄨㄢˊ", "zh_phonetic"), "fill"))
        self.assertIsNone(svc._bad_format(word_exam("「闔」上眼睛：___", "ㄏㄜˊ", "zh_phonetic"), "fill"))
        a = word_exam("「闔」上眼睛：___", "ㄏㄜˊ", "zh_phonetic")
        b = word_exam("「闔」上眼睛：___", "閉合", "zh_annotation")
        c = word_exam("「ㄏㄜˊ」上眼睛：___", "闔", "zh_phonetic")
        self.assertIsNone(ExamService._duplicate_of(b, [a]))   # 國字注音和注釋可以考同一個詞（課次卷就是這樣）
        self.assertEqual(ExamService._duplicate_of(c, [a]), 1)   # 同一種裡同一個字：重複
        self.assertIsNone(svc._copied_example(a))   # 和出版社試卷一樣不算照抄


class ChineseGroup(unittest.TestCase):
    POEM = "來了！來了！從山坡上輕輕地爬下來了。來了！來了！從椰子樹梢上輕輕地爬下來了。撒了滿天的珍珠和一枚又大又亮的銀幣。"

    def test_textbook_passage_rejected(self):
        svc = ExamService()
        svc._book = "【第1課 夏夜】\n" + self.POEM + "朦朧地，山巒靜靜地睡了！"
        self.assertEqual(svc._bad_context(self.POEM, [], group_type="zh_reading_group"), ExamService.ZH_OWN_TEXT)
        other = "白鷺鷥是不是很好學，我沒有直接問過牠們；牠們脖子細長，腳也很細很長，總是把自己雕成一個大問號。（自編）"
        self.assertIsNone(svc._bad_context(other, [], group_type="zh_reading_group"))
        svc._book = ""   # 老師上傳的教材：不檢查（可能就是要用那篇文章出題組）
        self.assertIsNone(svc._bad_context(self.POEM, [], group_type="zh_reading_group"))


class Simplified(unittest.TestCase):
    """實測 12/17：Llama 出「下列何者與「闔」字的讀音相同？（A）合（B）關（C）闭（D）開」答 C，驗算的 AI 說對"""

    def single(self, explanation="闔，音ㄏㄜˊ"):
        return ExamEntity(stem_text="下列選項中，何者與「闔」字的讀音相同？", options_data=["合", "關", "闭", "開"],
                          answer_text="C", explanation_text=explanation, content={})

    def test_non_big5(self):
        self.assertEqual(non_big5("闔上眼睛，闭上嘴說话"), ["闭", "话"])
        self.assertEqual(non_big5("「闔」上眼睛：ㄏㄜˊ，朦朧、山巒、蟈蟈，Hello！"), [])

    def test_chinese_question_rejected(self):
        svc = ExamService()
        svc._zh = True
        self.assertIn("簡體字", svc._bad_format(self.single(), "single"))
        self.assertIn("簡體字", svc._bad_format(word_exam("「闔」上眼睛：___", "闭合", "zh_annotation"), "fill"))
        self.assertIn("簡體字", svc._bad_context("这是一首自编的短诗。", [], group_type="zh_reading_group"))
        svc._zh = False   # 其他科目不在這裡擋
        self.assertNotIn("簡體字", svc._bad_format(self.single(), "single") or "")


# 出版社試卷題組的排法（文章是自己寫的，不是出版社的原文）：文章從「(一)」開始、每段縮排，最後一行是出處
GROUP_PAPER = """五、題組：10 分（每題 2.5 分）

(一)巷口的麵攤開了三十年，老闆每天清晨四點就起床熬湯。

有人問他為什麼不多請一個幫手，他笑著說：「湯要自己顧，味道才不會跑掉。」

    後來兒子接手，第一天就把湯熬焦了。老闆沒有罵他，只說：「明天再來，湯會記得你的用心。」兒子從此每天四點起床，一年後，熟客都說湯的味道又回來了。

（改寫自王小明  麵攤的早晨）

（  B  ）1. 根據本文，老闆為什麼不請幫手？

(A)捨不得花錢　(B)想自己顧好湯的味道　(C)找不到人　(D)兒子不願意

(二)海邊的燈塔守了一百年，每天晚上都亮著。燈塔管理員說，燈不是為自己點的，是為還在海上的人點的；只要有一艘船看見它，平安回到港口，這一晚就沒有白亮。他退休那天，把鑰匙交給年輕人，只交代一句話：「別讓燈熄了。」

（節選自李大華  燈塔）
"""

# 雙欄排版：(二) 跑到 (一) 前面，出處可能接錯，不收
MIXED_PAPER = """(二)這段文字其實是第二篇文章，因為排版跑到前面來了，內容很長很長很長，一直寫一直寫，寫到超過一百個字為止，還要再寫一些，再寫一些，再寫一些，再寫一些，再寫一些，再寫一些，再寫一些，再寫一些。
(一)這是第一篇文章，內容也要寫得夠長才行，一直寫一直寫，寫到超過一百個字為止，還要再寫一些，再寫一些，再寫一些，再寫一些，再寫一些，再寫一些，再寫一些，再寫一些，再寫一些。
（改寫自某人  某篇）
"""


class OutsidePassages(unittest.TestCase):
    """老師說考卷的題組都是找課外的真實作品，不會自己寫：國文閱讀題組只能用出版社試卷選過的文章"""

    def setUp(self):
        self.pool = zh_passages.parse_passages(GROUP_PAPER)

    def test_parse(self):
        self.assertEqual([p["cite"] for p in self.pool], ["改寫自王小明 麵攤的早晨", "節選自李大華 燈塔"])
        self.assertTrue(self.pool[0]["text"].startswith("巷口的麵攤開了三十年"))
        self.assertIn("\n後來兒子接手", self.pool[0]["text"])   # 縮排開頭是新的一段
        self.assertNotIn("(A)", self.pool[0]["text"])
        self.assertEqual(zh_passages.parse_passages(MIXED_PAPER), [])

    def test_match(self):
        second = self.pool[1]
        self.assertIs(zh_passages.match("第 2 篇", self.pool), second)
        self.assertIs(zh_passages.match("第二篇（節選自李大華 燈塔）", self.pool), second)
        self.assertIs(zh_passages.match(second["text"][:80], self.pool), second)
        self.assertIsNone(zh_passages.match("第 3 篇", self.pool))
        self.assertIsNone(zh_passages.match("夏天的晚上，螢火蟲提著燈籠在田邊散步，青蛙在池塘裡唱歌，大家都很快樂。（自編）", self.pool))

    def test_service_uses_original_text(self):
        svc = ExamService()
        svc.prompt.outside_texts = self.pool
        svc._book = "【第1課 夏夜】課文內容"
        full = svc._outside_context("第 1 篇", "zh_reading_group", [])
        self.assertEqual(full, zh_passages.full_text(self.pool[0]))
        self.assertTrue(full.endswith("（改寫自王小明 麵攤的早晨）"))
        self.assertIsNone(svc._bad_context(full, [], group_type="zh_reading_group"))
        self.assertEqual(svc._bad_context("巷口有一家麵攤，老闆很認真。（自編）", [], group_type="zh_reading_group"), ExamService.NOT_OUTSIDE)
        # 第一篇被前面的題組用掉了：清單重新編號，「第 1 篇」變成燈塔那篇
        self.assertEqual(svc._outside_context("第 1 篇", "zh_reading_group", [full]), zh_passages.full_text(self.pool[1]))
        self.assertEqual(svc._outside_context("第 1 篇", "en_reading_group", []), "第 1 篇")   # 其他題組不換

    def test_copied_answer(self):
        """正確選項照抄文章（找原句就答得出來）要重寫；四個選項都是原句的「哪一句」題不算"""
        ctx = zh_passages.full_text(self.pool[0])
        copy = {"options": ["A. 很懶惰", "B. 湯要自己顧，味道才不會跑掉", "C. 很愛錢", "D. 不喜歡兒子"], "answer": "B"}
        self.assertEqual(ExamService._copied_answer(copy, ctx), "湯要自己顧味道才不會跑掉")
        own = {"options": ["A. 捨不得花錢", "B. 想親自把關湯的品質", "C. 找不到人", "D. 兒子不願意"], "answer": "B"}
        self.assertIsNone(ExamService._copied_answer(own, ctx))
        which = {"options": ["A. 老闆每天清晨四點就起床熬湯", "B. 明天再來，湯會記得你的用心", "C. 兒子從此每天四點起床",
                             "D. 熟客都說湯的味道又回來了"], "answer": "B"}
        self.assertIsNone(ExamService._copied_answer(which, ctx))

    def test_group_rewrites_copied_answer(self):
        """AI 第一次正確選項照抄文章：帶著原因整組重寫；context 寫「第 1 篇」存成原文＋出處"""
        svc = ExamService()
        svc.prompt.outside_texts = self.pool
        svc._book, svc._zh = "【第1課 夏夜】課文內容", True
        def group(opts):
            return json.dumps({"context": "第 1 篇", "questions": [
                {"type": "single", "stem": "老闆為什麼不請幫手？", "options": opts, "answer": "B", "explanation": "見第一段"}]},
                ensure_ascii=False)
        replies = [group(["A. 很懶惰", "B. 湯要自己顧，味道才不會跑掉", "C. 很愛錢", "D. 不喜歡兒子"]),
                   group(["A. 捨不得花錢", "B. 想親自把關湯的品質", "C. 找不到人", "D. 兒子不願意"])]
        prompts = []

        class FakeAI:
            provider, chosen = "cloudflare", False

            def generate_batch(self, system, user, *a, **k):
                prompts.append(user)
                return replies[len(prompts) - 1]
        svc.ai = FakeAI()
        svc._verify = lambda *a, **k: [None]
        req = ExamGenerateReq(subject="國文", grade="國一", topic="夏夜", questionCount=1, documentContext="課文內容",
                              textbook=True)
        sec = ExamSectionEntry(kind="group", type="single", groupType="zh_reading_group", groupSizes=[1])
        ctx, items, _ = svc._group_with_retry(req, sec, ["single"], 1, [], [])
        self.assertEqual(len(prompts), 2)
        self.assertIn("一字不差抄來的", prompts[1])
        self.assertEqual(ctx, zh_passages.full_text(self.pool[0]))
        self.assertIn("想親自把關湯的品質", items[0])

    def test_no_passage_no_ai_call(self):
        svc = ExamService()
        svc.prompt.outside_texts = []
        svc._book = "【第1課 夏夜】課文內容"

        class NoAI:
            provider = "cloudflare"

            def generate_batch(self, *a, **k):
                raise AssertionError("沒有課外文章時不可以叫 AI 自己找文章")
        svc.ai = NoAI()
        req = ExamGenerateReq(subject="國文", grade="國一", topic="夏夜", questionCount=2, documentContext="課文內容",
                              textbook=True)
        sec = ExamSectionEntry(kind="group", type="single", groupType="zh_reading_group", groupSizes=[2])
        self.assertIsNone(svc._group_with_retry(req, sec, ["single", "single"], 1, [], []))
        self.assertIn("找不到可以用的課外文章", svc._group_fail)

    def test_prompt_lists_passages(self):
        p = PromptService()
        p.outside_texts = self.pool
        text = p.build_group_user_prompt("國文", "國一", "夏夜", "zh_reading_group", None, None, ["single"] * 2,
                                         "課文內容", None, concise=True)
        self.assertIn("第 1 篇（改寫自王小明 麵攤的早晨）", text)
        self.assertIn("語意理解", text)
        self.assertNotIn("context 控制在 250 字以內", text)   # 原文照用，不限字數
        used = p.build_group_user_prompt("國文", "國一", "夏夜", "zh_reading_group", None, None, ["single"] * 2,
                                         "課文內容", None, avoid_contexts=[zh_passages.full_text(self.pool[0])])
        self.assertNotIn("麵攤的早晨）：", used)
        self.assertIn("第 1 篇（節選自李大華 燈塔）", used)


class ChinesePrompts(unittest.TestCase):
    def test_single_ways_rotate(self):
        p = PromptService()
        first = p.zh_single_block("國文", "single", None, 3)
        second = p.zh_single_block("國文", "single", None, 2)
        self.assertIn(ZH_SINGLE_WAYS[0], first)
        self.assertIn(ZH_SINGLE_WAYS[3], second)
        self.assertEqual(p.zh_single_block("數學", "single", None, 3), "")
        self.assertEqual(p.zh_single_block("國文", "fill", "zh_phonetic", 3), "")

    def test_word_bank_in_prompt(self):
        p = PromptService()
        p.word_bank = zh_words.parse_bank(PAPER)
        p.syllabus_choices = syl.entries("國文")
        text = p.build_batch_user_prompt("國文", "國一", "夏夜", 3, "課文", "fill", 2, None, "zh_phonetic")
        self.assertIn("明鏡高「ㄒㄩㄢˊ」：懸", text)
        self.assertNotIn("樹「梢」", text)   # 注釋清單不放進國字注音的題目
        self.assertNotIn("【課綱代碼】", text)   # 國字注音的課綱由程式指定
        self.assertIn("【課綱代碼】", p.build_batch_user_prompt("國文", "國一", "夏夜", 3, "課文", "single", 2, None))

    def test_reading_group_prompt_uses_outside_text(self):
        p = PromptService()
        text = p.build_group_user_prompt("國文", "國一", "夏夜", "zh_reading_group", None, None, ["single"] * 3,
                                         "課文內容", None)
        self.assertIn("課外", text)
        self.assertIn("題材不可以用這裡的文字", text)


if __name__ == "__main__":
    unittest.main()
