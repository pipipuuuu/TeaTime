# ======================================================================
# 檔案：backend-py/services/charts.py
# 這是什麼：程式出資料、程式畫圖（不叫 AI）。針對弱點出題的「氣候圖判讀」「等高線判讀」：
#   程式照子題出數字（make_climate：各月氣溫雨量／make_contour：山、山谷、地點在哪），照數字畫成 SVG，
#   存在題目的 content.figure（和讀圖出題的附圖同一個欄位，題目詳細、編輯、匯出排版都會印出來）。
#   好處：圖上的數字一定和題目一致；程式也會自己算出年溫差、最多雨月份、各地點海拔、坡度、山脊山谷、
#   河流流向，交給驗算的 AI 當標準答案對（多一道驗算）。
#   資料不合理（月份不是 12 個、地點超出地圖、等高線太少）就畫不出來，題目寫了「下圖」卻沒附圖會被擋下重出。
# ======================================================================
import base64
import math
import random
from typing import Dict, List, Optional, Tuple

NUM = {"type": "number"}
STR = {"type": "string"}

CHART_SCHEMAS = {
    "climate": {"type": "object", "properties": {
        "stations": {"type": "array", "items": {"type": "object", "properties": {
            "name": STR, "temps": {"type": "array", "items": NUM}, "rains": {"type": "array", "items": NUM}},
            "required": ["name", "temps", "rains"]}}},
        "required": ["stations"]},
    "contour": {"type": "object", "properties": {
        "interval": NUM, "base": NUM,
        "features": {"type": "array", "items": {"type": "object", "properties": {
            "kind": STR, "x": NUM, "y": NUM, "height": NUM, "radius": NUM, "stretch": NUM, "angle": NUM},
            "required": ["kind", "x", "y", "height", "radius"]}},
        "points": {"type": "array", "items": {"type": "object", "properties": {"name": STR, "x": NUM, "y": NUM},
                                              "required": ["name", "x", "y"]}},
        "river": {"type": "array", "items": {"type": "object", "properties": {"x": NUM, "y": NUM}, "required": ["x", "y"]}}},
        "required": ["interval", "features", "points"]},
}

CHART_NAMES = {"climate": "氣候圖", "contour": "等高線地形圖", "sci": "圖"}   # sci：自然科看圖題（sci_figures.py）

CHART_RULES = {
    "climate": (
        "chart 欄位寫氣候圖的資料：stations 寫 1 個測站（比較兩地的題目寫 2 個），每個測站寫 name（一律寫「甲地」「乙地」，"
        "不要寫真的地名：學生知道臺南是夏雨就不用讀圖了）、"
        "temps（1～12 月的月均溫，12 個數字，°C）、rains（1～12 月的月雨量，12 個數字，mm）。"
        "數字要合理（例如臺北冬天約 16°C、夏天約 30°C；冬雨型的地方冬天雨多）。"
        "問「哪個月最多雨」「哪一站年溫差較大」這類題目，答案要明顯（第一名和第二名差很多）。"),
    "contour": (
        "chart 欄位寫等高線地形圖的資料：座標都是 0～100（x 向東變大、y 向北變大），"
        "interval 是等高距（公尺，例如 50 或 100），base 是地圖上最低處的海拔；"
        "features 是地形，每個寫 kind（「山」「窪地」「山脊」「山谷」）、x、y、height（比周圍高或低幾公尺）、"
        "radius（範圍，10～45）、stretch（1 是圓的；山脊、山谷寫 2.5～3.5 的長條形）、angle（長條的方向，0 是東西向、90 是南北向）；"
        "山脊、山谷要放在一座大山的山坡上，長條方向順著山坡往下（從山頂往外），等高線才會彎成 V 字；"
        "points 寫題目要用的地點（name 用甲、乙、丙、丁，座標在 5～95 之間）；"
        "有河流的題目才寫 river（河流經過的點，3～8 個，沿著山谷畫）。"
        "等高線要有 4～15 條（最高處減 base 除以 interval）。"
        "地點要放在差很多的地方（問坡度就一個放在等高線很密的山坡、一個放在很疏的地方；問地形就放在明顯的山頂、山脊或山谷上；"
        "問高度差就把地點放在等高線上）。題幹不要寫地點的海拔或等高線長什麼樣子"
        "（例如「甲地海拔 800 公尺」「V 字尖端指向北方」），這些要學生自己從圖上讀。"),
}


def schema(kind: str) -> Optional[dict]:
    return CHART_SCHEMAS.get(kind)


def rule(kind: str) -> str:
    """出題提示詞：每題的圖程式已經畫好（考點裡列了圖上的事實），照事實出題"""
    if kind not in CHART_RULES:
        return ""
    name = CHART_NAMES[kind]
    return (f"\n【這份練習每一題都附一張程式已經畫好的{name}】每一題的圖上有什麼（資料和程式算好的事實），"
            "列在上面「這一批題目的考點」那一題的「這題的圖」裡。題目一定要根據那張圖出：答案要能從圖上讀出來，"
            "而且要和程式算好的事實一致（程式會照事實再算一次答案，對不上就重出）；不要問圖上沒有的東西。"
            f"題幹寫「下圖是…的{name}」，讓學生自己讀圖：不要在題幹或選項把圖上的事實寫出來"
            "（例如「甲地位於山谷」「甲地海拔 500 公尺」「最暖月是 7 月」），也不要寫成文字表格；"
            "也不要出不看圖、只靠原理就答得出來的題目（例如選項是「河水由高處流向低處」）。\n")


def make_rule(kind: str, part: str, form: str) -> str:
    """請 AI 出一張圖的資料（出題前先做，程式畫好、算好事實再出題）"""
    return (f"你是台灣國中社會科（地理）的命題老師，要先畫一張{CHART_NAMES[kind]}給一題練習題用。"
            f"這題要考：{part}。圖上要有：{form}。" + CHART_RULES[kind] + "只回傳 JSON。")


def supports(kind: str, part: str, c: dict) -> Optional[str]:
    """這張圖能不能考這個子題（圖上真的有要讀的東西、答案分得出來）；不能就回原因（請 AI 重畫）"""
    if kind == "contour":
        pts = c["points"]
        forms = [_landform(c, p["x"], p["y"])[0][:2] for p in pts]
        if "山谷" in part or "山脊" in part:
            if not ({"山谷", "山脊"} & set(forms)):
                return ("程式判斷每個地點都不在山谷或山脊上（" + "、".join(f"{p['name']}是{f}" for p, f in zip(pts, forms))
                        + "）：要在大山的山坡上加長條形的山谷或山脊，再把地點放在上面")
        elif "山頂" in part or "窪地" in part:
            hits = [f for f in forms if f in ("山頂", "窪地")]
            if len(hits) != 1:
                return f"圖上有 {len(hits)} 個地點在山頂或窪地，要剛好一個"
        elif "高度差" in part or "海拔" in part:
            iv = c["interval"]
            on = [p for p in pts if abs(round(elevation(c, p["x"], p["y"]) / iv) * iv - elevation(c, p["x"], p["y"])) <= iv * 0.12]
            if len(on) < 2:
                return "要有兩個地點剛好在等高線上（圖上才讀得出確切的海拔）"
        elif "流向" in part or "河" in part:
            if not c["river"]:
                return "這題要有河流（river）"
            s0, e0 = c["river"][0], c["river"][-1]
            if abs(elevation(c, s0["x"], s0["y"]) - elevation(c, e0["x"], e0["y"])) < c["interval"]:
                return "河流兩端的高度差不到一條等高線，看不出往哪流"
        elif "坡" in part or "路線" in part:
            g = sorted(_landform(c, p["x"], p["y"])[1] for p in pts)
            if len(g) < 2 or g[-1] < g[0] * 1.6:
                return "地點附近的等高線疏密差不多，分不出哪裡陡、哪裡緩（一個放在等高線很密的地方、一個放在很疏的地方）"
        return None
    if kind == "climate":
        if "兩測站" in part and len(c["stations"]) != 2:
            return "這題要比較兩個測站，stations 要寫 2 個"
        if "最暖" in part:
            t = sorted(c["stations"][0]["temps"])
            if t[-1] - t[-2] < 0.8 or t[1] - t[0] < 0.8:
                return "最暖（最冷）的月份要比第二名高（低）至少 1°C，圖上才分得出來"
        if "降水集中" in part:
            r = c["stations"][0]["rains"]
            share = sum(r[4:10]) / sum(r) if sum(r) else 0.5
            if 0.35 < share < 0.65:
                return f"5～10 月的雨量占全年 {share * 100:.0f}%，看不出集中在哪一季"
    return None


# ── 程式自己出氣候圖（不用 AI，不花額度）────────────────────────────
# 和等高線一樣：照子題出資料（最暖、最冷月份比第二名明顯、夏雨或冬雨很清楚、兩測站差很多），
# 程式檢查過才用。測站一律叫甲地、乙地，哪一個是答案由亂數決定。
def climate_goal(part: str) -> str:
    if "兩測站" in part and "雨" in part:
        return "rain2"
    if "兩測站" in part:
        return "temp2"
    if "降水" in part or "雨量長條" in part:
        return "season"
    if "最暖" in part or "年溫差" in part:
        return "temp"
    return "read"


def _climate_temps(rng: random.Random, mean: float, amp: float) -> List[float]:
    p = rng.choice([6, 7])   # 7 月或 8 月最熱
    t = [mean + amp * math.cos(2 * math.pi * (i - p) / 12) + rng.uniform(-0.25, 0.25) for i in range(12)]
    bump = rng.uniform(0.6, 0.9)   # 最熱、最冷的月份比第二名明顯（圖上才分得出來）
    t[p] += bump
    t[(p + 6) % 12] -= bump
    return [round(v, 1) for v in t]


def _climate_rains(rng: random.Random, kind: str) -> List[int]:
    if kind == "summer":   # 夏雨：7、8 月最多（颱風、梅雨）
        base, peak, amp, width = rng.uniform(20, 70), rng.choice([6, 7]), rng.uniform(300, 480), 1.6
    else:                  # 冬雨：東北季風，12、1 月最多
        base, peak, amp, width = rng.uniform(70, 130), rng.choice([11, 0]), rng.uniform(180, 280), 1.8
    r = []
    for i in range(12):
        d = min(abs(i - peak), 12 - abs(i - peak))
        r.append((base + amp * math.exp(-(d / width) ** 2 / 2)) * rng.uniform(0.92, 1.08))
    order = sorted(range(12), key=lambda i: -r[i])
    r[order[0]] = max(r[order[0]], r[order[1]] * 1.15)   # 最多雨的月份要明顯
    r[order[-1]] = min(r[order[-1]], r[order[-2]] * 0.85)   # 最少雨的也是
    return [int(round(v)) for v in r]


def make_climate(part: str, rng: Optional[random.Random] = None) -> Optional[dict]:
    """照子題出一張氣候圖的資料（和 AI 寫的格式一樣，交給 render 畫）"""
    rng = rng or random.Random()
    goal = climate_goal(part)
    for _ in range(80):
        kinds = rng.sample(["summer", "winter"], 2)
        if goal == "temp2":
            warm = rng.uniform(22, 25)
            cool = warm - rng.uniform(3, 6)   # 緯度或海拔較高的那一站
            pair = [(warm, rng.uniform(4, 6.5)), (cool, rng.uniform(5.5, 8.5))]
            rng.shuffle(pair)
            st = [{"temps": _climate_temps(rng, m, a), "rains": _climate_rains(rng, rng.choice(kinds))} for m, a in pair]
        elif goal == "rain2":
            st = [{"temps": _climate_temps(rng, rng.uniform(18, 24), rng.uniform(4.5, 7.5)), "rains": _climate_rains(rng, k)}
                  for k in kinds]
        else:
            st = [{"temps": _climate_temps(rng, rng.uniform(16, 25), rng.uniform(4.5, 8.5)), "rains": _climate_rains(rng, kinds[0])}]
        for s, name in zip(st, ["甲地", "乙地"]):
            s["name"] = name
        clean = _clean_climate({"stations": st})
        if clean and supports("climate", part, clean) is None and _climate_ok(clean, goal):
            return clean
    return None


def _season_rain(r: List[float]) -> dict:
    """各季雨量：春 3～5 月、夏 6～8 月、秋 9～11 月、冬 12～2 月"""
    return {"春": r[2] + r[3] + r[4], "夏": r[5] + r[6] + r[7], "秋": r[8] + r[9] + r[10], "冬": r[11] + r[0] + r[1]}


def _share(r: List[float]) -> float:
    return sum(r[4:10]) / sum(r) if sum(r) else 0.5


def _climate_ok(c: dict, goal: str) -> bool:
    st = c["stations"]
    for s in st:
        t = sorted(s["temps"])
        if t[-1] - t[-2] < 0.8 or t[1] - t[0] < 0.8:
            return False
        if 0.35 < _share(s["rains"]) < 0.65:
            return False
        r = s["rains"]   # 最多雨的季節要比第二名多很多（選項只寫季節時，程式用這個算答案）
        seasons = sorted([r[2] + r[3] + r[4], r[5] + r[6] + r[7], r[8] + r[9] + r[10], r[11] + r[0] + r[1]])
        if seasons[-1] - seasons[-2] < 90:
            return False
    if goal == "temp2":
        a, b = st
        diff = [x - y for x, y in zip(a["temps"], b["temps"])]
        return abs(sum(diff) / 12) >= 2.5 and (sum(d > 0 for d in diff) >= 11 or sum(d < 0 for d in diff) >= 11)
    if goal == "rain2":
        sa, sb = (_share(s["rains"]) for s in st)
        return (sa >= 0.65) != (sb >= 0.65)
    return True


# ── 程式自己出等高線圖（不用 AI，不花額度）────────────────────────────
# 線上實測：請 AI 寫圖的資料，畫 3 次都沒有地點在山谷上，而且畫出來幾乎都是一個圓圓的山。
# 改成程式畫：一座山、山坡上有山谷和山脊（等高線彎成 V 字），再照子題把地點擺在該擺的地方，
# 擺好後用 _landform 和 supports() 檢查，不合就換一組亂數重來（純計算）。AI 只負責照圖上的事實出題。
NAMES = ["甲", "乙", "丙", "丁"]


class _Retry(Exception):
    pass


def contour_goal(part: str) -> str:
    """子題 → 要畫哪一種圖（判斷順序和 supports() 一樣）"""
    if "山谷" in part or "山脊" in part:
        return "ridge"
    if "山頂" in part or "窪地" in part:
        return "summit"
    if "高度差" in part or "海拔" in part:
        return "height"
    if "流向" in part or "河" in part:
        return "river"
    if "路線" in part:
        return "route"
    if "坡" in part:
        return "slope"
    return "mixed"


def make_contour(part: str, rng: Optional[random.Random] = None) -> Optional[dict]:
    """照子題出一張等高線圖的資料（和 AI 寫的格式一樣，交給 render 畫）；試 80 組亂數都不合格回 None"""
    rng = rng or random.Random()
    goal = contour_goal(part)
    for _ in range(80):
        try:
            c, main = _terrain(rng, goal)
            pts, river, expect = _place(c, main, goal, rng)
        except _Retry:
            continue
        names = rng.sample(NAMES[:len(pts)], len(pts))   # 哪個地點叫甲由亂數決定：答案不會老是甲
        c["points"] = [{"name": n, "x": round(x, 1), "y": round(y, 1)} for n, (x, y) in zip(names, pts)]
        c["river"] = [{"x": round(x, 1), "y": round(y, 1)} for x, y in river]
        clean = _clean_contour(c)
        if clean and supports("contour", part, clean) is None and _meets(clean, goal, expect):
            return clean
    return None


def _terrain(rng: random.Random, goal: str):
    iv = rng.choice([50, 100])
    top = iv * (rng.randint(7, 10) + rng.uniform(0.35, 0.65))   # 山頂在兩條等高線中間，最內圈才看得清楚
    cx, cy = rng.uniform(44, 56), rng.uniform(44, 56)
    stretch = rng.uniform(1.7, 2.0) if goal in ("slope", "route") else rng.uniform(1.0, 1.35)   # 長形的山：一邊陡一邊緩
    if goal == "route":   # 登山路線：山小一點，長的那一邊的山腳才在地圖裡
        stretch = rng.uniform(1.8, 2.1)
    main = {"kind": "山", "x": cx, "y": cy, "height": top, "radius": rng.uniform(26, 31) if goal == "route" else rng.uniform(36, 42),
            "stretch": stretch,
            "angle": rng.uniform(0, 180)}
    feats = [main]
    if goal != "route":
        tv = rng.choice(range(0, 360, 45)) if goal == "river" else rng.uniform(0, 360)   # 河流：方位剛好是八方位之一
        tr = tv + rng.uniform(110, 250)
        for kind, t, k in (("山谷", tv, 0.30), ("山脊", tr, 0.26)):
            d, a = rng.uniform(18, 24), math.radians(t)
            feats.append({"kind": kind, "x": cx + d * math.cos(a), "y": cy + d * math.sin(a),
                          "height": top * rng.uniform(k - 0.04, k + 0.04), "radius": rng.uniform(9, 11),
                          "stretch": rng.uniform(3.0, 3.5), "angle": t % 360})   # 長條方向順著山坡往下
    if goal == "summit" and rng.random() < 0.4:   # 考窪地：山腳加一個窪地
        t = math.radians(rng.uniform(0, 360))
        d = rng.uniform(38, 46)
        feats.append({"kind": "窪地", "x": cx + d * math.cos(t), "y": cy + d * math.sin(t), "height": iv * rng.uniform(2.2, 3.0),
                      "radius": rng.uniform(14, 18), "stretch": 1, "angle": 0})
    return {"interval": iv, "base": iv * rng.randint(1, 3), "features": feats, "points": [], "river": []}, main


def _grad(c: dict, x: float, y: float) -> float:
    h = 1.0
    return math.hypot(elevation(c, x + h, y) - elevation(c, x - h, y), elevation(c, x, y + h) - elevation(c, x, y - h)) / (2 * h)


def _form(c: dict, x: float, y: float) -> str:
    return _landform(c, x, y)[0][:2]


def _inside(x: float, y: float, m: float = 8) -> bool:
    return m <= x <= 100 - m and m <= y <= 100 - m


def _apart(p, pts, d: float = 14) -> bool:
    return all(math.hypot(p[0] - q[0], p[1] - q[1]) >= d for q in pts)


def _extreme(c: dict, x: float, y: float, up: int) -> Tuple[float, float]:
    """從 (x, y) 一直往高（低）處走，回山頂（谷底）的位置"""
    for step in (1.0, 0.25, 0.05):
        for _ in range(200):
            z = elevation(c, x, y)
            best = max(((x + step * math.cos(k * math.pi / 4), y + step * math.sin(k * math.pi / 4)) for k in range(8)),
                       key=lambda q: elevation(c, *q) * up)
            if (elevation(c, *best) - z) * up <= 0:
                break
            x, y = best
    return x, y


def _on_level(c: dict, ox: float, oy: float, theta: float, level: float) -> Optional[Tuple[float, float]]:
    """從山頂 (ox, oy) 往 theta 方向走，找剛好在 level 公尺等高線上的點"""
    dx, dy = math.cos(theta), math.sin(theta)
    r = 0.0
    while r < 80:
        r += 0.5
        if elevation(c, ox + r * dx, oy + r * dy) <= level:
            lo, hi = r - 0.5, r
            for _ in range(40):
                mid = (lo + hi) / 2
                lo, hi = (mid, hi) if elevation(c, ox + mid * dx, oy + mid * dy) > level else (lo, mid)
            return ox + hi * dx, oy + hi * dy
    return None


def _slopes(c: dict, peak, n: int, rng: random.Random, avoid=()) -> List[Tuple[float, float]]:
    """找 n 個普通山坡上的地點（不在山頂、山谷、山脊上，彼此離遠一點）"""
    iv, ztop = c["interval"], elevation(c, *peak)
    cand = [(x, y) for x in range(10, 91, 4) for y in range(10, 91, 4)
            if c["base"] + 1.5 * iv < elevation(c, x, y) < ztop - 1.5 * iv]
    rng.shuffle(cand)
    out = []
    for p in cand:
        if len(out) == n:
            break
        if _apart(p, list(avoid) + out + [peak], 16) and _form(c, *p) == "山坡":
            out.append(p)
    if len(out) < n:
        raise _Retry()
    return out


def _axis(f: dict, t: float) -> Tuple[float, float]:
    a = math.radians(f["angle"])
    L = f["radius"] / 2 * f["stretch"]
    return f["x"] + t * L * math.cos(a), f["y"] + t * L * math.sin(a)


def _place(c: dict, main: dict, goal: str, rng: random.Random):
    """照子題擺地點。回 (地點座標, 河流, 每個地點應該是什麼地形（None：不管）)"""
    iv = c["interval"]
    peak = _extreme(c, main["x"], main["y"], 1)
    if not _inside(*peak, 15):
        raise _Retry()
    ztop = elevation(c, *peak)
    feats = c["features"]
    if goal == "ridge":
        v, r = _axis(feats[1], rng.uniform(-0.2, 0.3)), _axis(feats[2], rng.uniform(-0.2, 0.3))
        if not (_inside(*v) and _inside(*r) and _apart(v, [r], 16)):
            raise _Retry()
        return [v, r] + _slopes(c, peak, 1, rng, [v, r]), [], ["山谷", "山脊", "山坡"]
    if goal == "river":
        river = [p for p in (_axis(feats[1], t / 10) for t in range(-8, 17, 4)) if _inside(*p, 1)]
        if len(river) < 4:
            raise _Retry()
        zs = [elevation(c, *p) for p in river]
        if any(b >= a for a, b in zip(zs, zs[1:])) or zs[0] - zs[-1] < 1.5 * iv:
            raise _Retry()   # 河水要一路往下流，而且流過一條以上的等高線
        a, b = _axis(feats[1], -0.4), _axis(feats[1], 0.9)
        if not (_inside(*a) and _inside(*b)):
            raise _Retry()
        return [a, b], river, [None, None]
    if goal == "height":
        levels = [l for l in _levels(c, c["base"], ztop) if c["base"] + iv <= l <= ztop - iv]
        if len(levels) < 3:
            raise _Retry()
        hi = rng.choice(levels[2:])
        lo = rng.choice([l for l in levels if 2 * iv <= hi - l <= 5 * iv] or [None])
        if lo is None:
            raise _Retry()
        t1 = rng.uniform(0, 2 * math.pi)
        p1 = _on_level(c, *peak, t1, hi)
        p2 = _on_level(c, *peak, t1 + rng.uniform(1.2, 5.1), lo)
        if not (p1 and p2 and _inside(*p1) and _inside(*p2) and _apart(p1, [p2], 16)):
            raise _Retry()
        return [p1, p2], [], [None, None]
    if goal == "route":
        level = c["base"] + iv * rng.randint(2, 4)
        a = math.radians(main["angle"])
        flip = lambda: rng.choice([0, math.pi])
        # 長形的山：短的那一邊最陡、長的那一邊最緩；中間那條偏離長軸約 25 度，坡度才剛好在兩者中間
        dirs = [a + math.pi / 2 + flip() + rng.uniform(-0.15, 0.15),
                a + math.radians(rng.uniform(22, 28)) * rng.choice([1, -1]) + flip(),
                a + flip() + rng.uniform(-0.12, 0.12)]
        starts = [_on_level(c, *peak, t, level) for t in dirs]
        if not all(p and _inside(*p, 6) for p in starts) or not all(_apart(p, [q for q in starts if q is not p], 15) for p in starts):
            raise _Retry()
        return [peak] + starts, [], ["山頂", None, None, None]
    if goal == "summit":
        dep = [f for f in feats if f["kind"] == "窪地"]
        if dep:
            bottom = _extreme(c, dep[0]["x"], dep[0]["y"], -1)
            if not _inside(*bottom, 10):
                raise _Retry()
            pts = [bottom] + _slopes(c, peak, 2, rng, [bottom])
            return pts, [], ["窪地", "山坡", "山坡"]
        return [peak] + _slopes(c, peak, 2, rng), [], ["山頂", "山坡", "山坡"]
    if goal == "slope":
        cand = [(x, y) for x in range(10, 91, 3) for y in range(10, 91, 3)
                if c["base"] + iv < elevation(c, x, y) < ztop - 1.5 * iv and _apart((x, y), [peak], 12)]
        cand.sort(key=lambda p: -_grad(c, *p))
        pick = lambda pool, *others: next((p for p in pool if _apart(p, list(others), 16) and _form(c, *p) == "山坡"), None)
        steep = pick(cand[:len(cand) // 6])
        if not steep:
            raise _Retry()
        g0 = _grad(c, *steep)
        gentle = pick([p for p in reversed(cand) if iv / 18 <= _grad(c, *p) <= g0 / 2.4], steep)
        mid = pick([p for p in cand if g0 * 0.5 <= _grad(c, *p) <= g0 * 0.7], steep, gentle) if gentle else None
        if not (gentle and mid):
            raise _Retry()
        return [steep, gentle, mid], [], ["山坡", "山坡", "山坡"]
    v = _axis(feats[1], 0)
    if not _inside(*v):
        raise _Retry()
    return [peak, v] + _slopes(c, peak, 1, rng, [v]), [], ["山頂", "山谷", "山坡"]


def _meets(c: dict, goal: str, expect: list) -> bool:
    """畫好的圖真的能考這個子題（程式自己算一次）"""
    pts = c["points"]
    forms = [_form(c, p["x"], p["y"]) for p in pts]
    if any(e and f != e for e, f in zip(expect, forms)):
        return False
    if goal == "slope":
        g = sorted((_landform(c, p["x"], p["y"])[1] for p in pts), reverse=True)
        return g[0] >= 2 * g[-1] and g[0] - g[1] > 0.2 * g[0] and g[1] - g[2] > 0.2 * g[0]
    if goal == "route":
        top = elevation(c, pts[0]["x"], pts[0]["y"])
        avg = [(top - elevation(c, p["x"], p["y"])) / math.hypot(p["x"] - pts[0]["x"], p["y"] - pts[0]["y"]) for p in pts[1:]]
        loc = [_landform(c, p["x"], p["y"])[1] for p in pts[1:]]
        order = lambda v: sorted(range(len(v)), key=lambda i: v[i])
        return (order(avg) == order(loc) and max(avg) >= 1.6 * min(avg)
                and sorted(loc)[1] - sorted(loc)[0] > 0.15 * max(loc) and sorted(loc)[2] - sorted(loc)[1] > 0.15 * max(loc))
    if goal == "height":
        zs = [elevation(c, p["x"], p["y"]) for p in pts]
        return all(abs(z - round(z / c["interval"]) * c["interval"]) < 0.05 * c["interval"] for z in zs)
    if goal == "river":
        return "山谷" in forms or True
    return True


def render(kind: str, data) -> Optional[dict]:
    if kind == "sci":
        from services import sci_figures
        return sci_figures.render(data)
    return _render(kind, data)


def _render(kind: str, data) -> Optional[dict]:
    """照資料畫圖。回 {image: data URL, w, h, kind: "chart", chart_kind, chart: 清乾淨的資料, facts: 程式算的事實}；
    資料不合理回 None（題目寫了「下圖」卻沒附圖，會被當成要看圖的題目擋下來重出）"""
    try:
        if kind == "climate":
            clean = _clean_climate(data)
            if not clean:
                return None
            svg, w, h = _climate_svg(clean)
            facts = climate_facts(clean)
        elif kind == "contour":
            clean = _clean_contour(data)
            if not clean:
                return None
            svg, w, h = _contour_svg(clean)
            facts = contour_facts(clean)
        else:
            return None
    except Exception:
        return None
    url = "data:image/svg+xml;base64," + base64.b64encode(svg.encode("utf-8")).decode("ascii")
    return {"image": url, "w": w, "h": h, "kind": "chart", "chart_kind": kind, "chart": clean, "facts": facts,
            "description": f"程式依資料畫的{CHART_NAMES[kind]}"}


def _num(v, lo, hi) -> Optional[float]:
    try:
        f = float(v)
    except (TypeError, ValueError):
        return None
    return f if lo <= f <= hi and not math.isnan(f) else None


# ── 氣候圖 ──────────────────────────────────────────────────────────────
def _clean_climate(data) -> Optional[dict]:
    st = (data or {}).get("stations") if isinstance(data, dict) else None
    if not isinstance(st, list) or not 1 <= len(st) <= 2:
        return None
    out = []
    for s in st:
        if not isinstance(s, dict):
            return None
        temps = [_num(t, -40, 45) for t in (s.get("temps") or [])]
        rains = [_num(r, 0, 2500) for r in (s.get("rains") or [])]
        if len(temps) != 12 or len(rains) != 12 or None in temps or None in rains:
            return None
        name = str(s.get("name") or "").strip()[:10] or f"測站{len(out) + 1}"
        out.append({"name": name, "temps": [round(t, 1) for t in temps], "rains": [round(r) for r in rains]})
    return {"stations": out}


def climate_facts(c: dict) -> str:
    lines = []
    for s in c["stations"]:
        t, r = s["temps"], s["rains"]
        hot, cold = max(range(12), key=lambda i: t[i]), min(range(12), key=lambda i: t[i])
        wet, dry = max(range(12), key=lambda i: r[i]), min(range(12), key=lambda i: r[i])
        total = sum(r)
        summer = sum(r[4:10])   # 5～10 月
        lines.append(
            f"{s['name']}：月均溫 " + "、".join(f"{i + 1}月{t[i]:g}" for i in range(12)) + "（°C）；"
            f"月雨量 " + "、".join(f"{i + 1}月{r[i]:g}" for i in range(12)) + "（mm）。"
            f"程式算的：最暖 {hot + 1} 月 {t[hot]:g}°C、最冷 {cold + 1} 月 {t[cold]:g}°C、年溫差 {t[hot] - t[cold]:.1f}°C、"
            f"年均溫 {sum(t) / 12:.1f}°C；年雨量 {total:g} mm、最多雨 {wet + 1} 月 {r[wet]:g} mm、最少雨 {dry + 1} 月 {r[dry]:g} mm、"
            f"5～10 月的雨量占全年 {summer / total * 100 if total else 0:.0f}%；"
            # 本機實測（12/17）：圖上冬天雨多，AI 還是三次都答「夏季」（以為臺灣都是夏雨）：各季雨量直接算給它看
            f"各季雨量 " + "、".join(f"{k} {v:g} mm" for k, v in _season_rain(r).items()) +
            f"，最多雨的季節是{max(_season_rain(r), key=_season_rain(r).get)}季。")
    if len(c["stations"]) == 2:
        a, b = c["stations"]
        ra = max(a["temps"]) - min(a["temps"])
        rb = max(b["temps"]) - min(b["temps"])
        lines.append(f"比較：年溫差較大的是{a['name'] if ra > rb else b['name']}；"
                     f"年雨量較多的是{a['name'] if sum(a['rains']) > sum(b['rains']) else b['name']}；"
                     f"冬季（12～2 月）雨量 {a['name']} {a['rains'][11] + a['rains'][0] + a['rains'][1]:g} mm、"
                     f"{b['name']} {b['rains'][11] + b['rains'][0] + b['rains'][1]:g} mm。")
    return "\n".join(lines)


def _nice(v: float, step: float, up: bool) -> float:
    return (math.ceil(v / step) if up else math.floor(v / step)) * step


def _climate_svg(c: dict) -> Tuple[str, int, int]:
    W1, H = 340, 260
    n = len(c["stations"])
    W = W1 * n
    allt = [t for s in c["stations"] for t in s["temps"]]
    allr = [r for s in c["stations"] for r in s["rains"]]
    # 刻度：氣溫每格 5 或 10 度，雨量每格取整數（左右兩邊格數一樣，格線才對得齊）
    tmin, tmax = min(_nice(min(allt), 5, False), 0), max(_nice(max(allt), 5, True), 10)
    tstep = 5 if tmax - tmin <= 40 else 10
    tmax = tmin + math.ceil((tmax - tmin) / tstep) * tstep
    ticks = int((tmax - tmin) / tstep)
    rstep = next((v for v in (10, 20, 25, 50, 100, 150, 200, 250, 300, 400, 500, 1000) if v * ticks >= max(allr)), 1000)
    rmax = rstep * ticks
    parts = [f"<svg xmlns='http://www.w3.org/2000/svg' width='{W}' height='{H}' viewBox='0 0 {W} {H}' "
             "font-family='Noto Sans TC, Microsoft JhengHei, PingFang TC, sans-serif'>",
             f"<rect width='{W}' height='{H}' fill='white'/>"]
    for k, s in enumerate(c["stations"]):
        ox = k * W1
        L, R, T, B = ox + 46, ox + W1 - 46, 34, H - 34
        def ty(t):
            return B - (t - tmin) / (tmax - tmin) * (B - T)
        def ry(r):
            return B - r / rmax * (B - T)
        cw = (R - L) / 12
        parts.append(f"<text x='{(L + R) / 2:.0f}' y='18' font-size='14' text-anchor='middle' font-weight='bold'>{_esc(s['name'])}</text>")
        # 格線與座標軸
        for i in range(ticks + 1):
            y = B - i * (B - T) / ticks
            parts.append(f"<line x1='{L}' y1='{y:.1f}' x2='{R}' y2='{y:.1f}' stroke='#ddd'/>")
            parts.append(f"<text x='{L - 5}' y='{y + 4:.1f}' font-size='10' text-anchor='end' fill='#c0392b'>{tmin + i * tstep:g}</text>")
            parts.append(f"<text x='{R + 5}' y='{y + 4:.1f}' font-size='10' fill='#2471a3'>{rstep * i:g}</text>")
        parts.append(f"<text x='{L - 5}' y='{T - 10}' font-size='10' text-anchor='end' fill='#c0392b'>°C</text>")
        parts.append(f"<text x='{R + 5}' y='{T - 10}' font-size='10' fill='#2471a3'>mm</text>")
        # 雨量長條
        for i, r in enumerate(s["rains"]):
            x = L + i * cw + cw * 0.15
            parts.append(f"<rect x='{x:.1f}' y='{ry(r):.1f}' width='{cw * 0.7:.1f}' height='{B - ry(r):.1f}' fill='#7fb3d5'/>")
            parts.append(f"<text x='{L + (i + 0.5) * cw:.1f}' y='{B + 14}' font-size='10' text-anchor='middle'>{i + 1}</text>")
        parts.append(f"<text x='{(L + R) / 2:.0f}' y='{H - 4}' font-size='10' text-anchor='middle'>月</text>")
        # 氣溫折線
        pts = " ".join(f"{L + (i + 0.5) * cw:.1f},{ty(t):.1f}" for i, t in enumerate(s["temps"]))
        parts.append(f"<polyline points='{pts}' fill='none' stroke='#c0392b' stroke-width='2'/>")
        for i, t in enumerate(s["temps"]):
            parts.append(f"<circle cx='{L + (i + 0.5) * cw:.1f}' cy='{ty(t):.1f}' r='2.5' fill='#c0392b'/>")
        parts.append(f"<rect x='{L}' y='{T}' width='{R - L}' height='{B - T}' fill='none' stroke='#555'/>")
    parts.append("</svg>")
    return "".join(parts), W, H


# ── 等高線地形圖 ────────────────────────────────────────────────────────
def _clean_contour(data) -> Optional[dict]:
    if not isinstance(data, dict):
        return None
    interval = _num(data.get("interval"), 5, 1000)
    base = _num(data.get("base", 0) or 0, -500, 5000)
    if interval is None or base is None:
        return None
    feats = []
    for f in (data.get("features") or [])[:8]:
        if not isinstance(f, dict):
            continue
        x, y = _num(f.get("x"), -20, 120), _num(f.get("y"), -20, 120)
        h, r = _num(f.get("height"), 1, 6000), _num(f.get("radius"), 4, 80)
        if None in (x, y, h, r):
            continue
        sign = -1 if "窪" in str(f.get("kind") or "") or "谷" in str(f.get("kind") or "") else 1   # 山谷＝長條形的凹地
        feats.append({"kind": "窪地" if sign < 0 else "山", "x": x, "y": y, "height": h, "radius": r,
                      "stretch": _num(f.get("stretch", 1) or 1, 1, 5) or 1, "angle": _num(f.get("angle", 0) or 0, -360, 360) or 0})
    pts, seen = [], set()
    for p in (data.get("points") or [])[:6]:
        if not isinstance(p, dict):
            continue
        name = str(p.get("name") or "").strip()[:3]
        x, y = _num(p.get("x"), 3, 97), _num(p.get("y"), 3, 97)
        if not name or name in seen or x is None or y is None:
            return None   # 地點在地圖外面：題目會讀不到
        seen.add(name)
        pts.append({"name": name, "x": x, "y": y})
    river = []
    for p in (data.get("river") or [])[:12]:
        x, y = _num((p or {}).get("x"), 0, 100), _num((p or {}).get("y"), 0, 100)
        if x is not None and y is not None:
            river.append({"x": x, "y": y})
    if not feats or not pts:
        return None
    c = {"interval": interval, "base": base, "features": feats, "points": pts, "river": river if len(river) >= 2 else []}
    z = _grid(c)
    zs = [v for row in z for v in row]
    levels = _levels(c, min(zs), max(zs))
    if not 3 <= len(levels) <= 25:
        return None   # 等高線太少看不出地形、太多擠成一團
    return c


GN = 81   # 取樣格點：0～100 分成 80 格


def elevation(c: dict, x: float, y: float) -> float:
    z = c["base"]
    for f in c["features"]:
        a = math.radians(f["angle"])
        dx, dy = x - f["x"], y - f["y"]
        u = dx * math.cos(a) + dy * math.sin(a)    # 長條方向
        v = -dx * math.sin(a) + dy * math.cos(a)
        sg = f["radius"] / 2
        e = math.exp(-((u / (sg * f["stretch"])) ** 2 + (v / sg) ** 2) / 2)
        z += (f["height"] if f["kind"] == "山" else -f["height"]) * e
    return z


def _grid(c: dict) -> List[List[float]]:
    step = 100 / (GN - 1)
    return [[elevation(c, i * step, j * step) for i in range(GN)] for j in range(GN)]


def _levels(c: dict, lo: float, hi: float) -> List[float]:
    iv = c["interval"]
    first = math.floor(lo / iv) * iv + iv
    out, v = [], first
    while v < hi and len(out) < 40:
        out.append(round(v, 6))
        v += iv
    return out


def _segments(z, level) -> List[Tuple[Tuple[float, float], Tuple[float, float]]]:
    """marching squares：一條等高線在每一格裡的線段（座標是 0～100 的地圖座標）"""
    step = 100 / (GN - 1)
    segs = []
    for j in range(GN - 1):
        for i in range(GN - 1):
            a, b, cc, d = z[j][i], z[j][i + 1], z[j + 1][i + 1], z[j + 1][i]   # (i,j)(i+1,j)(i+1,j+1)(i,j+1)
            idx = (a > level) | ((b > level) << 1) | ((cc > level) << 2) | ((d > level) << 3)
            if idx in (0, 15):
                continue
            def lerp(v1, v2):
                return 0.5 if v1 == v2 else (level - v1) / (v2 - v1)
            x0, y0 = i * step, j * step
            e = {0: (x0 + lerp(a, b) * step, y0), 1: (x0 + step, y0 + lerp(b, cc) * step),
                 2: (x0 + lerp(d, cc) * step, y0 + step), 3: (x0, y0 + lerp(a, d) * step)}
            table = {1: [(3, 0)], 2: [(0, 1)], 3: [(3, 1)], 4: [(1, 2)], 6: [(0, 2)], 7: [(3, 2)], 8: [(2, 3)],
                     9: [(0, 2)], 11: [(1, 2)], 12: [(1, 3)], 13: [(0, 1)], 14: [(3, 0)]}
            if idx in (5, 10):   # 鞍部：看格子中心決定怎麼連
                center = (a + b + cc + d) / 4 > level
                pairs = ([(3, 0), (1, 2)] if (idx == 5) != center else [(3, 2), (0, 1)])
            else:
                pairs = table[idx]
            for p, q in pairs:
                segs.append((e[p], e[q]))
    return segs


def _chain(segs) -> List[List[Tuple[float, float]]]:
    """把小線段接成一條條折線（檔案小、標高度的位置也好找）"""
    def key(p):
        return (round(p[0], 3), round(p[1], 3))
    ends: Dict[tuple, List[int]] = {}
    for k, (p, q) in enumerate(segs):
        ends.setdefault(key(p), []).append(k)
        ends.setdefault(key(q), []).append(k)
    used = [False] * len(segs)
    lines = []
    for k in range(len(segs)):
        if used[k]:
            continue
        used[k] = True
        line = [segs[k][0], segs[k][1]]
        for forward in (True, False):
            while True:
                tip = line[-1] if forward else line[0]
                nxt = next((m for m in ends.get(key(tip), []) if not used[m]), None)
                if nxt is None:
                    break
                used[nxt] = True
                p, q = segs[nxt]
                other = q if key(p) == key(tip) else p
                if forward:
                    line.append(other)
                else:
                    line.insert(0, other)
        lines.append(line)
    return lines


def _contour_svg(c: dict) -> Tuple[str, int, int]:
    S, M = 4, 20   # 1 單位 = 4px，四周留白 20px
    W = H = 100 * S + 2 * M
    def px(x, y):   # 地圖座標（y 向北）→ 畫面座標
        return M + x * S, M + (100 - y) * S
    z = _grid(c)
    zs = [v for row in z for v in row]
    parts = [f"<svg xmlns='http://www.w3.org/2000/svg' width='{W}' height='{H + 22}' viewBox='0 0 {W} {H + 22}' "
             "font-family='Noto Sans TC, Microsoft JhengHei, PingFang TC, sans-serif'>",
             f"<rect width='{W}' height='{H + 22}' fill='white'/>",
             f"<rect x='{M}' y='{M}' width='{100 * S}' height='{100 * S}' fill='none' stroke='#555'/>"]
    labels = []
    for lv in _levels(c, min(zs), max(zs)):
        for line in _chain(_segments(z, lv)):
            if len(line) < 3:
                continue
            d = "M" + "L".join(f"{px(x, y)[0]:.1f} {px(x, y)[1]:.1f}" for x, y in line)
            parts.append(f"<path d='{d}' fill='none' stroke='#8d6e63' stroke-width='1.2'/>")
            if len(line) >= 12:
                labels.append((len(line), lv, line))
    # 每個高度標一次（標在最長那一條上）：離甲乙丙丁和已經標好的數字遠一點、不要貼著邊框
    # （實測：山頂附近 1100、1200 兩個數字疊成「1101200」）
    done, placed = set(), []
    overlap = lambda q, a: abs(q[0] - a[0]) < 7 and abs(q[1] - a[1]) < 3.5   # 數字約 6 單位寬、3 單位高
    for _, lv, line in sorted(labels, key=lambda t: -t[0]):
        if lv in done:
            continue
        def score(q):
            dp = min([math.hypot(q[0] - p["x"], q[1] - p["y"]) for p in c["points"]] + [12])
            dl = min([math.hypot(q[0] - a[0], q[1] - a[1]) for a in placed] + [10])
            edge = min(q[0], 100 - q[0], q[1], 100 - q[1], 4)
            # 地名寫在點的右上方（約 1.5～5 單位往東、1～4 單位往北）：數字不要蓋到地名和黑點（實測：窪地的「200」蓋住「乙」）
            hit = any((abs(q[0] - p["x"] - 3.3) < 4.8 and abs(q[1] - p["y"] - 2.5) < 3.3)
                      or (abs(q[0] - p["x"]) < 3.5 and abs(q[1] - p["y"]) < 2) for p in c["points"])
            north = q[0] > 86 and q[1] > 89   # 右上角是「N↑」（實測：「300」蓋在 N 上）
            return dp + 1.5 * dl + edge - (100 if any(overlap(q, a) for a in placed) else 0) - (50 if hit or north else 0)
        x, y = max(line[2:-2:2] or line, key=score)
        if any(overlap((x, y), a) for a in placed):
            continue   # 這條線上沒有空位：寧可不標，也不要疊在一起
        done.add(lv)
        placed.append((x, y))
        X, Y = px(x, y)
        parts.append(f"<text x='{X:.1f}' y='{Y + 3.5:.1f}' font-size='10' text-anchor='middle' fill='#5d4037' "
                     f"stroke='white' stroke-width='3' paint-order='stroke'>{lv:g}</text>")
    if c["river"]:
        pts = " ".join(f"{px(p['x'], p['y'])[0]:.1f},{px(p['x'], p['y'])[1]:.1f}" for p in c["river"])
        parts.append(f"<polyline points='{pts}' fill='none' stroke='#2e86c1' stroke-width='2.2'/>")
    for p in c["points"]:
        X, Y = px(p["x"], p["y"])
        parts.append(f"<circle cx='{X:.1f}' cy='{Y:.1f}' r='3.5' fill='#111'/>")
        parts.append(f"<text x='{X + 6:.1f}' y='{Y - 5:.1f}' font-size='14' font-weight='bold' stroke='white' "
                     f"stroke-width='3' paint-order='stroke'>{_esc(p['name'])}</text>")
    # 指北、等高距
    parts.append(f"<text x='{W - M - 4}' y='{M + 16}' font-size='12' text-anchor='end'>N↑</text>")
    parts.append(f"<text x='{M}' y='{H + 12}' font-size='12'>等高距 {c['interval']:g} 公尺（單位：公尺）</text>")
    parts.append("</svg>")
    return "".join(parts), W, H + 22


_DIRS = ["東", "東北", "北", "西北", "西", "西南", "南", "東南"]


def _compass(dx: float, dy: float) -> str:
    ang = math.degrees(math.atan2(dy, dx)) % 360
    return _DIRS[int((ang + 22.5) // 45) % 8]


def _landform(c: dict, x: float, y: float) -> Tuple[str, float]:
    """程式判斷一個地點的地形和坡度（每單位距離升降幾公尺）"""
    h = 1.5
    z0 = elevation(c, x, y)
    gx = (elevation(c, x + h, y) - elevation(c, x - h, y)) / (2 * h)
    gy = (elevation(c, x, y + h) - elevation(c, x, y - h)) / (2 * h)
    g = math.hypot(gx, gy)
    iv = c["interval"]
    for up, name in ((1, "山頂（在最內圈的封閉等高線裡，四周都比較低）"), (-1, "窪地（在最內圈的封閉等高線裡，四周都比較高）")):
        top = _climb(c, x, y, up)
        if top is not None and abs(top - z0) < 1e-6:   # 這一點本身就是最高（低）點：山頂剛好等於某條等高線的高度也算
            return name, g
        band = math.floor(z0 / iv) * iv if up > 0 else math.ceil(z0 / iv) * iv
        inside = abs(z0 - band) > iv * 0.12   # 在那條等高線上面（邊上）不算在圈裡
        if top and inside and math.floor(top / iv) == math.floor(z0 / iv) and abs(top - z0) < iv:
            return name, g
    if g < c["interval"] / 100:
        return "平坦", g
    ux, uy = -gy / g, gx / g   # 沿著等高線的方向
    d = 4
    side = (elevation(c, x + d * ux, y + d * uy) + elevation(c, x - d * ux, y - d * uy)) / 2 - z0
    if side < -0.3 * g * d:
        return "山脊（等高線向低處凸出）", g
    if side > 0.3 * g * d:
        return "山谷（等高線向高處凸出）", g
    return "山坡", g


def _climb(c: dict, x: float, y: float, up: int) -> Optional[float]:
    """從這一點往高處（up=1）或低處（up=-1）走到山頂／谷底，走 12 單位內到得了就回那裡的海拔"""
    z = elevation(c, x, y)
    walked = 0.0
    while walked < 12:
        best = None
        for k in range(16):
            t = k * math.pi / 8
            nx, ny = x + 0.5 * math.cos(t), y + 0.5 * math.sin(t)
            nz = elevation(c, nx, ny)
            if (nz - z) * up > 1e-6 and (best is None or (nz - best[2]) * up > 0):
                best = (nx, ny, nz)
        if best is None:
            return z   # 到頂（底）了
        x, y, z = best
        walked += 0.5
    return None


def contour_facts(c: dict) -> str:
    iv = c["interval"]
    lines, info = [], []
    for p in c["points"]:
        z = elevation(c, p["x"], p["y"])
        form, g = _landform(c, p["x"], p["y"])
        lo = math.floor(z / iv) * iv
        near = min((lo, lo + iv), key=lambda v: abs(v - z))
        if abs(near - z) < iv * 0.12:
            # 剛好在等高線上：學生讀得到的就是那條線的高度（本機實測：寫「約 199 公尺」，AI 出了「高度差 201 公尺」）
            z = near
            text = f"海拔 {near:g} 公尺（剛好在 {near:g} 公尺等高線上）"
        else:
            text = f"海拔約 {z:.0f} 公尺，介於 {lo:g}～{lo + iv:g} 公尺的等高線之間（圖上只讀得出這個範圍）"
        info.append((p["name"], z, g))
        lines.append(f"{p['name']}（x={p['x']:g}, y={p['y']:g}）：{text}；地形：{form}")
    if len(info) >= 2:
        order = sorted(info, key=lambda t: -t[2])
        lines.append("坡度由陡到緩（附近等高線由密到疏）：" + "＞".join(n for n, _, _ in order))
        lines.append("海拔由高到低：" + "＞".join(n for n, _, _ in sorted(info, key=lambda t: -t[1])))
        pairs = []
        for i in range(len(info)):
            for j in range(i + 1, len(info)):
                a, b = info[i], info[j]
                pa = next(p for p in c["points"] if p["name"] == a[0])
                pb = next(p for p in c["points"] if p["name"] == b[0])
                dist = math.hypot(pa["x"] - pb["x"], pa["y"] - pb["y"])
                pairs.append(f"{a[0]}→{b[0]} 高度差約 {abs(a[1] - b[1]):.0f} 公尺、圖上距離 {dist:.0f}")
        lines.append("；".join(pairs))
        tops = [p for p in c["points"] if _landform(c, p["x"], p["y"])[0].startswith("山頂")]
        if len(tops) == 1 and len(c["points"]) >= 3:   # 登山路線：從各地點爬到山頂，平均坡度＝高度差÷圖上距離
            t = tops[0]
            zt = elevation(c, t["x"], t["y"])
            avg = [(p["name"], (zt - elevation(c, p["x"], p["y"])) / max(math.hypot(p["x"] - t["x"], p["y"] - t["y"]), 1e-6))
                   for p in c["points"] if p is not t]
            lines.append(f"從各地點直直爬到山頂（{t['name']}）的平均坡度（高度差÷圖上距離，愈大愈陡）："
                         + "、".join(f"{n} {v:.1f}" for n, v in avg)
                         + "；由陡到緩：" + "＞".join(n for n, _ in sorted(avg, key=lambda x: -x[1])))
    if c["river"]:
        s, e = c["river"][0], c["river"][-1]
        zs, ze = elevation(c, s["x"], s["y"]), elevation(c, e["x"], e["y"])
        hi, lo = (s, e) if zs > ze else (e, s)
        lines.append(f"河流：一端（x={s['x']:g}, y={s['y']:g}）海拔約 {zs:.0f} 公尺，另一端（x={e['x']:g}, y={e['y']:g}）約 {ze:.0f} 公尺，"
                     f"所以河水大致往{_compass(lo['x'] - hi['x'], lo['y'] - hi['y'])}流（由高處流向低處）")
    lines.append(f"地圖上方是北方，等高距 {iv:g} 公尺")
    return "\n".join(lines)


def _esc(t: str) -> str:
    return str(t).replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;").replace("'", "&#39;")


# ── 程式自己算答案（多一道驗算）────────────────────────────────────────────
# 題目是「哪一地最陡」「哪個月最多雨」「年溫差多少」這種圖上算得出來的，程式照資料算一次，和題目給的答案對；
# 對不上就是錯題（重出），兩個地點差不多（分不出答案）也重出。算不出來的題型回 None，交給驗算的 AI。
import re as _re

_LETTERS = "ABCDE"


def _opt(o) -> str:
    return _re.sub(r"^\s*[\(（]?[A-Ea-e][\)）.、．]\s*", "", str(o)).strip().rstrip("。")


def _given_index(answer, n: int) -> Optional[int]:
    m = _re.search(r"[A-E]", str(answer or "").upper())
    i = _LETTERS.index(m.group(0)) if m else -1
    return i if 0 <= i < n else None


_OTHER_OPT = r"(一樣|相同|差不多|無法判斷|不能判斷|無法比較|都一樣|以上皆非|都不是).*|.*(一樣|相同)$"


def _pick(names: List[str], opts: List[str]) -> Optional[List[Optional[int]]]:
    """選項是不是地名（「甲」「甲地」「甲點」）：回每個選項對到第幾個地名；
    「兩地相同」「無法判斷」這種選項對到 None。至少要有兩個地名選項，其他選項不是地名就回 None（這題程式算不了）"""
    strip = lambda t: _re.sub(r"(測站|地|點|處|站)$", "", _re.sub(r"\s*[（(][^）)]*[）)]\s*$", "", t.strip()))
    keys = [strip(n) for n in names]
    out = []
    for o in opts:
        t = strip(o)
        if t and t in keys:
            out.append(keys.index(t))
        elif _re.fullmatch(_OTHER_OPT, o):
            out.append(None)
        else:
            return None
    return out if sum(1 for x in out if x is not None) >= 2 else None


def check_answer(kind: str, chart: dict, stem: str, options, answer) -> Optional[Tuple[str, str]]:
    """回 ("ok", 說明)、("wrong", 原因)、("unclear", 原因) 或 None（這題程式算不了）"""
    if kind == "sci":   # 自然科看圖題：AI 填的 ask_part（正確答案指的構造）由 exam_service 放在 chart["_ask"]
        from services import sci_figures
        return sci_figures.check(chart, stem, options, answer, (chart or {}).get("_ask") or "")
    try:
        if kind == "contour":
            c = _clean_contour(chart)
            return _check_contour(c, stem, [_opt(o) for o in options or []], answer) if c else None
        if kind == "climate":
            c = _clean_climate(chart)
            return _check_climate(c, stem, [_opt(o) for o in options or []], answer) if c else None
    except Exception:
        return None
    return None


def _verdict(want: int, opts: List[str], answer, what: str) -> Tuple[str, str]:
    got = _given_index(answer, len(opts))
    if got == want:
        return "ok", f"程式依圖算過：{what}是 {_LETTERS[want]}（{opts[want]}），和答案一樣"
    return "wrong", (f"程式依圖算出{what}是 {_LETTERS[want]}（{opts[want]}），"
                     f"和題目給的答案 {_LETTERS[got] if got is not None else answer} 不一樣")


def _best(vals: List[Optional[float]], opts: List[str], answer, high: bool, what: str, close: float):
    """vals 和選項對齊；None 是「兩地相同」「無法判斷」這種選項（不參加比較，答它就是錯的）"""
    order = sorted((i for i in range(len(vals)) if vals[i] is not None), key=lambda i: -vals[i] if high else vals[i])
    if len(order) >= 2 and abs(vals[order[0]] - vals[order[1]]) < close:
        return "unclear", f"圖上{opts[order[0]]}和{opts[order[1]]}差不多，分不出{what}（要把地點放在差很多的地方）"
    return _verdict(order[0], opts, answer, what)


def _check_contour(c: dict, stem: str, opts: List[str], answer):
    names = [p["name"] for p in c["points"]]
    diff = _check_height_diff(c, names, stem, opts, answer)
    if diff:
        return diff
    idx = _pick(names, opts) if opts else None
    if idx is not None:
        pts = [c["points"][i] if i is not None else None for i in idx]
        steep = [_landform(c, p["x"], p["y"])[1] if p else None for p in pts]
        high = [elevation(c, p["x"], p["y"]) if p else None for p in pts]
        for want, pat in (("山頂", r"山頂|山峰|最高峰"), ("窪地", r"窪地|盆地")):
            # 「哪一個地點是山頂（窪地）」：程式判斷每個地點的地形，剛好一個是才算得出答案
            if _re.search(f"(哪一?個?|何者|何處|哪裡).{{0,12}}({pat})|({pat}).{{0,8}}(是|為)(哪|何)", stem):
                hits = [k for k, p in enumerate(pts) if p and _landform(c, p["x"], p["y"])[0].startswith(want)]
                if len(hits) != 1:
                    return "unclear", (f"圖上有 {len(hits)} 個地點是{want}，答案要剛好一個（把一個地點放在{want}最內圈）")
                return _verdict(hits[0], opts, answer, f"{want}的地點")
        tops = [k for k, p in enumerate(c["points"]) if _landform(c, p["x"], p["y"])[0].startswith("山頂")]
        steep_w = _re.search(r"最陡|較陡|坡度最大|坡度較大|最費力|最難爬|最吃力", stem)
        gentle_w = _re.search(r"最緩|較緩|最為平緩|最平緩|較平緩|坡度最小|坡度較小|最省力|較省力|最容易", stem)
        climb = _re.search(r"山頂|登頂|攻頂", stem) and _re.search(r"爬|登山|登頂|攻頂|出發", stem)   # 「規畫平緩的步道」是比當地坡度，不算
        if len(tops) == 1 and climb and bool(steep_w) != bool(gentle_w):
            # 登山路線：比「從這個地點爬到山頂」的平均坡度（高度差÷圖上距離），山頂本身不算出發點
            # （線上實測：題目同時有「海拔最高」和「最省力」，程式就沒有算，選項裡還有山頂）
            t = c["points"][tops[0]]
            zt = elevation(c, t["x"], t["y"])
            avg = [None if (p is None or p is t) else
                   (zt - elevation(c, p["x"], p["y"])) / max(math.hypot(p["x"] - t["x"], p["y"] - t["y"]), 1e-6) for p in pts]
            if sum(v is not None for v in avg) >= 2:
                close = max(v for v in avg if v is not None) * 0.1
                return _best(avg, opts, answer, bool(steep_w), "爬到山頂平均坡度最陡的地點" if steep_w else "爬到山頂最省力（平均坡度最緩）的地點", close)
        asks = [(k, w) for k, w in (
            ("steep", _re.search(r"最陡|較陡|坡度最大|坡度較大|最費力|最難爬", stem)),
            ("gentle", _re.search(r"最緩|較緩|最平緩|較平緩|坡度最小|坡度較小|最省力|較省力|最平坦|最容易", stem)),
            ("high", _re.search(r"海拔最高|地勢最高|最高的|海拔較高|地勢較高", stem)),
            ("low", _re.search(r"海拔最低|地勢最低|最低的|海拔較低|地勢較低", stem))) if w]
        if len(asks) != 1:
            return None
        k = asks[0][0]
        if k in ("steep", "gentle"):
            close = max(v for v in steep if v is not None) * 0.15
            return _best(steep, opts, answer, k == "steep", "坡度最陡的地點" if k == "steep" else "坡度最緩的地點", close)
        return _best(high, opts, answer, k == "high", "海拔最高的地點" if k == "high" else "海拔最低的地點", c["interval"] / 2)
    forms = {"山頂": "山頂", "山峰": "山頂", "山脊": "山脊", "稜線": "山脊", "山谷": "山谷", "河谷": "山谷", "窪地": "窪地", "盆地": "窪地"}
    mapped = [next((v for k, v in forms.items() if k in o), None) for o in opts]
    named = [n for n in names if _re.search(f"{n}(地|點|處)", stem)]
    real = [m for m in mapped if m]   # 「台地」「平原」這種選項是誘答，不參加比對
    if opts and len(real) >= 2 and len(set(real)) == len(real) and len(named) == 1:
        p = c["points"][names.index(named[0])]
        form = _landform(c, p["x"], p["y"])[0][:2]
        if form not in mapped:
            return "unclear", f"程式判斷{named[0]}地是{form}，選項裡沒有（地點要放在明顯的山頂、山脊或山谷上）"
        return _verdict(mapped.index(form), opts, answer, f"{named[0]}地的地形")
    if c["river"] and _re.search(r"流向|往.{0,5}流|流去|流動", stem) and opts and all(
            _re.fullmatch(r"(向|往|朝)?正?(東北|東南|西北|西南|東|西|南|北)(方|方向|邊)?(流)?", o) for o in opts):
        s, e = c["river"][0], c["river"][-1]
        hi, lo = (s, e) if elevation(c, s["x"], s["y"]) > elevation(c, e["x"], e["y"]) else (e, s)
        d = _compass(lo["x"] - hi["x"], lo["y"] - hi["y"])
        dirs = [_re.sub(r"^(向|往|朝)?正?|(方|方向|邊|流)+$", "", o) for o in opts]
        if d not in dirs:
            return "unclear", f"程式算出河水往{d}流，選項裡沒有"
        return _verdict(dirs.index(d), opts, answer, "河水流向")
    return None


def _check_height_diff(c: dict, names: List[str], stem: str, opts: List[str], answer):
    """「甲、乙兩地的高度差（相對高度）是多少」：兩個地點都要在等高線上，圖上才讀得出確切的高度差"""
    if not _re.search(r"高度差|相對高度|高差|相差.{0,4}公尺|高出.{0,4}公尺", stem) or not opts:
        return None
    vals = [_re.fullmatch(r"(?:約\s*)?(\d+(?:\.\d+)?)\s*(公尺|m|M)?", o.replace(",", "")) for o in opts]
    named = [n for n in names if _re.search(f"{n}(地|點|處|、|和|與|兩)", stem)]
    if not all(vals) or len(named) != 2:
        return None
    iv = c["interval"]
    zs = []
    for n in named:
        p = c["points"][names.index(n)]
        z = elevation(c, p["x"], p["y"])
        near = round(z / iv) * iv
        if abs(near - z) > iv * 0.12:
            return "unclear", f"{n}地不在等高線上，圖上讀不出確切的海拔，高度差算不出來（地點要放在等高線上）"
        zs.append(near)
    want = abs(zs[0] - zs[1])
    nums = [float(m.group(1)) for m in vals]
    best = min(range(len(nums)), key=lambda i: abs(nums[i] - want))
    if abs(nums[best] - want) > iv / 2:
        return "wrong", f"程式依圖算出{named[0]}、{named[1]}兩地高度差是 {want:g} 公尺，選項裡沒有"
    return _verdict(best, opts, answer, f"{named[0]}、{named[1]}兩地的高度差")


_CN_MONTH = {"一": 1, "二": 2, "三": 3, "四": 4, "五": 5, "六": 6, "七": 7, "八": 8, "九": 9, "十": 10, "十一": 11, "十二": 12}
_MONTH = r"(\d{1,2}|十[一二]?|[一二三四五六七八九])\s*月(?:份)?"


def _month_no(t: str) -> Optional[int]:
    n = int(t) if t.isdigit() else _CN_MONTH.get(t)
    return n if n and 1 <= n <= 12 else None


def _months(opts: List[str]) -> Optional[List[int]]:
    """選項都是月份（「8月」「八月」）：回 0～11"""
    out = []
    for o in opts:
        m = _re.fullmatch(_MONTH, o)
        n = _month_no(m.group(1)) if m else None
        if not n:
            return None
        out.append(n - 1)
    return out


def _check_climate(c: dict, stem: str, opts: List[str], answer):
    st = c["stations"]
    if not opts:
        return None
    if len(st) == 1 and _re.search(r"最(暖|熱).{0,8}最冷|最冷.{0,8}最(暖|熱)", stem):
        # 「最暖月和最冷月分別是」：選項是「7月和1月」
        pairs = [_re.fullmatch(_MONTH + r"\s*(?:和|與|、|，|,|及|；)\s*" + _MONTH, o) for o in opts]
        if all(pairs) and all(_month_no(m.group(1)) and _month_no(m.group(2)) for m in pairs):
            t = st[0]["temps"]
            hot = max(range(12), key=lambda i: t[i])
            cold = min(range(12), key=lambda i: t[i])
            if sorted(t)[-1] - sorted(t)[-2] < 0.5 or sorted(t)[1] - sorted(t)[0] < 0.5:
                return "unclear", "圖上最暖（或最冷）的月份有兩個差不多，分不出答案"
            hot_first = _re.search(r"最(暖|熱)", stem).start() < _re.search(r"最冷", stem).start()
            want = (hot + 1, cold + 1) if hot_first else (cold + 1, hot + 1)
            got = [(_month_no(m.group(1)), _month_no(m.group(2))) for m in pairs]
            if want not in got:
                return "wrong", f"程式依圖算出是 {want[0]} 月和 {want[1]} 月，選項裡沒有"
            return _verdict(got.index(want), opts, answer, "最暖月和最冷月")
        return None
    if len(st) == 1 and _re.search(r"降水|降雨|雨量|乾燥|乾季|雨季|多雨|少雨", stem) and _re.search(r"集中|特徵|型態|分布|季節|季", stem):
        # 降水集中的季節：程式算 5～10 月的雨量占全年幾成
        r = st[0]["rains"]
        share = sum(r[4:10]) / sum(r) if sum(r) else 0.5
        kinds = []
        for o in opts:
            if _re.search(r"夏雨|集中(在|於)?夏|夏季(多雨|降水|雨量多)|夏(季)?[溼濕]冬(季)?乾", o):
                kinds.append("summer")
            elif _re.search(r"冬雨|集中(在|於)?冬|冬季(多雨|降水|雨量多)|冬(季)?[溼濕]夏(季)?乾", o):
                kinds.append("winter")
            elif _re.search(r"均勻|平均分布|無明顯(乾溼|乾濕)", o):
                kinds.append("even")
            else:
                kinds.append(None)
        named = [k for k in kinds if k]
        seasons = [_re.fullmatch(r"(?:在|於)?(春|夏|秋|冬)(季|天)?", o) for o in opts]
        if len(named) < 2 and sum(bool(m) for m in seasons) >= 2:
            # 選項只寫季節（本機實測：圖上冬天雨多，AI 出的答案卻是「夏季」，驗算的 AI 也說對）：
            # 程式算各季的雨量（春 3～5 月、夏 6～8 月、秋 9～11 月、冬 12～2 月）
            sums = _season_rain(r)
            dry = bool(_re.search(r"乾|少雨|最少|最低", stem))
            vals = [sums[m.group(1)] if m else None for m in seasons]
            return _best(vals, opts, answer, not dry, "雨量最少的季節" if dry else "雨量最多（降水最集中）的季節", 60)
        if len(named) >= 2 and len(set(named)) == len(named):
            want = "summer" if share >= 0.65 else "winter" if share <= 0.35 else ("even" if 0.42 <= share <= 0.58 else None)
            if want is None:
                return "unclear", f"5～10 月的雨量占全年 {share * 100:.0f}%，看不出明顯集中在哪一季（要讓差別明顯）"
            if want in kinds:
                return _verdict(kinds.index(want), opts, answer, f"降水特徵（5～10 月雨量占全年 {share * 100:.0f}%）")
    months = _months(opts)
    if months is not None and len(st) == 1:
        t, r = st[0]["temps"], st[0]["rains"]
        for pat, vals, high, what in ((r"最多雨|雨量最多|降雨最多|雨量最高", r, True, "雨量最多的月份"),
                                      (r"最少雨|雨量最少|降雨最少|雨量最低", r, False, "雨量最少的月份"),
                                      (r"最暖|最熱|氣溫最高|均溫最高", t, True, "氣溫最高的月份"),
                                      (r"最冷|氣溫最低|均溫最低", t, False, "氣溫最低的月份")):
            if _re.search(pat, stem):
                return _best([vals[m] for m in months], opts, answer, high, what, 0.5 if vals is t else 5)
        return None
    if _re.search(r"年溫差", stem) and len(st) == 1:
        nums = [_re.fullmatch(r"(?:約\s*)?(-?\d+(?:\.\d+)?)\s*(°C|℃|度)?", o) for o in opts]
        if all(nums):
            want = max(st[0]["temps"]) - min(st[0]["temps"])
            vals = [float(m.group(1)) for m in nums]
            best = min(range(len(vals)), key=lambda i: abs(vals[i] - want))
            if abs(vals[best] - want) > 0.6:
                return "unclear", f"程式算出年溫差 {want:.1f}°C，選項裡沒有"
            return _verdict(best, opts, answer, "年溫差")
        return None
    names = [s["name"] for s in st]
    idx = _pick(names, opts) if len(st) == 2 else None
    if idx is not None and len([i for i in idx if i is not None]) == len({i for i in idx if i is not None}):
        ss = [st[i] if i is not None else None for i in idx]
        mean = lambda s: sum(s["temps"]) / 12
        for pat, f, high, what, close in (
                (r"(緯度|海拔).{0,6}(較高|最高)|年均溫.{0,4}(較低|最低)|氣溫.{0,4}(較低|最低)|較冷",
                 mean, False, "年均溫較低（緯度或海拔較高）的測站", 1),
                (r"(緯度|海拔).{0,6}(較低|最低)|年均溫.{0,4}(較高|最高)|氣溫.{0,4}(較高|最高)|較暖|較熱",
                 mean, True, "年均溫較高（緯度或海拔較低）的測站", 1),
                (r"年溫差.{0,4}(較大|最大|大)", lambda s: max(s["temps"]) - min(s["temps"]), True, "年溫差較大的測站", 1),
                (r"年溫差.{0,4}(較小|最小|小)", lambda s: max(s["temps"]) - min(s["temps"]), False, "年溫差較小的測站", 1),
                (r"(年雨量|年降雨量|全年雨量).{0,4}(較多|最多|多)", lambda s: sum(s["rains"]), True, "年雨量較多的測站", 100),
                (r"(年雨量|年降雨量|全年雨量).{0,4}(較少|最少|少)", lambda s: sum(s["rains"]), False, "年雨量較少的測站", 100),
                (r"冬(季|天).{0,6}(雨量|降雨|雨).{0,4}(較多|最多|多)|冬雨",
                 lambda s: s["rains"][11] + s["rains"][0] + s["rains"][1], True, "冬季雨量較多的測站", 30),
                (r"夏(季|天).{0,6}(雨量|降雨|雨).{0,4}(較多|最多|多)|夏雨",
                 lambda s: _share(s["rains"]), True, "夏雨型（5～10 月雨量占全年比例較高）的測站", 0.1)):
            if _re.search(pat, stem):
                return _best([f(s) if s else None for s in ss], opts, answer, high, what, close)
    return None


# 題目把圖上要讀的東西直接寫出來（本機實測：「乙地位於等高線分布極為密集的山坡」「甲地海拔為 250 公尺」、
# 選項「甲地（等高線最為密集）」），學生不用讀圖就答得出來
_TELLS = {
    "contour": r"(密集|稀疏|尖端|凸出|山脊|山谷|河谷|山頂|窪地|陡坡|緩坡|海拔\s*\d+)",
    "climate": r"((最暖|最熱|最冷|最多雨|最少雨|雨量最多|雨量最少)的?(月|月份)?(為|是|在)\s*\d+\s*月|(年溫差|年雨量|年均溫)(為|是|約|達)\s*\d+)",
}
# 地名後面接「位於、在、為、的、（」這種描述它的詞，才算在描述那個地點（「從甲地走到山頂」的山頂是目的地，不算）
_LINK = r"(位於|位在|處於|在|為|是|的|附近|一帶|[（(]|海拔(為|是|約)?)"


_ASKING = _re.compile(r"何|哪|誰|是否|嗎|多少|幾|為什麼|怎麼|如何|[？?]")
_PLACES = ("臺北|台北|新北|基隆|桃園|新竹|苗栗|臺中|台中|彰化|南投|雲林|嘉義|臺南|台南|高雄|屏東|宜蘭|花蓮|臺東|台東|"
           "澎湖|金門|馬祖|恆春|阿里山|玉山|合歡山|蘭嶼|綠島")


def _statements(stem: str) -> List[str]:
    """題幹裡的敘述句（不是在問問題的那幾句）：洩題是「敘述」把答案說出來，問句裡出現「最陡」是在問"""
    return [c for c in _re.split(r"[，,。；;：:！!\n]", stem or "") if c.strip() and not _ASKING.search(c)]


def _numbers(text: str) -> List[Tuple[float, int]]:
    """題幹裡的數字（月份、等高距不算）：(數值, 位置)"""
    out = []
    for m in _re.finditer(r"\d+(?:\.\d+)?", text or ""):
        head = text[max(0, m.start() - 5):m.start()]
        if _re.match(r"\s*(個?月|年|季|題|人|天|日)", text[m.end():m.end() + 3]) or "距" in head:
            continue
        out.append((float(m.group(0)), m.start()))
    return out


def tells_chart(kind: str, chart, stem: str, options) -> Optional[str]:
    """題目把圖上要讀的東西直接寫出來了（學生不用讀圖就答得出來）：回原因，沒有回 None。
    全部是程式判斷，不花 AI 額度；各子題常見的洩題寫法都列在下面（都是實測遇到的）。"""
    if kind == "sci":
        from services import sci_figures
        return sci_figures.tells(chart, stem, options)
    pat = _TELLS.get(kind)
    if not pat or not isinstance(chart, dict):
        return None
    if kind == "contour":
        names = [str(p.get("name") or "") for p in chart.get("points") or [] if isinstance(p, dict)]
    else:
        names = [str(s.get("name") or "") for s in chart.get("stations") or [] if isinstance(s, dict)]
    names = [_re.escape(_re.sub(r"(地|測站|站)$", "", n)) for n in names if n]
    if not names:
        return None
    stem = stem or ""
    N = "|".join(names)
    said = _statements(stem)
    # ── 每種圖都一樣 ──
    for text in [stem] + [str(o) for o in options or []]:   # 把程式給的事實整段抄進題目（本機實測：「【地圖資料】甲地：海拔約 482 公尺…」）
        m = _re.search(r"地圖資料|圖的資料|圖上資料|程式算|程式判斷", text)
        if m:
            return f"題目把圖上的資料抄進來了（「{m.group(0)}」），學生不用讀圖就答得出來"
    # 題幹寫出排序（本機實測：「坡度由陡到緩的排序為甲＞丙＞乙，請判斷是否正確」）：排序就是答案；選項寫排序可以
    m = _re.search(f"({N})(地|點|站)?\\s*[＞>＜<]\\s*({N})", stem)
    if m:
        return f"題目寫出了排序（「{m.group(0)}」），那就是答案，要讓學生自己從圖上比"
    # 敘述句裡說誰比較怎樣（「甲地坡度較陡」「丙地離山頂最遠」「甲地比乙地冷」）
    cmp_words = "陡|緩|密|疏|遠|近" if kind == "contour" else "暖|冷|熱|涼|高|低|大|小|多|少"
    for c in said:
        for m in _re.finditer(f"({N})(地|點|站)?([^，。]{{0,8}}?)(較|最|比|更)[^，。]{{0,6}}?({cmp_words})", c):
            # 「甲地最多雨的月份」是在講要問的東西（後面接「的」），不是說答案；「丁地位於坡度最緩的地方」才是
            if _re.match(r"[雨溫熱冷暖]?的", c[m.end():]) and not _re.search(r"位於|位在|在|是|為|屬", m.group(3)):
                continue
            return f"題目直接說了誰比較怎樣（「{m.group(0)}」），那就是答案，要讓學生自己從圖上比"
    if kind == "contour":
        # 題幹寫出海拔（本機實測：「四個地點的海拔高度分別為 835 公尺、299 公尺…」「乙地的海拔高度約為400公尺」）
        m = _re.search(r"(海拔|高度|高程)[^，。；？?]{0,8}?\d{2,}\s*(公尺|m\b)", stem)
        if m:
            return f"題目寫出了海拔（「{m.group(0)[:24]}」），要讓學生自己從等高線讀"
        # 「甲地剛好坐落在標示為 250 公尺的等高線上」（線上實測）：等於直接給海拔；「等高距為 50 公尺的等高線地形圖」不算
        for m in _re.finditer(r"\d{2,}\s*公尺的?等高線(?!地形?圖)", stem):
            if "距" not in stem[max(0, m.start() - 5):m.start()]:
                return f"題目寫出了地點在哪一條等高線上（「{m.group(0)}」），要讓學生自己從圖上讀"
        # 「甲地比乙地高 150 公尺」「兩地相差 150 公尺」：高度差就是答案
        m = _re.search(r"(高出|低於|高了|低了|相差|差距|落差|高|低)\s*約?\s*\d{2,}\s*公尺", "".join(said))
        if m:
            return f"題目寫出了高度差（「{m.group(0)}」），那就是答案"
        # 程式算的海拔、高度差出現在題幹裡（換了寫法的也抓得到）
        facts = set()
        pts = [p for p in chart.get("points") or [] if isinstance(p, dict)]
        zs = [elevation(chart, p["x"], p["y"]) for p in pts]
        iv = chart.get("interval") or 1
        for z in zs:
            facts.add(round(z))
            if abs(round(z / iv) * iv - z) < iv * 0.12:
                facts.add(round(z / iv) * iv)
        facts |= {round(abs(a - b)) for i, a in enumerate(zs) for b in zs[i + 1:]}
        for v, at in _numbers(stem):
            if v >= 10 and round(v) in facts and _re.match(r"\s*(公尺|m\b)", stem[at + len(f"{v:g}"):] or ""):
                return f"題目寫出了圖上要讀的海拔或高度差（{v:g} 公尺），要讓學生自己從等高線讀"
        # 河水往哪流（「河水往東北流」「河流由甲地流向乙地」）
        for c in said:
            m = _re.search(r"(往|向|朝)正?(東北|東南|西北|西南|東|西|南|北)方?流|由\s*[甲乙丙丁]地?\s*流(向|往|到)|流向\s*[甲乙丙丁]", c)
            if m:
                return f"題目寫出了河水流向（「{m.group(0)}」），那就是答案"
        # 「爬到山頂的丁」：登山路線的題目要講山頂在哪（目的地），不算洩題
        climb = bool(_re.search(r"爬|登山|登頂|攻頂|出發", stem))
        if climb:
            pat = pat.replace("|山頂", "")
        # 「A. 等高線最密集的甲地」「位於平緩山麓的丁地」（本機實測）：特徵寫在地點前面，選項自己就說了答案
        attr = (r"(等高線[^，。；？?]{0,5}?(密集|稀疏|最密|最疏|間距最?(寬|窄|大|小))|陡峭|平緩|較陡|較緩|最陡|最緩|"
                r"海拔[^，。；？?]{0,3}?(最高|最低)|窪地|鞍部|山谷|山脊|河谷" + ("" if climb else r"|最高點|山頂") + ")")
        rev = _re.compile(f"{attr}[^，。；？?]{{0,5}}?的({N})(地|點|處)")
        for text in said + [str(o) for o in options or []]:
            m = rev.search(text)
            if m:
                return f"題目直接寫出圖上要讀的東西（「{m.group(0)[:24]}」），學生不用讀圖就答得出來"
        near = _re.compile(f"({N})(地|點|處)?[：:，,\\s]?(?:{_LINK}[^，。；？?]{{0,12}}?{pat}|的?海拔(為|是|約)?\\s*\\d+)")
    else:
        # 寫出氣溫、雨量的數字（圖上要讀的）：「7 月均溫 28.6°C」「年雨量 2000 毫米」
        m = _re.search(r"\d+(\.\d+)?\s*(°C|℃|度C|mm|毫米|公釐|公厘)", stem) or \
            _re.search(r"(均溫|氣溫|溫度|雨量|降雨量|降水量|年溫差)[^，。；？?]{0,6}?\d+(\.\d+)?\s*度?", "".join(said))
        if m:
            return f"題目寫出了圖上的數字（「{m.group(0)}」），要讓學生自己從圖上讀"
        vals = set()
        for st in chart.get("stations") or []:
            t, r = st.get("temps") or [], st.get("rains") or []
            vals |= {round(v, 1) for v in t} | {round(v) for v in r if v >= 10}
            if t:
                vals |= {round(max(t) - min(t), 1), round(sum(t) / 12, 1)}
            if r:
                vals.add(round(sum(r)))
                vals |= {round(v) for v in _season_rain(r).values()}
        for v, _ in _numbers(stem):
            if v >= 5 and (round(v, 1) in vals or round(v) in vals) and v not in (100.0,):
                return f"題目寫出了圖上的數字（{v:g}），要讓學生自己從圖上讀"
        for c in said:
            # 「7 月最熱」「8 月雨量最多」
            m = _re.search(r"\d{1,2}\s*月[^，。]{0,4}(最熱|最暖|最冷|氣溫最高|氣溫最低|雨量最多|雨量最少|最多雨|最少雨)", c)
            if m:
                return f"題目寫出了最熱（最多雨）的月份（「{m.group(0)}」），那就是答案"
            # 「此地夏雨冬乾」「降水集中在夏季」
            m = _re.search(r"夏雨|冬雨|夏乾|冬乾|(降水|降雨|雨量|雨)(主要|大多)?集中(在|於)[^，。]{0,3}?(夏|冬|春|秋)|"
                           r"(最多雨|雨量最多|降水最多|降雨最多)的?(季節|季)?(是|為|在)\s*(春|夏|秋|冬)|"
                           r"(夏|冬)(季|天)(多雨|少雨|比較多雨|比較乾)", c)
            if m:
                return f"題目寫出了降水集中的季節（「{m.group(0)}」），那就是答案"
            # 「甲地位於北部」「乙地在山上」：等於告訴學生誰的緯度、海拔高
            m = _re.search(f"({N})(地|測站|站)?{_LINK}?[^，。]{{0,6}}?(北部|南部|中部|東部|西部|北方|南方|高山|山區|山上|山地|平地|平原|"
                           f"沿海|海邊|盆地|高緯|低緯|赤道|{_PLACES})", c)
            if m:
                return f"題目寫出了測站在哪裡（「{m.group(0)}」），學生不用讀圖就答得出來；測站只叫甲地、乙地"
        near = _re.compile(f"({N})(地|測站|站)?[^，。；？?]{{0,6}}?{pat}")
    for text in [stem] + [str(o) for o in options or []]:
        m = near.search(text)
        if m:
            return f"題目直接寫出圖上要讀的東西（「{m.group(0)[:24]}」），學生不用讀圖就答得出來"
    return None


def uses_chart(kind: str, chart, stem: str, options, answer=None) -> Optional[str]:
    """等高線題一定要用到圖上的地點（甲、乙…）；只問河水往哪個方位流的例外。
    本機實測：「當等高線通過河谷時，彎曲方向有什麼特點」——附了圖，但不看圖也答得出來。
    answer（選擇題的答案字母）：正確的選項也要指到圖上的東西（地點、方位、數字、排序），
    本機實測：「河水由海拔高處流向海拔低處」是對的，可是不看圖也選得出來"""
    if kind == "sci":
        from services import sci_figures
        return sci_figures.uses(chart, stem, options, answer)
    if not isinstance(chart, dict):
        return None
    text = " ".join([stem or ""] + [str(o) for o in options or []])
    # 題目提到的地點、測站圖上要有（線上實測 12/17：題目比較甲地、乙地，附的圖只有甲地一個測站，數字也全對不上；
    # 一批出好幾題時 AI 調換了題目順序，圖就接到別題上了）
    on_map = {str(x.get("name") or "")[:1] for x in (chart.get("points") or chart.get("stations") or []) if isinstance(x, dict)}
    named = set(_re.findall(r"[甲乙丙丁戊]", text))
    if on_map and named - on_map:
        return (f"題目提到的{'地點' if kind == 'contour' else '測站'}（{'、'.join(sorted(named - on_map))}）圖上沒有，"
                f"題目和附的圖對不起來（圖上只有{'、'.join(sorted(on_map))}）")
    if kind != "contour":
        return None
    names = [str(p.get("name") or "") for p in chart.get("points") or [] if isinstance(p, dict)]
    m = _re.search(r"[A-D]", str(answer or "").upper())
    k = "ABCD".index(m.group(0)) if m else -1
    if options and 0 <= k < len(options):
        right = _opt(options[k])
        if not (any(n and n[0] in right for n in names) or _re.search(r"東|西|南|北|\d|[＞>＜<]", right)):
            return f"正確的選項（「{right[:20]}」）沒有指到圖上的地點、方位或數字，不看圖、只靠原理也選得出來"
    if any(n and n in text for n in names):
        return None
    opts = [_opt(o) for o in options or []]
    if chart.get("river") and opts and all(_re.fullmatch(r"(向|往|朝)?正?(東北|東南|西北|西南|東|西|南|北)(方|方向|邊)?(流)?", o) for o in opts):
        return None
    return "題目沒有用到圖上的地點（" + "、".join(names) + "），不看圖、只靠原理也答得出來"


# ── 自然科實驗／數據題組：題材裡的數據表由程式畫成圖 ─────────────────────────
# 自然題組的題材照提示詞用文字表格寫數據（「時間(分)｜溫度(°C)」）。程式把這張表畫成折線圖或長條圖，附在題組上
# （和社會的氣候圖一樣是程式畫的 SVG，不叫 AI、不花額度；圖的數字直接來自題材，一定和題目一致）。
# 表格的結果是文字（「維持淡藍色」「呈現紅黃色」）、或只有一列數字，就不畫（畫了也看不出東西）。
import re as _re_sci

_SCI_NUM = _re_sci.compile(r"^約?\s*([+-−]?\d+(?:\.\d+)?)\s*[A-Za-zμ°℃％%/．.\s公克毫升秒分鐘小時次個顆滴度]*$")
_SCI_COLORS = ["#2471a3", "#c0392b", "#27ae60"]


def _sci_num(cell: str) -> Optional[float]:
    m = _SCI_NUM.match((cell or "").strip().replace("−", "-"))
    return float(m.group(1).replace("−", "-")) if m else None


def _sci_table(context: str) -> Optional[List[List[str]]]:
    """題材裡第一張用「｜」分欄的表（連續兩行以上）"""
    rows: List[List[str]] = []
    for line in (context or "").split("\n"):
        cells = [c.strip() for c in _re_sci.split(r"[｜|]", line)]
        if len(cells) >= 2:
            rows.append(cells)
        elif len(rows) >= 2:
            break
        else:
            rows = []
    return rows if len(rows) >= 3 else None


def tidy_sci_table(context: str) -> str:
    """AI 有時把表格寫在同一行、用「；」分列（12/18 線上實測：「記錄如下：物鏡倍率｜細胞數；4倍｜52個；10倍｜14個」），
    這樣程式畫不出圖、考卷也排不成表格：改成一列一行。本來就一列一行的不動。"""
    out = []
    for line in (context or "").split("\n"):
        parts = [p for p in _re_sci.split(r"[；;]", line)]
        if sum(1 for p in parts if _re_sci.search(r"[｜|]", p)) < 3:
            out.append(line)
            continue
        rows, after = [], []
        for k, p in enumerate(parts):
            if _re_sci.search(r"[｜|]", p) and not after:
                if not rows:   # 第一列前面的說明文字（「記錄如下：」）留在原本那一行
                    m = _re_sci.match(r"^(.*[：:。，,]\s*)([^：:。，,]*[｜|].*)$", p)
                    if m:
                        out.append(m.group(1).rstrip())
                        p = m.group(2)
                end = _re_sci.match(r"^(.*?[｜|][^。]*?)\s*[。]\s*(.*)$", p)
                if end:   # 最後一列後面接著寫的文字（「。她發現…」）放到表格下面
                    rows.append(end.group(1).strip())
                    if end.group(2).strip():
                        after.append(end.group(2).strip())
                else:
                    rows.append(p.strip())
            else:
                (after if rows else out).append(p.strip())
        out.extend(r for r in rows if r)
        if after:
            out.append("；".join(after))
    return "\n".join(out)


def science_chart(context: str) -> Optional[dict]:
    """自然題組的題材 → 程式畫的圖（content.figure 的格式，和 render 一樣）；畫不出有意義的圖回 None。
    第一欄是數字（時間、溫度、距離…）：折線圖；第一欄是名稱（甲、乙、丙試管）：長條圖。
    只有一樣的數字（控制變因，例如每支試管都加 2 mL）不畫；有文字結果的欄位就整張不畫。"""
    try:
        table = _sci_table(context)
        if not table:
            return None
        head, body = table[0], [r for r in table[1:] if len(r) == len(table[0])]
        if len(body) < 2 or len(body) > 12 or len(head) < 2:
            return None
        cols = list(zip(*body))
        nums = [[_sci_num(c) for c in col] for col in cols]
        numeric = [all(v is not None for v in col) for col in nums]
        if any(not numeric[j] for j in range(1, len(head))):
            return None   # 結果是文字（顏色、有沒有氣泡…）：畫不出來
        varying = [j for j in range(1, len(head)) if len(set(nums[j])) > 1]
        if numeric[0]:
            x = 0
        elif len(varying) >= 2:
            # 第一欄是組別（甲、乙、丙），後面第一個會變的數字是操縱變因（光照時數、溫度…）：拿它當橫軸畫折線，
            # 不要把操縱變因和結果畫在同一個縱軸上（單位不同）
            x = varying.pop(0)
        else:
            x = None
        ys = varying[:3]
        if not ys:
            return None
        line = x is not None
        if line and len(set(nums[x])) != len(nums[x]):
            return None
        if line and x:
            head, body = [head[x]] + head[1:], [[r[x]] + r[1:] for r in body]
            nums = [nums[x]] + nums[1:]
        svg, w, h = _sci_svg(head, body, nums, ys, line)
    except Exception:
        return None
    url = "data:image/svg+xml;base64," + base64.b64encode(svg.encode("utf-8")).decode("ascii")
    return {"image": url, "w": w, "h": h, "kind": "chart", "chart_kind": "science",
            "description": f"程式依題材的數據畫的{'折線圖' if line else '長條圖'}（{head[0]}與{'、'.join(head[j] for j in ys)}）"}


def _sci_ticks(lo: float, hi: float) -> Tuple[float, float, float]:
    span = hi - lo or abs(hi) or 1
    raw = span / 5
    mag = 10 ** math.floor(math.log10(raw))
    step = next(m * mag for m in (1, 2, 2.5, 5, 10) if m * mag >= raw)
    return math.floor(lo / step) * step, math.ceil(hi / step) * step, step


def _sci_svg(head, body, nums, ys, line) -> Tuple[str, int, int]:
    W, H = 380, 250
    L, R, T, B = 52, W - 16, 26 + 14 * (len(ys) > 1), H - 42
    vals = [v for j in ys for v in nums[j]]
    lo = min(0.0, min(vals)) if not line or min(vals) >= 0 and min(vals) < (max(vals) - min(vals)) else min(vals)
    ylo, yhi, ystep = _sci_ticks(lo, max(vals))
    if yhi == ylo:
        yhi = ylo + ystep

    def py(v):
        return B - (v - ylo) / (yhi - ylo) * (B - T)

    font = "Noto Sans TC, Microsoft JhengHei, PingFang TC, sans-serif"
    p = [f"<svg xmlns='http://www.w3.org/2000/svg' width='{W}' height='{H}' viewBox='0 0 {W} {H}' font-family='{font}'>",
         f"<rect width='{W}' height='{H}' fill='white'/>"]
    k = 0
    while ylo + k * ystep <= yhi + 1e-9:
        v = ylo + k * ystep
        p.append(f"<line x1='{L}' y1='{py(v):.1f}' x2='{R}' y2='{py(v):.1f}' stroke='#ddd'/>")
        p.append(f"<text x='{L - 5}' y='{py(v) + 4:.1f}' font-size='10' text-anchor='end'>{v:g}</text>")
        k += 1
    yname = head[ys[0]] if len(ys) == 1 else ""
    if yname:
        p.append(f"<text x='{L}' y='{T - 8}' font-size='10' text-anchor='middle'>{_esc(yname)}</text>")
    n = len(body)
    if line:
        xs = nums[0]
        xlo, xhi, xstep = _sci_ticks(min(xs), max(xs))
        if min(xs) >= 0 and xlo < 0:
            xlo = 0

        def px(v):
            return L + (v - xlo) / ((xhi - xlo) or 1) * (R - L)
        k = 0
        while xlo + k * xstep <= xhi + 1e-9:
            v = xlo + k * xstep
            p.append(f"<text x='{px(v):.1f}' y='{B + 14}' font-size='10' text-anchor='middle'>{v:g}</text>")
            k += 1
        for s, j in enumerate(ys):
            c = _SCI_COLORS[s]
            pts = " ".join(f"{px(x):.1f},{py(y):.1f}" for x, y in zip(xs, nums[j]))
            p.append(f"<polyline points='{pts}' fill='none' stroke='{c}' stroke-width='2'/>")
            for x, y in zip(xs, nums[j]):
                p.append(f"<circle cx='{px(x):.1f}' cy='{py(y):.1f}' r='3' fill='{c}'/>")
    else:
        cw = (R - L) / n
        bw = cw * 0.7 / len(ys)
        for i, row in enumerate(body):
            p.append(f"<text x='{L + (i + 0.5) * cw:.1f}' y='{B + 14}' font-size='10' text-anchor='middle'>{_esc(row[0][:6])}</text>")
            for s, j in enumerate(ys):
                v = nums[j][i]
                x = L + i * cw + cw * 0.15 + s * bw
                top = py(max(v, ylo))
                p.append(f"<rect x='{x:.1f}' y='{top:.1f}' width='{bw:.1f}' height='{max(0.0, py(ylo) - top):.1f}' fill='{_SCI_COLORS[s]}'/>")
    p.append(f"<text x='{(L + R) / 2:.0f}' y='{H - 8}' font-size='10' text-anchor='middle'>{_esc(head[0])}</text>")
    if len(ys) > 1:
        x = L
        for s, j in enumerate(ys):
            p.append(f"<rect x='{x}' y='8' width='10' height='10' fill='{_SCI_COLORS[s]}'/>")
            p.append(f"<text x='{x + 14}' y='17' font-size='10'>{_esc(head[j][:12])}</text>")
            x += 24 + 11 * len(head[j][:12])
    p.append(f"<rect x='{L}' y='{T}' width='{R - L}' height='{B - T}' fill='none' stroke='#555'/>")
    p.append("</svg>")
    return "".join(p), W, H
