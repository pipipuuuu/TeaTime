# ======================================================================
# 檔案：backend-py/tests/test_demo_practice.py
# 這是什麼：王大同「針對弱點出題」demo 題目（services/demo_practice.py、data/demo_practice.json）的測試，不連網路、不叫 AI：
#   只有 s03＋同樣的觀念和題型才用事先出好的題目；存進題庫是新的一份，按兩次不會變兩份；重設示範資料會刪掉。
# 怎麼跑（在 backend-py 資料夾）：python -m unittest tests.test_demo_practice -v
# ======================================================================
import os as _os
_os.environ["ATP_API_KEY"] = ""   # 測試不可以花老師的錢：清空付費 AI 金鑰（.env 不會蓋掉已經設定的值）
import unittest

from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

import models  # noqa
from database import Base
from models import ExamEntity
from schemas import ExamSectionEntry
from services import demo_practice as dp

# 前端 WeakPractice.jsx 的 PRESETS（s03）送出來的題型
SECTIONS = [
    ExamSectionEntry(kind="single", title="單選題", type="single", subType="single", count=2, points=2),
    ExamSectionEntry(kind="group", title="題組題", type="single", subType="single", groupType="soc_source_group",
                     groupSizes=[2, 2], groupCount=2, points=2),
]
TOPICS = ["氣候圖判讀", "等高線判讀"]


class DemoPracticeTest(unittest.TestCase):
    def setUp(self):
        eng = create_engine("sqlite://")
        Base.metadata.create_all(eng)
        self.db = sessionmaker(bind=eng)()
        self.addCleanup(self.db.close)

    def test_only_this_student_and_settings(self):
        for t in TOPICS:
            self.assertIsNotNone(dp.match("s03", t, SECTIONS), t)
        self.assertIsNone(dp.match("s01", "氣候圖判讀", SECTIONS))      # 別的學生照常出題
        self.assertIsNone(dp.match(None, "氣候圖判讀", SECTIONS))       # 智能出題頁（沒帶學生）
        self.assertIsNone(dp.match("s03", "季風", SECTIONS))            # 沒準備的觀念
        more = [SECTIONS[0].model_copy(update={"count": 3}), SECTIONS[1]]
        self.assertIsNone(dp.match("s03", "氣候圖判讀", more))          # 多一題
        bigger = [SECTIONS[0], SECTIONS[1].model_copy(update={"groupSizes": [3, 3]})]
        self.assertIsNone(dp.match("s03", "氣候圖判讀", bigger))        # 題組每組 3 題
        # 題數 0 的大題（簡答 0 題）、標題、配分不影響
        zero = SECTIONS + [ExamSectionEntry(kind="single", title="簡答題", type="short", subType="short", count=0)]
        self.assertIsNotNone(dp.match("s03", "氣候圖判讀", zero))

    def test_prepared_questions_are_complete(self):
        """每個觀念 6 題：2 題單選＋2 組題組×2 題，都有答案、都驗算通過；單選題附程式畫的圖"""
        for t in TOPICS:
            qs = dp.match("s03", t, SECTIONS)["questions"]
            self.assertEqual(len(qs), 6, t)
            for q in qs:
                self.assertEqual(q["topic"], t)
                self.assertTrue(q["stem_text"] and q["answer_text"], q["stem_text"])
                self.assertEqual(len(q["options_data"]), 4, q["stem_text"])
                self.assertEqual(q["content"]["ai_check"]["status"], "ok", q["stem_text"])
            singles = [q for q in qs if not q["content"].get("group_id")]
            self.assertEqual(len(singles), 2, t)
            for q in singles:
                self.assertTrue(q["content"]["figure"]["image"].startswith("data:image/"), q["stem_text"])
            groups = {q["content"]["group_id"] for q in qs if q["content"].get("group_id")}
            self.assertEqual(len(groups), 2, t)

    def test_save_twice_keeps_one_copy_and_reset_clears(self):
        item = dp.match("s03", "氣候圖判讀", SECTIONS)
        first = dp.save(self.db, "t01", "氣候圖判讀", item)
        again = dp.save(self.db, "t01", "氣候圖判讀", item)
        self.assertEqual(len(again), 6)
        self.assertNotEqual(set(first), set(again))   # 每次都是新的 id
        mine = self.db.query(ExamEntity).filter(ExamEntity.teacher_id == "t01").all()
        self.assertEqual(len(mine), 6)                 # 按兩次題庫還是 6 題
        # 題庫照時間排（新的在前）時，第 1 題排最後（和真的出題一樣）
        order = [str(e.id) for e in sorted(mine, key=lambda e: e.created_at, reverse=True)]
        self.assertEqual(order[-1], again[0])
        # 別的老師、別的題目不會被動到
        self.db.add(ExamEntity(teacher_id="t01", topic="氣候圖判讀", stem_text="老師自己出的"))
        self.db.add(ExamEntity(teacher_id="t02", topic="氣候圖判讀", stem_text="別的老師"))
        self.db.commit()
        out = dp.result(item, again, 6)
        self.assertEqual(out["saved"], 6)
        self.assertEqual(out["ids"], again)
        self.assertTrue(out["verification"].get("checked"))
        self.assertEqual(dp.clear(self.db, "t01"), 6)
        self.db.commit()
        left = sorted(e.stem_text for e in self.db.query(ExamEntity).all())
        self.assertEqual(left, ["別的老師", "老師自己出的"])


if __name__ == "__main__":
    unittest.main()
