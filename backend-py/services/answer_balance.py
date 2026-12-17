# ======================================================================
# 檔案：backend-py/services/answer_balance.py
# 這是什麼：單選題的正確答案平均分到 A、B、C、D（純程式，不用 AI）。
#   AI 出單選題很愛把答案放在 A（12/17 實測：英文考卷第 1～5 題答案全是 A），學生用猜的就能拿分。
#   做法：出完題、驗算之前，把正確選項和「目前最少當答案的那個位置」的選項對調，解析裡提到的選項字母也跟著換。
#   只對調兩個選項，其他選項的順序不動；選項互相引用（「以上皆是」「(A)(B)皆對」）或是數字（依大小排）的題目不動。
# ======================================================================
import json
import random
import re
from collections import Counter
from typing import Optional

LETTERS = "ABCD"
_PREFIX = re.compile(r"^\s*[\(（]?([A-Da-d])\s*[\)）.、．:：]\s*")
# 選項之間互相引用：對調會讓意思跑掉
# 「以上」「皆是」只在真的指別的選項時才算（社會常有「海拔 1000 公尺以上」「單位相同皆是使用…」，以前這種題目答案都不換位置）
_REFERS = re.compile(r"(?:以上|上述)(?:皆|都|均|各|敘述|選項|所述|三者|兩者)|(?:皆是|皆非|都對|都不對|都正確|都錯|均是|均非)\s*$"
                     r"|[\(（][A-Da-d][\)）]|(?<![A-Za-z])[A-D]\s*[和與及、,，&]\s*[A-D](?![A-Za-z])"
                     r"|all of the above|none of the above|both\b.*\band\b", re.I)
# 數字選項（3、5、7、9；-2；1/2；30°）照大小排是慣例，不打亂
_NUMERIC = re.compile(r"^[\s\d\.\-−+/×÷=√π^()（）%°′″:：,，、~～xyab]*\d[\s\d\.\-−+/×÷=√π^()（）%°′″:：,，、~～xyab單位公分公尺克元度個人年月日時秒]*$")
# 數字加上單位（社會常見：12浬、200浬、1,968毫米、西元1624年、約150公尺、北緯23.5度）也是照大小排，不打亂
_NUM_UNIT = re.compile(r"^[約近逾超過西元民國公東南北經緯]{0,3}\s*[-−+]?\d[\d,，.]*\s*(?:%|℃|°[CF]?|[^\W\d_]{1,4})?\s*$")
# 解析裡指到某個選項的寫法：選項 B、故選A、答案為(C)、(D)、B 選項、Option B
_REF_PATTERNS = [
    re.compile(r"([\(（])([A-D])([\)）])"),
    re.compile(r"((?:選項|選|答案[為是：:]?|答|Option|option|Choice|choice|answer is|Answer is)\s*)([A-D])((?![A-Za-z]))"),
    re.compile(r"((?<![A-Za-z]))([A-D])(\s*(?:選項|項))"),
]


def _strip(opt: str) -> str:
    return _PREFIX.sub("", str(opt)).strip()


def can_shuffle(options) -> bool:
    if not isinstance(options, list) or len(options) != 4:
        return False
    texts = [_strip(o) for o in options]
    if any(not t for t in texts):
        return False
    if any(_REFERS.search(t) for t in texts):
        return False
    if all(_NUMERIC.match(t) or _NUM_UNIT.match(t) for t in texts):
        return False
    return True


# 中文解析裡單獨出現的選項字母（「B、C、D 都不是」「B 的魚類」「A搭配後」）：前後不是英文字母、數字，
# 也不是 °C、維生素A、A型 這類。只給自然、社會、國文用（英文科的解析裡「A」可能是英文單字）
# 後面接「國、地、點…」的是題目裡的代號（A國、B地、C點），不是選項，不換（社會、國文也開了以後加的）
_LOOSE_REF = re.compile(r"((?<![A-Za-z0-9°℃素]))([A-D])((?![A-Za-z0-9型國地市區點廠島港城君氏村鎮州]))")


def _swap_letters(text: str, a: str, b: str, loose: bool = False) -> str:
    """文字裡指到選項 a 的改成 b、指到 b 的改成 a（一次換，不會換兩次）"""
    if not text or a == b:
        return text
    swap = {a: b, b: a}
    for pat in ([_LOOSE_REF] if loose else _REF_PATTERNS):
        text = pat.sub(lambda m: m.group(1) + swap.get(m.group(2), m.group(2)) + m.group(3), text)
    return text


class AnswerBalancer:
    """一次出題用一個：記得每個位置當過幾次答案，下一題的答案放到最少的位置（一樣少就隨機挑）。"""

    def __init__(self):
        self.counts = Counter({c: 0 for c in LETTERS})
        self.loose_refs = False   # True：解析裡單獨出現的字母也換（自然科，見 _LOOSE_REF）

    def balance_node(self, node: dict) -> dict:
        """單選題（dict）：正確選項換到最少用的位置。回傳同一個 dict（已經換好）。"""
        if not isinstance(node, dict) or node.get("_balanced"):
            return node
        opts, ans = node.get("options"), str(node.get("answer") or "").strip().upper()
        m = re.search(r"[A-D]", ans)
        if not m or not can_shuffle(opts) or len(ans.strip("()（）. ")) != 1:
            return node
        cur = m.group(0)
        low = min(self.counts.values())
        target = random.choice([c for c in LETTERS if self.counts[c] == low])
        node["_balanced"] = True
        self.counts[target] += 1
        if target == cur:
            return node
        i, j = LETTERS.index(cur), LETTERS.index(target)
        texts = [_strip(o) for o in opts]
        texts[i], texts[j] = texts[j], texts[i]
        node["options"] = [f"{LETTERS[k]}. {t}" for k, t in enumerate(texts)]
        node["answer"] = target
        if node.get("explanation"):
            node["explanation"] = _swap_letters(str(node["explanation"]), cur, target, self.loose_refs)
        return node

    def balance_raw(self, raw: Optional[str], extract_json=None) -> Optional[str]:
        """AI 回傳的一題（JSON 字串）：換好再轉回字串。解析不了就原樣回傳。"""
        if not raw:
            return raw
        try:
            node = json.loads(extract_json(raw) if extract_json else raw)
        except Exception:
            return raw
        if not isinstance(node, dict) or node.get("_balanced"):
            return raw
        before = json.dumps(node, ensure_ascii=False)
        self.balance_node(node)
        after = json.dumps(node, ensure_ascii=False)
        return after if after != before else raw
