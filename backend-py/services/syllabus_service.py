# ======================================================================
# 檔案：backend-py/services/syllabus_service.py
# 這是什麼：108 課綱的「學習內容」條目（curriculum/syllabus.json，從國家教育研究院課綱原文整理，國中五科）。
#   出題前先「對考點」：AI 讀教材，只能從這份清單挑出教材真的有教到的條目（不會自己編代碼），
#   每條寫出這份教材裡對應的具體重點；出題時把題目平均分到這些條目，同一條換不同問法，重複題就少很多。
#   每題存下條目代碼（例如 Db-Ⅳ-1），題庫和教師版看得到「這題考什麼」。
# ======================================================================
import json
import logging
import os
import re
from functools import lru_cache
from typing import Dict, List, Optional, Tuple

from services.ai_service import AIService

logger = logging.getLogger(__name__)

_PATH = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "curriculum", "syllabus.json")

# 出題頁的科目 → 課綱清單裡的科目（社會的歷史、地理、公民只取那一科的條目）
_SUBJECT = {"數學": ("數學", ""), "自然科學": ("自然科學", ""), "自然": ("自然科學", ""), "理化": ("自然科學", ""),
            "生物": ("自然科學", ""), "地球科學": ("自然科學", ""), "社會": ("社會", ""), "歷史": ("社會", "歷"),
            "地理": ("社會", "地"), "公民": ("社會", "公"), "國文": ("國文", ""), "英文": ("英文", "")}
_GRADE = {"國一": "7", "國二": "8", "國三": "9", "七年級": "7", "八年級": "8", "九年級": "9"}

# 同一個條目出好幾題時輪流換問法（數理社會用；國文英文的題型本來就有自己的出法，不加）
ANGLES = ["直接考核心概念或定義", "生活情境應用", "比較或分類", "判斷敘述是否正確", "因果推理、解釋現象", "讀數據、表格或實驗結果"]
LANGUAGE = ("國文", "英文")
MAX_POINTS = 12


@lru_cache(maxsize=1)
def _data() -> dict:
    try:
        with open(_PATH, encoding="utf-8") as f:
            return json.load(f)
    except Exception as e:
        logger.warning("讀不到課綱清單：%s", e)
        return {"subjects": {}}


def subject_key(subject: Optional[str]) -> Optional[str]:
    s = (subject or "").strip()
    return _SUBJECT[s][0] if s in _SUBJECT else None


def entries(subject: Optional[str], grade: Optional[str] = None) -> List[dict]:
    """這個科目、年級的課綱條目 [{code, text}]。數學照年級（7、8、9 年級）；其他科是整個國中階段。"""
    s = (subject or "").strip()
    if s not in _SUBJECT:
        return []
    key, prefix = _SUBJECT[s]
    items = _data().get("subjects", {}).get(key, [])
    if prefix:
        items = [e for e in items if e["code"].startswith(prefix)]
    g = _GRADE.get((grade or "").strip())
    if key == "數學" and g:
        items = [e for e in items if f"-{g}-" in e["code"]]
    return items


def lookup(code: str, subject: Optional[str] = None) -> Optional[dict]:
    """代碼 → 課綱條目。一定要給科目：不同科目有一樣的代碼（國文的 Ba-Ⅳ-2 是「各種描寫的作用」，
    自然的 Ba-Ⅳ-2 是「光合作用」；以前不分科目，國文題目被標成光合作用）"""
    code = (code or "").strip().replace("IV", "Ⅳ")
    if subject is not None:
        return next((e for e in entries(subject) if e["code"] == code), None)
    for items in _data().get("subjects", {}).values():
        for e in items:
            if e["code"] == code:
                return e
    return None


def _bigrams(t: str) -> set:
    t = re.sub(r"[^一-鿿A-Za-z0-9]", "", t or "")
    return {t[i:i + 2] for i in range(len(t) - 1)}


def _spread(text: str, limit: int) -> str:
    """教材太長時平均取樣整份，不是只取開頭。12/18 線上實測：選「歷史第4課＋公民第1課」，濃縮後 8000 字裡
    公民全部在 5000 字之後，對考點只看前 5000 字 → 考點全是歷史，7 題沒有一題公民（選幾課就應該每課都考到）"""
    t = (text or "").strip()
    if len(t) <= limit:
        return t
    k = max(2, min(8, len(t) // 1500))   # 分成 k 段，每段取開頭一樣多的字
    size, step = limit // k, len(t) / k
    return "\n…\n".join(t[int(i * step):int(i * step) + size] for i in range(k))


def prefilter(items: List[dict], text: str, k: int = 80) -> List[dict]:
    """條目太多（自然 206 條）：先用文字重疊挑出和教材最相關的 k 條給 AI 選，提示詞才不會太長"""
    if len(items) <= k or not text:
        return items[:max(k, 60)] if not text else items
    tb = _bigrams(_spread(text, 6000))
    scored = sorted(items, key=lambda e: -len(_bigrams(e["text"]) & tb))
    return scored[:k]


PLAN_SYSTEM = ("你是台灣國中{subject}的資深命題老師，熟悉 108 課綱。請先讀下面的教材，把教材拆成幾個「可以出題的具體重點」"
               "（教材每講到一個概念、一個器官、一個步驟、一個公式就是一個重點），最多 {max_points} 個，依教材出現的順序排列。\n"
               "‧ focus：這個重點的內容（25 字以內，要具體，例如「唾液中的澱粉酶把澱粉分解成麥芽糖」），只能寫教材裡有寫到的內容，"
               "不可以自己補教材沒寫的知識\n"
               "‧ code：這個重點屬於【課綱學習內容清單】的哪一條（只能用清單裡的代碼，一字不差，不可以自己編）。"
               "好幾個重點屬於同一條很正常，就重複填同一個代碼；只挑真的對得上的，對不上清單的重點就不要列\n"
               "max_questions 填：這份教材最多大概能出幾題考點、問法都不重複的題目（老實估計）。只輸出 JSON。")
PLAN_SCHEMA = {"type": "object", "required": ["points", "max_questions"], "properties": {
    "points": {"type": "array", "items": {"type": "object", "required": ["code", "focus"],
                                          "properties": {"code": {"type": "string"}, "focus": {"type": "string"}}}},
    "max_questions": {"type": "integer"}}}


def plan(subject: str, grade: str, topic: str, text: str, total: int) -> Tuple[List[dict], Optional[int], Optional[str]]:
    """對考點：回傳 (考點 [{code, text, focus}], 估計最多幾題不重複, 失敗原因)。這個科目沒有課綱清單就回傳空的。"""
    items = entries(subject, grade)
    if not items:
        return [], None, None
    cands = prefilter(items, f"{topic}\n{text}")
    listing = "\n".join(f"{e['code']}：{e['text']}" for e in cands)
    material = _spread(text, 5000) or f"（沒有提供教材，主題是「{topic}」）"
    user = (f"年級：{grade}　主題：{topic}　這次要出 {total} 題\n\n【教材】\n{material}\n\n"
            f"【課綱學習內容清單】\n{listing}")
    n_points = min(MAX_POINTS, max(1, total))
    system = PLAN_SYSTEM.format(subject=subject_key(subject), max_points=n_points)
    lessons = _lessons(topic)
    if len(lessons) > 1:   # 12/18 線上：選歷史第4課＋公民第1課，6 個重點全是歷史（教材前面、字比較多）
        system += (f"\n這次教材有 {len(lessons)} 課：{'、'.join(lessons)}。重點要平均分給每一課，"
                   f"每一課至少 {max(1, n_points // len(lessons))} 個，不可以全部挑同一課。")
    ai = AIService()
    raw = ai._complete(system, user, PLAN_SCHEMA, max_tokens=2048, temperature=0.2, timeout=90, prefer="gemini")
    try:
        data = json.loads(AIService._pick_json(raw or ""))
    except Exception:
        try:
            data = json.loads(raw or "")
        except Exception:
            return [], None, ai.last_error or "AI 沒有回覆"
    allowed = {e["code"]: e for e in cands}
    points, seen = [], set()
    for p in data.get("points") or []:   # 同一條課綱可以有好幾個重點；同一個重點不要重複
        code = str(p.get("code") or "").strip().replace("IV", "Ⅳ")
        focus = str(p.get("focus") or "").strip()[:40]
        if code in allowed and (code, focus) not in seen:
            seen.add((code, focus))
            points.append({"code": code, "text": allowed[code]["text"], "focus": focus})
    try:
        est = int(data.get("max_questions"))
    except (TypeError, ValueError):
        est = None
    if points:
        est = max(est or 0, len(points) * 2)   # 每個考點至少換兩種問法
    return _interleave(points)[:MAX_POINTS], est, None


_LESSON = re.compile(r"(?:(?:歷史|地理|公民)\s*)?第\s*[0-9０-９一二三四五六七八九十]+\s*[課章]")


def _lessons(topic: str) -> List[str]:
    """主題裡列了哪幾課（課本單元出題時主題是「歷史 第4課 清帝國時期的行政治理、公民 第1課 人性尊嚴與人權保障」）"""
    parts = [p.strip() for p in re.split(r"[、，,；;]", topic or "") if p.strip()]
    return [p for p in parts if _LESSON.search(p)]


def _interleave(points: List[dict]) -> List[dict]:
    """社會科的考點依科別（代碼開頭的歷／地／公）輪流排：題目照考點順序分配，題數比考點少時每一科才都考得到。
    別的科目的代碼沒有中文開頭（Ba-Ⅳ-2），照原本順序"""
    groups: dict = {}
    for p in points:
        c = p.get("code") or ""
        groups.setdefault(c[:1] if c[:1] and not c[:1].isascii() else "", []).append(p)
    if len(groups) < 2:
        return points
    out, lists = [], list(groups.values())
    for i in range(max(len(g) for g in lists)):
        out += [g[i] for g in lists if i < len(g)]
    return out


def slots(points: List[dict], total: int, subject: str) -> List[dict]:
    """把題目平均分到每個考點：第 1 題考第 1 條、第 2 題考第 2 條…繞一圈之後同一條換下一種問法"""
    if not points:
        return []
    lang = subject_key(subject) in LANGUAGE
    out = []
    for i in range(total):
        p = points[i % len(points)]
        angle = "" if lang else ANGLES[(i // len(points)) % len(ANGLES)]
        out.append({**p, "angle": angle})
    return out


def assign_block(assigned: List[dict]) -> str:
    """這一批題目各考哪一條課綱、用什麼問法（放進出題提示詞）。
    針對弱點出題時每題另外有判讀重點（focus）和給資料的方式（form）；沒有課綱清單的科目 code 是空的。"""
    if not assigned:
        return ""
    lines = []
    for i, a in enumerate(assigned, 1):
        s = f"‧ 第 {i} 題考【{a['code']}】{a['text']}" if a.get("code") else f"‧ 第 {i} 題"
        if a.get("focus"):
            s += f"——{'教材重點' if a.get('code') else '重點'}：{a['focus']}"
        if a.get("form"):
            s += f"；給資料的方式：{a['form']}"
        if a.get("angle"):
            s += f"；問法：{a['angle']}"
        if a.get("facts") and a.get("sci_rule"):   # 自然科看圖題：程式畫好的構造圖、視野圖、酵素曲線
            s += "\n  這題附一張程式已經畫好的圖（學生看得到圖，看不到下面的說明）：\n  " + a["facts"].replace("\n", "\n  ")
            s += "\n  " + a["sci_rule"]
        elif a.get("facts"):   # 針對弱點出題：這題的圖程式已經畫好，照圖上的事實出題
            s += "\n  這題的圖（程式已經畫好，學生看得到；以下是圖上的資料和程式算好的事實）：\n  " + a["facts"].replace("\n", "\n  ")
            s += ("\n  問法：直接問一件要讀圖才知道的事（例如：最暖月是幾月？哪一季雨最多？哪一地緯度較高？哪一地最陡？），"
                  "選項寫月份、季節、地名或數字；不要出「下列敘述何者正確」（程式沒辦法依圖驗答案，會被退回重出），"
                  "題目也不能寫出上面的數字")
        lines.append(s)
    coded = next((a["code"] for a in assigned if a.get("code")), "")
    if any(a.get("form") for a in assigned):   # 針對弱點出題：子題是程式指定的，不可以換
        lines.append("‧ 每一題一定要考指定給它的那個重點，不可以換成別的重點、也不可以調換題目順序"
                     "（例如指定「判斷河流流向」，就要問河水往哪個方向流，不能改問哪裡最平緩）")
    return ("\n【這一批題目的考點（依序）】\n" + "\n".join(lines) +
            "\n每一題照指定的考點出題" + (f"，syllabus 欄位填那一題考的代碼（例如 {coded}）" if coded else "") + "。\n")
