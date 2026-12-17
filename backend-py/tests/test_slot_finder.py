# ======================================================================
# 檔案：backend-py/tests/test_slot_finder.py
# 這是什麼：「接新學生」時段計算的測試（services/slot_finder.py，不連網路、不叫 AI）。
#   情境：老師平日在學校上課到 17:00（輔仁大學），新學生在新莊的咖啡廳上課，從學校過去 30 分鐘。
# 怎麼跑（在 backend-py 資料夾）：python -m unittest tests.test_slot_finder -v
# ======================================================================
import os as _os
_os.environ["ATP_API_KEY"] = ""   # 測試不可以花老師的錢：清空付費 AI 金鑰（.env 不會蓋掉已經設定的值）
import unittest
from datetime import date, datetime, time, timedelta

from mcp_servers.common import TAIPEI
from services import slot_finder as sf

MON = date(2026, 12, 21)   # 週一
SCHOOL = "輔仁大學"
CAFE = "路易莎 新莊中正店"


def at(d: date, h: int, m: int = 0) -> datetime:
    return datetime.combine(d, time(h, m), TAIPEI)


def school_days(weeks=2):
    """每個平日 08:00–17:00 在學校"""
    out = []
    for i in range(weeks * 7):
        d = MON + timedelta(days=i)
        if d.weekday() < 5:
            out.append(sf.Busy(at(d, 8), at(d, 17), "學校上課", SCHOOL))
    return out


def maps(table):
    """假的 Google 地圖：{地點: 分鐘}；沒寫地點就照 slot_finder 的規則先抓"""
    def f(place):
        if not place:
            return sf.GUESS_MINUTES, "guess"
        if place == CAFE:
            return 0, "same"
        return table[place], "maps"
    return f


class SlotFinderTest(unittest.TestCase):
    def run_plan(self, busy, weeks=2, **kw):
        days = [MON + timedelta(days=i) for i in range(weeks * 7)]
        args = dict(minutes=90, earliest_weekday=17 * 60, earliest_weekend=9 * 60, latest=22 * 60,
                    travel_in=maps({SCHOOL: 30, "王小明家": 20}), travel_out=maps({SCHOOL: 30, "王小明家": 20}), mode_label="騎機車")
        args.update(kw)
        return sf.plan(days, busy, **args)

    def test_after_school_needs_travel_time(self):
        """學校 17:00 下課、過去 30 分鐘：最早 17:30 開始（不是 17:00）"""
        r = self.run_plan(school_days())
        mon = next(s for s in r["suggestions"] if s["weekday"] == "週一")
        self.assertEqual(mon["status"], "all")
        self.assertEqual(mon["start"], "17:30")
        self.assertEqual(mon["end"], "19:00")
        self.assertEqual(mon["latestStart"], "20:30")   # 22:00 要下課
        self.assertIn("輔仁大學", mon["text"])
        self.assertIn("30 分鐘", mon["text"])
        day = r["days"][0]
        self.assertEqual(day["travel"][0]["from"], 17 * 60)     # 交通從 17:00 開始畫
        self.assertEqual(day["travel"][0]["to"], 17 * 60 + 30)
        self.assertEqual(day["free"][0]["firstStart"], 17 * 60 + 30)

    def test_next_appointment_and_travel(self):
        """週二 19:30 要到王小明家上課（從咖啡廳過去 20 分鐘）：17:30 開始上 90 分鐘會到 19:00，趕得上；再晚就趕不上"""
        busy = school_days(1) + [sf.Busy(at(MON + timedelta(days=1), 19, 30), at(MON + timedelta(days=1), 21), "王小明的數學課", "王小明家", "class")]
        r = self.run_plan(busy, weeks=1)
        tue = r["days"][1]
        # 30 分鐘一格：只有 17:30 可以（18:00 開始會 19:30 下課，再 20 分鐘就 19:50，趕不上）
        self.assertEqual([(f["firstStart"], f["lastStart"]) for f in tue["free"]], [(17 * 60 + 30, 17 * 60 + 30)])
        self.assertTrue(any(t["from"] == 19 * 60 + 10 and t["to"] == 19 * 60 + 30 for t in tue["travel"]))

    def test_some_weeks_only(self):
        """第二週的週三晚上有事：週三變成「只有部分週可以」，並說哪一天不行"""
        wed2 = MON + timedelta(days=9)
        busy = school_days() + [sf.Busy(at(wed2, 17), at(wed2, 22), "系上聚餐", "新莊 某餐廳")]
        r = self.run_plan(busy, travel_in=maps({SCHOOL: 30, "新莊 某餐廳": 10}), travel_out=maps({SCHOOL: 30, "新莊 某餐廳": 10}))
        wed = next(s for s in r["suggestions"] if s["weekday"] == "週三")
        self.assertEqual(wed["status"], "some")
        self.assertIn("12/30（三）", wed["text"])
        self.assertIn("系上聚餐", wed["text"])
        self.assertIn("週三只有部分週可以", r["summary"])

    def test_unknown_place_uses_guess_and_says_so(self):
        """Google 日曆只有忙碌時段（不知道在哪）：交通先抓 30 分鐘，文字要寫出來"""
        busy = [sf.Busy(at(MON, 8), at(MON, 17), "Google 日曆有事", None, "busy")]
        r = self.run_plan(busy, weeks=1)
        mon = next(s for s in r["suggestions"] if s["weekday"] == "週一")
        self.assertEqual(mon["start"], "17:30")
        self.assertIn("沒有寫地點", mon["text"])

    def test_whole_evening_busy(self):
        busy = [sf.Busy(at(MON, 16), at(MON, 22), "打工", "某地")]
        r = self.run_plan(busy, weeks=1, travel_in=maps({"某地": 10}), travel_out=maps({"某地": 10}))
        mon = next(s for s in r["suggestions"] if s["weekday"] == "週一")
        self.assertEqual(mon["status"], "none")
        self.assertIn("打工", mon["text"])
        self.assertIn("週一排不下", r["summary"])

    def test_weekend_starts_morning_and_ranked(self):
        ranked = lambda r: [s["weekday"] for s in sorted((s for s in r["suggestions"] if s.get("rank")), key=lambda s: s["rank"])]
        # 不知道住哪：週末從家裡出發也先抓 30 分鐘，和平日從學校過去一樣遠 → 平日優先
        r = self.run_plan(school_days(1), weeks=1)
        sat = next(s for s in r["suggestions"] if s["weekday"] == "週六")
        self.assertEqual(sat["start"], "09:00")
        self.assertEqual(ranked(r), ["週一", "週二", "週三"])
        # 家裡離上課地點只要 10 分鐘：週末比平日從學校過去（30 分鐘）近，排前面，說明也寫出從家裡過去多久
        r = self.run_plan(school_days(1), weeks=1, from_home=(10, "maps"))
        self.assertEqual(ranked(r), ["週六", "週日", "週一"])
        self.assertIn("從家裡出發，騎機車約 10 分鐘", next(s for s in r["suggestions"] if s["weekday"] == "週六")["text"])

    def test_round_to_half_hour(self):
        """17:00 下課、過去 20 分鐘：最早 17:20 → 只排整點、半點，所以是 17:30"""
        busy = [sf.Busy(at(MON, 8), at(MON, 17), "學校上課", SCHOOL)]
        r = self.run_plan(busy, weeks=1, travel_in=maps({SCHOOL: 20}), travel_out=maps({SCHOOL: 20}))
        self.assertEqual(next(s for s in r["suggestions"] if s["weekday"] == "週一")["start"], "17:30")
        busy = [sf.Busy(at(MON, 8), at(MON, 17), "學校上課", SCHOOL)]
        r = self.run_plan(busy, weeks=1, travel_in=maps({SCHOOL: 40}), travel_out=maps({SCHOOL: 40}))
        mon = next(s for s in r["suggestions"] if s["weekday"] == "週一")
        self.assertEqual(mon["start"], "18:00")   # 17:40 才到，下一個整點、半點是 18:00
        self.assertNotIn("最早", mon["text"])

    def test_only_whole_and_half_hours(self):
        """老師設 17:10 起、行程 18:05 結束：開始時間、可以上課的區間都只會是 :00、:30（不會出現 13:25 那種）"""
        busy = [sf.Busy(at(MON, 17, 40), at(MON, 18, 5), "開會", SCHOOL)]
        r = self.run_plan(busy, weeks=1, earliest_weekday=17 * 60 + 10, earliest_weekend=9 * 60 + 5,
                          travel_in=maps({SCHOOL: 10}), travel_out=maps({SCHOOL: 10}))
        for d in r["days"]:
            for f in d["free"]:
                self.assertEqual((f["firstStart"] % 30, f["lastStart"] % 30), (0, 0), d["label"])
        for s in r["suggestions"]:
            if s["start"]:
                self.assertIn(s["start"][3:], ("00", "30"))
                self.assertIn(s["latestStart"][3:], ("00", "30"))
        self.assertEqual(r["days"][0]["free"][0]["firstStart"], 18 * 60 + 30)   # 18:05 + 10 分鐘 → 18:30


class TravelRequestTest(unittest.TestCase):
    """送給 Google Routes API 的內容（不真的連網）。"""

    def _body(self, mode):
        from unittest import mock
        from services import travel
        travel._route_cache.clear()
        resp = mock.Mock(ok=True)
        resp.json.return_value = [{"originIndex": 0, "destinationIndex": 0, "duration": "600s", "condition": "ROUTE_EXISTS"}]
        with mock.patch.object(travel, "api_key", return_value="test-key"), \
                mock.patch.object(travel.requests, "post", return_value=resp) as post:
            got, err = travel.travel_minutes(["輔仁大學"], ["新北市新莊區中正路285號"], mode,
                                             datetime(2030, 1, 7, 9, 0))
        self.assertEqual((got, err), ({(0, 0): 10}, ""))
        return post.call_args.kwargs["json"]

    def test_departure_time_only_for_transit(self):
        # 機車／開車帶出發時間 Google 會回 400（Timestamp cannot be set for TRAFFIC_UNAWARE），實測過
        self.assertEqual(self._body("transit")["departureTime"], "2030-01-07T09:00:00Z")
        for mode in ("scooter", "drive", "walk", "bicycle"):
            body = self._body(mode)
            self.assertNotIn("departureTime", body, mode)
            self.assertNotIn("routingPreference", body, mode)  # 即時路況是 Pro 等級，免費量少一半


if __name__ == "__main__":
    unittest.main()
