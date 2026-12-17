# ======================================================================
# 檔案：backend-py/services/slot_finder.py
# 這是什麼：「接新學生」的時段計算（純程式，不叫 AI、不連網路）。AI 助理的 calendar/find_new_student_slots 用它。
#   給它：要看哪幾天、老師這幾天的行程（TeaTime 的課＋Google 日曆，每個行程知道的話附地點）、
#         每一段路要幾分鐘（前一個行程的地點 → 上課地點、上課地點 → 下一個行程的地點）
#   它算：每一天哪些時間可以開始上課（不撞行程、前面的行程結束後趕得到、上完趕得上下一個行程），
#         再依星期幾合起來：每週都可以的時段、只有幾週可以的、都不行的（和原因）
# 為什麼用程式算：時間加減、比大小交給 AI 很容易算錯（以前「幾點能不能排」也是改成程式算，見 list_classes 的 askedTime）。
#   AI 只負責把結論講給老師聽；畫面上的時段圖也是用這裡算好的資料畫的。
# 時間都用台灣時間的「當天第幾分鐘」（0～1440）計算，給老師看的字串用 HH:MM。
# ======================================================================
"""接新學生：算每週哪幾天、哪些時段排得進一堂課（扣掉行程和交通時間）。"""
from dataclasses import dataclass
from datetime import date, datetime, time, timedelta
from typing import Callable

from mcp_servers.common import TAIPEI

WEEK = "一二三四五六日"
STEP = 15            # 每 15 分鐘試一個開始時間
GUESS_MINUTES = 30   # 不知道行程在哪、或算不到交通時間時，先抓的交通時間


@dataclass
class Busy:
    """老師已經有的一個行程。start／end 是有時區的 datetime；place 是地點（地址或地名），None＝不知道在哪。"""
    start: datetime
    end: datetime
    label: str
    place: str | None = None
    source: str = "event"   # class（TeaTime 的課）／event（Google 日曆行程，有地點）／busy（Google 只有忙碌時段）


# travel(地點) → (分鐘, 怎麼來的)。怎麼來的：maps（Google 地圖算的）、same（同一個地方）、
#   guess（行程沒寫地點，先抓 GUESS_MINUTES）、nomaps（沒辦法問 Google 地圖）、noroute（地圖查不到路線）
Travel = Callable[[str | None], tuple[int, str]]


def hm(m: int) -> str:
    return f"{m // 60:02d}:{m % 60:02d}"


def md(d: date) -> str:
    return f"{d.month}/{d.day}（{WEEK[d.weekday()]}）"


def parse_hm(text: str, default: int) -> int:
    """「17:00」「17」→ 分鐘；看不懂就用 default。"""
    try:
        h, _, m = str(text or "").strip().partition(":")
        v = int(h) * 60 + int(m or 0)
        return v if 0 <= v <= 24 * 60 else default
    except ValueError:
        return default


def _day_spans(day: date, busy: list[Busy]) -> list[tuple[int, int, Busy]]:
    d0 = datetime.combine(day, time(0), TAIPEI)
    d1 = d0 + timedelta(days=1)
    out = []
    for b in busy:
        if b.start < d1 and b.end > d0:
            s = max(0, int((b.start - d0).total_seconds() // 60))
            e = min(24 * 60, -int(-(b.end - d0).total_seconds() // 60))  # 結束時間無條件進位到分鐘
            if e > s:
                out.append((s, e, b))
    return sorted(out, key=lambda x: (x[0], x[1]))


def plan_day(day: date, busy: list[Busy], *, minutes: int, earliest: int, latest: int,
             travel_in: Travel, travel_out: Travel) -> dict:
    """一天：哪些時間可以開始上課。回傳畫圖用的資料（行程、交通、可以上課的區間）和每個開始時間的細節。"""
    spans = _day_spans(day, busy)
    ok: dict[int, dict] = {}
    clash, late = set(), set()   # 不行的原因：撞到的行程、交通趕不上的行程
    for t in range(earliest, latest - minutes + 1, STEP):
        e = t + minutes
        hit = [sp for sp in spans if sp[0] < e and sp[1] > t]
        if hit:
            clash.update(id(sp[2]) for sp in hit)
            continue
        prev = max((sp for sp in spans if sp[1] <= t), key=lambda sp: sp[1], default=None)
        nxt = min((sp for sp in spans if sp[0] >= e), key=lambda sp: sp[0], default=None)
        tin = travel_in(prev[2].place) if prev else None
        tout = travel_out(nxt[2].place) if nxt else None
        if prev and prev[1] + tin[0] > t:
            late.add(id(prev[2]))
            continue
        if nxt and e + tout[0] > nxt[0]:
            late.add(id(nxt[2]))
            continue
        ok[t] = {"prev": prev, "next": nxt, "in": tin, "out": tout}

    # 連續的開始時間合成一段（畫圖：綠色＝這段時間裡都可以上課）
    windows, travel_blocks = [], []
    for t in sorted(ok):
        if windows and t - windows[-1][1] == STEP:
            windows[-1][1] = t
        else:
            windows.append([t, t])
    for first, last in windows:
        a, b = ok[first], ok[last]
        if a["prev"] and a["in"][0] > 0:
            s = a["prev"][1]
            travel_blocks.append({"from": s, "to": s + a["in"][0], "minutes": a["in"][0], "how": a["in"][1],
                                  "text": _travel_text(a["prev"][2], a["in"], "過來")})
        if b["next"] and b["out"][0] > 0:
            e = b["next"][0]
            travel_blocks.append({"from": e - b["out"][0], "to": e, "minutes": b["out"][0], "how": b["out"][1],
                                  "text": _travel_text(b["next"][2], b["out"], "趕去")})
    seen, blocks = set(), []
    for x in travel_blocks:
        k = (x["from"], x["to"])
        if k not in seen:
            seen.add(k)
            blocks.append(x)

    why = ""
    if not ok:
        inside = [sp for sp in spans if sp[0] < latest and sp[1] > earliest]
        listed = "、".join(f"{hm(s)}–{hm(e)} {b.label}" for s, e, b in inside[:3])
        if not inside:
            why = f"{hm(earliest)}–{hm(latest)} 排不下 {minutes} 分鐘"
        elif late:
            why = f"{listed}，加上交通時間排不下 {minutes} 分鐘"
        else:
            why = f"{listed}"
    return {
        "date": day.isoformat(), "label": md(day), "weekday": day.weekday(), "window": [earliest, latest],
        "busy": [{"from": s, "to": e, "label": b.label, "place": b.place, "source": b.source} for s, e, b in spans],
        "travel": blocks,
        "free": [{"from": f, "to": l + minutes, "firstStart": f, "lastStart": l} for f, l in windows],
        "why": why, "_ok": ok,
    }


def _travel_text(b: Busy, tr: tuple[int, str], verb: str) -> str:
    where = f"「{b.place}」" if b.place else f"「{b.label}」"
    if tr[1] == "same":
        return f"{where}就在這裡，不用移動"
    if tr[1] == "guess":
        return f"{b.label}沒有寫地點，交通先抓 {tr[0]} 分鐘"
    if tr[1] in ("nomaps", "noroute"):
        return f"從{where}的交通時間算不到，先抓 {tr[0]} 分鐘" if verb == "過來" else f"到{where}的交通時間算不到，先抓 {tr[0]} 分鐘"
    return f"從{where}過來約 {tr[0]} 分鐘" if verb == "過來" else f"上完到{where}約 {tr[0]} 分鐘"


def _nice(starts: list[int], minutes: int) -> int:
    """建議的開始時間：最早可以的時間；不是整點或半點的話，往後找最近的整點／半點（還在可以的時間裡才換）。"""
    first = starts[0]
    for t in starts:
        if t % 30 == 0:
            return t if t - first <= 30 else first
    return first


def _prev_text(info: dict, mode_label: str, from_home: tuple | None) -> str:
    prev, tin = info["prev"], info["in"]
    if not prev:
        if from_home and from_home[1] == "same":
            return "前面沒有行程（在家裡上）"
        if from_home and from_home[1] == "maps":
            return f"前面沒有行程（從家裡出發，{mode_label}約 {from_home[0]} 分鐘）"
        return "前面沒有行程（從家裡出發）"
    s, e, b = prev
    where = f"在「{b.place}」" if b.place else ""
    head = f"前面 {hm(e)} {where}{'（' + b.label + '）' if where else b.label + '結束'}"
    if tin[1] == "same":
        return head + "，就在這裡上，不用移動"
    if tin[1] == "maps":
        return head + f"，{mode_label}過去約 {tin[0]} 分鐘"
    if tin[1] == "guess":
        return head + f"（行程沒有寫地點，交通先抓 {tin[0]} 分鐘）"
    return head + f"（交通時間算不到，先抓 {tin[0]} 分鐘）"


def _next_text(info: dict, mode_label: str) -> str:
    nxt, tout = info["next"], info["out"]
    if not nxt:
        return "後面沒有行程"
    s, e, b = nxt
    where = f"「{b.place}」" if b.place else b.label
    if tout[1] == "same":
        return f"後面 {hm(s)} {b.label} 也在這裡"
    if tout[1] == "maps":
        return f"後面 {hm(s)} 要到{where}（{b.label}），{mode_label}約 {tout[0]} 分鐘，來得及"
    return f"後面 {hm(s)} {b.label}，交通先抓 {tout[0]} 分鐘，來得及"


def plan(days: list[date], busy: list[Busy], *, minutes: int, earliest_weekday: int, earliest_weekend: int,
         latest: int, travel_in: Travel, travel_out: Travel, mode_label: str = "",
         from_home: tuple[int, str] | None = None) -> dict:
    """好幾週：每一天算好，再依星期幾合起來給建議。回傳 {days, suggestions, summary}。
    from_home：從家裡到上課地點要多久（那天前面沒有行程時，排推薦順序、寫說明用；None＝不知道）。"""
    out_days = []
    for d in days:
        earliest = earliest_weekend if d.weekday() >= 5 else earliest_weekday
        out_days.append(plan_day(d, busy, minutes=minutes, earliest=earliest, latest=latest,
                                 travel_in=travel_in, travel_out=travel_out))

    suggestions = []
    for wd in range(7):
        group = [x for x in out_days if x["weekday"] == wd]
        if not group:
            continue
        sets = [set(x["_ok"]) for x in group]
        common = sorted(set.intersection(*sets))
        name = f"週{WEEK[wd]}"
        dates = [x["label"] for x in group]
        if common:
            t = _nice(common, minutes)
            # 每週都能排的時段中，這個開始時間連續可以排到多晚
            last = t
            while last + STEP in common:
                last += STEP
            info = group[0]["_ok"][t]
            text = (f"{name} {hm(t)}–{hm(t + minutes)}"
                    + (f"（最早 {hm(common[0])} 就能開始）" if common[0] < t else "")
                    + (f"，最晚 {hm(last)} 開始也可以" if last > t else "")
                    + f"：{_prev_text(info, mode_label, from_home)}；{_next_text(info, mode_label)}。"
                    + (f"{len(group)} 週都可以（{'、'.join(dates)}）" if len(group) > 1 else f"{dates[0]} 可以"))
            # 推薦順序用：過去要多久（前面沒有行程就是從家裡出發；不知道住哪就先抓 GUESS_MINUTES）
            trip = info["in"][0] if info["prev"] else (from_home[0] if from_home else GUESS_MINUTES)
            suggestions.append({"weekday": name, "status": "all", "start": hm(t), "end": hm(t + minutes),
                                "latestStart": hm(last), "travelMinutes": trip,
                                "okDates": dates, "badDates": [], "text": text})
            continue
        # 每週都能排的時間沒有：找最多週可以的開始時間
        count: dict[int, int] = {}
        for s in sets:
            for t in s:
                count[t] = count.get(t, 0) + 1
        if count:
            n = max(count.values())
            t = _nice(sorted(k for k, v in count.items() if v == n), minutes)
            good = [x for x in group if t in x["_ok"]]
            bad = [x for x in group if t not in x["_ok"]]
            bad_text = "；".join(f"{x['label']}" + (f"不行：{x['why']}" if x["why"] else f"要改 {hm(min(x['_ok']))} 開始")
                                 for x in bad)
            suggestions.append({"weekday": name, "status": "some", "start": hm(t), "end": hm(t + minutes), "latestStart": hm(t),
                                "travelMinutes": None, "okDates": [x["label"] for x in good], "badDates": [x["label"] for x in bad],
                                "text": f"{name} {hm(t)}–{hm(t + minutes)} 只有 {'、'.join(x['label'] for x in good)} 可以；{bad_text}"})
        else:
            reasons = list(dict.fromkeys(x["why"] for x in group if x["why"]))
            suggestions.append({"weekday": name, "status": "none", "start": None, "end": None, "latestStart": None,
                                "travelMinutes": None, "okDates": [], "badDates": dates,
                                "text": f"{name} 排不下：" + "；".join(
                                    f"{x['label']} {x['why']}" for x in group if x["why"])[:300] if reasons else f"{name} 排不下"})

    # 最推薦的 3 個：每週都可以 → 交通最短（順路的排前面）→ 平日優先（家教多半排平日晚上，週末留給老師）→ 開始時間早
    ranked = sorted([s for s in suggestions if s["status"] == "all"],
                    key=lambda s: (s["travelMinutes"] or 0, WEEK.index(s["weekday"][1]) >= 5, parse_hm(s["start"], 0)))
    for i, s in enumerate(ranked[:3], 1):
        s["rank"] = i
    top = [s for s in ranked[:3]]
    none = [s["weekday"] for s in suggestions if s["status"] == "none"]
    some = [s["weekday"] for s in suggestions if s["status"] == "some"]
    if top:
        every = len(suggestions) == 7 and all(s["status"] == "all" for s in suggestions)
        summary = ("每天都排得進去，" if every else "") + "最推薦：" + "、".join(f"{s['weekday']} {s['start']}–{s['end']}" for s in top)
    else:
        summary = "接下來這幾週沒有每週都能固定排的時段"
    if some:
        summary += f"。{'、'.join(some)}只有部分週可以"
    if none:
        summary += f"。{'、'.join(none)}排不下"
    for x in out_days:
        x.pop("_ok", None)
    return {"days": out_days, "suggestions": suggestions, "summary": summary + "。"}
