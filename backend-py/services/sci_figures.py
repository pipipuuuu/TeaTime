# ======================================================================
# 檔案：backend-py/services/sci_figures.py
# 這是什麼：自然科的「看圖題」裡，程式出資料、程式畫圖、程式算答案的兩種（和社會的氣候圖、等高線圖同一個做法，
#   每題的資料都是程式隨機出的，不叫 AI 畫圖、不花額度）：
#   顯微鏡視野（物像在視野哪裡，玻片要往哪移）、酵素活性曲線（甲乙丙丁哪一種最可能是人體的酵素、某溫度下誰最快）。
#   構造圖（顯微鏡、細胞、消化系統、心臟…）用課本原圖：智能出題選課本單元時讀課本 PDF 裡的圖（讀圖出題）。
#   出題時由 exam_service 接進自然科智能出題的選擇題（每 4 題約 1 題看圖題）。
# ======================================================================
import base64
import math
import random
import re
from typing import Dict, List, Optional, Tuple

LABELS = "甲乙丙丁戊己"
FONT = "Noto Sans TC, Microsoft JhengHei, PingFang TC, sans-serif"
INK = "#444"


def _e(t: str) -> str:
    return str(t).replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")


# 程式算答案的看圖題（不是標構造）
SPECIAL = {"micro_view": "顯微鏡視野圖", "enzyme": "酵素活性曲線圖"}

# 單元名稱裡的關鍵字 → 這個單元可以出的程式看圖題（康軒國一上）
TOPIC_FIGURES = [
    (r"生命的特性|顯微鏡|細胞", ["micro_view"]),
    (r"養分|消化|酵素", ["enzyme"]),
]


def for_topic(topic: str) -> List[str]:
    out: List[str] = []
    for pat, keys in TOPIC_FIGURES:
        if re.search(pat, topic or ""):
            out += [k for k in keys if k not in out]
    return out


def name_of(key: str) -> str:
    if key in SPECIAL:
        return SPECIAL[key]
    return "附圖"


# ── 出一張圖的資料（程式隨機，不叫 AI）──────────────────────────────────────
_DIRS = ["上方", "下方", "左方", "右方", "左上方", "右上方", "左下方", "右下方"]
_OPPOSITE = {"上方": "下方", "下方": "上方", "左方": "右方", "右方": "左方",
             "左上方": "右下方", "右下方": "左上方", "右上方": "左下方", "左下方": "右上方"}


def make(key: str, rng: Optional[random.Random] = None) -> Optional[dict]:
    rng = rng or random.Random()
    if key == "micro_view":
        return {"key": key, "dir": rng.choice(_DIRS), "shape": rng.choice(["e", "p", "b"])}
    if key == "enzyme":
        var = rng.choice(["temp", "temp", "ph"])
        if var == "temp":
            opts = rng.sample([20, 37, 55, 75], 4)
        else:
            opts = rng.sample([2, 5, 7, 10], 4)
        return {"key": key, "var": var, "optima": dict(zip("甲乙丙丁", opts))}
    return None


# ── 畫圖 ─────────────────────────────────────────────────────────────
def _view_svg(data: dict) -> Tuple[str, int, int]:
    W = H = 240
    c, r = 120, 104
    d = data["dir"]
    dx = (-1 if "左" in d else 1 if "右" in d else 0) * 58
    dy = (-1 if "上" in d else 1 if "下" in d else 0) * 58
    x, y = c + dx, c + dy
    shape = {"e": f"<ellipse cx='{x}' cy='{y}' rx='16' ry='10' fill='#a9cce3' stroke='#1f618d'/><circle cx='{x}' cy='{y}' r='4' fill='#1f618d'/>",
             "p": f"<rect x='{x - 13}' y='{y - 9}' width='26' height='18' rx='3' fill='#abebc6' stroke='#1e8449'/><circle cx='{x - 4}' cy='{y}' r='3.5' fill='#1e8449'/>",
             "b": f"<path d='M{x - 15} {y} q7 -12 15 0 q8 12 15 0' fill='none' stroke='#922b21' stroke-width='3'/>"}[data.get("shape", "e")]
    svg = (f"<svg xmlns='http://www.w3.org/2000/svg' width='{W}' height='{H}' viewBox='0 0 {W} {H}' font-family='{FONT}'>"
           f"<rect width='{W}' height='{H}' fill='white'/><circle cx='{c}' cy='{c}' r='{r + 6}' fill='#222'/>"
           f"<circle cx='{c}' cy='{c}' r='{r}' fill='#fdfefe'/>"
           f"<line x1='{c - 6}' y1='{c}' x2='{c + 6}' y2='{c}' stroke='#bbb'/><line x1='{c}' y1='{c - 6}' x2='{c}' y2='{c + 6}' stroke='#bbb'/>"
           f"{shape}</svg>")
    return svg, W, H


def _activity(var: str, opt: float, x: float) -> float:
    width = 14 if var == "temp" else 1.6
    return math.exp(-((x - opt) / width) ** 2)


def _enzyme_svg(data: dict) -> Tuple[str, int, int]:
    W, H = 380, 250
    L, R, T, B = 50, W - 20, 30, H - 44
    var = data["var"]
    lo, hi, step = (0, 100, 20) if var == "temp" else (0, 14, 2)
    px = lambda v: L + (v - lo) / (hi - lo) * (R - L)
    py = lambda a: B - a * (B - T) * 0.92
    p = [f"<svg xmlns='http://www.w3.org/2000/svg' width='{W}' height='{H}' viewBox='0 0 {W} {H}' font-family='{FONT}'>",
         f"<rect width='{W}' height='{H}' fill='white'/>",
         f"<line x1='{L}' y1='{B}' x2='{R}' y2='{B}' stroke='#555'/><line x1='{L}' y1='{B}' x2='{L}' y2='{T - 8}' stroke='#555'/>"]
    v = lo
    while v <= hi:
        p.append(f"<line x1='{px(v):.1f}' y1='{B}' x2='{px(v):.1f}' y2='{B + 4}' stroke='#555'/>"
                 f"<text x='{px(v):.1f}' y='{B + 16}' font-size='10' text-anchor='middle'>{v}</text>")
        v += step
    p.append(f"<text x='{(L + R) / 2:.0f}' y='{H - 8}' font-size='11' text-anchor='middle'>{'溫度（°C）' if var == 'temp' else '酸鹼值（pH）'}</text>")
    p.append(f"<text x='{L - 8}' y='{T - 14}' font-size='11'>酵素活性</text>")
    for lab, opt in data["optima"].items():
        pts = " ".join(f"{px(x):.1f},{py(_activity(var, opt, x)):.1f}" for x in [lo + (hi - lo) * i / 80 for i in range(81)])
        p.append(f"<polyline points='{pts}' fill='none' stroke='#333' stroke-width='1.6'/>")
        p.append(f"<text x='{px(opt):.1f}' y='{py(1) - 6:.1f}' font-size='13' text-anchor='middle' font-weight='bold'>{lab}</text>")
    p.append("</svg>")
    return "".join(p), W, H


def facts(data: dict) -> str:
    key = data["key"]
    if key == "micro_view":
        d = data["dir"]
        return (f"這是用複式顯微鏡觀察時看到的視野，物像位在視野的{d}（偏離中央）。"
                f"複式顯微鏡看到的像和實物上下左右都相反，所以玻片上的標本實際在{_OPPOSITE[d]}；"
                f"要把物像移到視野中央，玻片要往{d}移動（往物像所在的方向移）。")
    if key == "enzyme":
        var, opt = data["var"], data["optima"]
        unit = "°C" if var == "temp" else ""
        lines = "、".join(f"{k}的最適{'溫度' if var == 'temp' else 'pH'}約 {v}{unit}" for k, v in opt.items())
        hint = ("人體體溫約 37°C，人體內的酵素最適溫度約 37°C。" if var == "temp"
                else "胃液是酸性（pH 約 2），胃蛋白酶在 pH 約 2 時活性最高；小腸內是弱鹼性，唾液接近中性（pH 約 7）。")
        return f"圖上四條曲線是甲、乙、丙、丁四種酵素的活性和{'溫度' if var == 'temp' else 'pH'}的關係：{lines}。{hint}"
    return ""


def render(data) -> Optional[dict]:
    """照資料畫圖，回 content.figure 的格式（和 charts.render 一樣）；資料不對回 None"""
    try:
        if not isinstance(data, dict):
            return None
        key = data.get("key")
        if key == "micro_view":
            if data.get("dir") not in _DIRS:
                return None
            svg, w, h = _view_svg(data)
        elif key == "enzyme":
            if data.get("var") not in ("temp", "ph") or len(data.get("optima") or {}) != 4:
                return None
            svg, w, h = _enzyme_svg(data)
        else:
            return None
    except Exception:
        return None
    url = "data:image/svg+xml;base64," + base64.b64encode(svg.encode("utf-8")).decode("ascii")
    return {"image": url, "w": w, "h": h, "kind": "chart", "chart_kind": "sci", "chart": data, "facts": facts(data),
            "description": f"程式畫的{name_of(data['key'])}"}


# ── 出題規則（放進那一題的考點）──────────────────────────────────────────
def ask_rule(data: dict) -> str:
    key = data.get("key")
    if key == "micro_view":
        return ("問法：題幹寫「附圖是用複式顯微鏡觀察時看到的視野」，問要把物像移到視野中央，玻片應往哪個方向移動"
                "（或標本實際在玻片的哪個位置）；選項寫方向（上方、左下方…）。題幹不要寫出物像在哪個方向。ask_part 填正確的方向。")
    if key == "enzyme":
        return ("問法：題幹寫「附圖是甲、乙、丙、丁四種酵素的活性和溫度（或 pH）的關係」，問哪一種最可能是人體的酵素、"
                "或在某個溫度（pH）下哪一種活性最高；選項寫甲、乙、丙、丁。題幹不要寫出各酵素的最適溫度（pH）。ask_part 填正確的酵素（例如 乙）。")
    return ""


# ── 程式對答案 ──────────────────────────────────────────────────────────
def _opt(o) -> str:
    return re.sub(r"^\s*[(（]?[A-EＡ-Ｅ][)）.．、]\s*", "", str(o or "")).strip()


def _idx(answer, n: int) -> int:
    m = re.search(r"[A-E]", str(answer or "").upper())
    k = "ABCDE".index(m.group(0)) if m else -1
    return k if 0 <= k < n else -1


def _norm(t: str) -> str:
    return re.sub(r"[\s（）()，,。、]", "", t or "")


def check(data, stem: str, options, answer, ask_part: str = "") -> Optional[Tuple[str, str]]:
    """回 ("ok", 說明)、("wrong", 原因)、("unclear", 原因) 或 None（這題程式算不了，只靠 AI 驗算）"""
    if not isinstance(data, dict):
        return None
    opts = [_opt(o) for o in options or []]
    k = _idx(answer, len(opts))
    if k < 0:
        return None
    right = opts[k]
    key = data.get("key")
    if key == "micro_view":
        d = data.get("dir")
        want = _OPPOSITE[d] if re.search(r"實際|標本.{0,4}位於|玻片上", stem or "") and not re.search(r"移動|移至|移到", stem or "") else d
        if not all(any(x in o for x in _DIRS) for o in opts):
            return None
        exact = [i for i, o in enumerate(opts) if re.search(rf"(^|往|向|朝){want}", o) and not re.search(rf"[左右上下]{want}", o)]
        if k in exact:
            return ("ok", f"程式依視野圖算：答案是{want}")
        return ("wrong", f"依視野圖，答案應該是{want}，題目給的是「{right}」")
    if key == "enzyme":
        if not all(re.fullmatch(r"[甲乙丙丁]", o) for o in opts):
            return None
        var, optima = data["var"], data["optima"]
        m = re.search(r"(\d+(?:\.\d+)?)\s*(°C|℃|度)" if var == "temp" else r"pH\s*(?:值)?\s*(?:為|=|＝|約)?\s*(\d+(?:\.\d+)?)", stem or "")
        if m:
            x = float(m.group(1))
            want = max(optima, key=lambda l: _activity(var, optima[l], x))
            what = f"{x:g}{'°C' if var == 'temp' else ''}時活性最高的是{want}"
        elif var == "temp" and re.search(r"人體|人類|恆溫", stem or ""):
            want = min(optima, key=lambda l: abs(optima[l] - 37))
            what = f"最適溫度最接近 37°C 的是{want}"
        elif var == "ph" and re.search(r"胃", stem or ""):
            want = min(optima, key=lambda l: abs(optima[l] - 2))
            what = f"最適 pH 最接近 2（胃）的是{want}"
        else:
            return None
        return ("ok", f"程式依曲線算：{what}") if right == want else ("wrong", f"依曲線，{what}，題目給的是{right}")
    return None


def tells(data, stem: str, options) -> Optional[str]:
    """題目自己寫出圖上的答案（學生不用看圖）：回原因"""
    if not isinstance(data, dict):
        return None
    s = stem or ""
    if data.get("key") == "micro_view":
        if data["dir"] in s and re.search(r"物像.{0,6}" + data["dir"], s):
            return f"題幹寫出物像在視野的{data['dir']}，不用看圖就知道"
        return None
    if data.get("key") == "enzyme":
        if re.search(r"[甲乙丙丁].{0,6}最適", s):
            return "題幹寫出酵素的最適溫度（pH），不用看圖就知道"
        return None
    return None


def uses(data, stem: str, options, answer=None) -> Optional[str]:
    """看圖題一定要用到圖：題目或選項要提到圖上的標記（構造圖、酵素圖）或方向（視野圖）"""
    if not isinstance(data, dict):
        return None
    text = " ".join([stem or ""] + [str(o) for o in options or []])
    key = data.get("key")
    if key == "micro_view":
        return None if any(d in text for d in _DIRS) else "選項沒有寫方向，沒有用到視野圖"
    marks = set(re.findall(r"[甲乙丙丁戊己](?![地站])", text))
    if not marks:
        return "題目和選項都沒有用到圖上的甲、乙、丙、丁，不看圖也答得出來"
    have = set(data.get("optima") or {})
    if marks - have:
        return f"題目提到的標記（{'、'.join(sorted(marks - have, key=LABELS.index))}）圖上沒有"
    return None
