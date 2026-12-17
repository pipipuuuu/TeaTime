# ======================================================================
# 檔案：backend-py/services/zh_words.py
# 這是什麼：國文「國字注音」「注釋」兩種填充題，照出版社課次卷的寫法出、用程式檢查（不花 AI 額度）。
#   課次卷的寫法（康軒〈夏夜〉）：
#     國字注音：才華洋「ㄧˋ」：溢　「椰」子：ㄧㄝˊ　「闔」上眼睛：ㄏㄜˊ
#     注釋　　：樹「梢」：樹枝的末端。　朦朧：模糊不清的樣子。　「溜」過彎彎的小橋：流動。
#   題目只有課文的詞語，不會在前面加「在〈夏夜〉中，作者描繪了…請回答下列字音字形題」這種說明（線上出過這種題目）。
#   parse_bank()：從出版社試卷抓出這一課的國字注音、注釋（題目＋標準答案），出題時列給 AI 挑，存題前對答案
#   bad_item()  ：格式不對、答案和試卷不一樣 → 回傳原因（存題前重出）
#   key()       ：這題考哪個字／哪個詞（同一大題不要考兩次）
# ======================================================================
import re
from difflib import SequenceMatcher
from typing import List, Optional

PHONETIC, ANNOTATION = "zh_phonetic", "zh_annotation"
WORD_TYPES = (PHONETIC, ANNOTATION)
# 這兩種題目考的課綱固定（國文學習內容）：字音字形 → 字形、字音和字義；注釋 → 語詞的認念
SYLLABUS = {PHONETIC: "Ab-Ⅳ-1", ANNOTATION: "Ab-Ⅳ-4"}

_CJK = r"[㐀-鿿豈-﫿]"
_SYLLABLE = re.compile(r"^˙?[ㄅ-ㄩ]{1,3}[ˊˇˋ]?$")   # 一個字的注音（一聲不標）
_BLANK = re.compile(r"_{2,}|＿{2,}")
# 題目前面加了說明（「在〈夏夜〉中」「請根據課文回答下列字音字形題」「句中的「闔」字，意思是」）
_PREAMBLE = re.compile(r"請|根據|回答|下列|課文|作者|〈|《|意思|注音|國字|讀音|寫出|填入|句中|這句|詩中|文中|本詩|本文|題")
_MAX_CHARS = 8   # 題目的詞語最多幾個字（課次卷最長的像「「溜」過彎彎的小橋」7 個字）


def norm_zhuyin(t: str) -> str:
    return re.sub(r"[\sˉ　]", "", t or "")


def is_syllable(t: str) -> bool:
    return bool(_SYLLABLE.match(norm_zhuyin(t)))


def _flat(t: str) -> str:
    return re.sub(r"[\s　]", "", t or "")


def _parts(q: str):
    """「才華洋「ㄧˋ」」→ (「」裡的字, 把「」拿掉的詞語)"""
    marks = re.findall(r"「([^」]*)」", q)
    return marks, re.sub(r"[「」]", "", q)


def make_item(kind: str, q: str, a: str) -> Optional[dict]:
    """課次卷的一題 → {type, q, a, char, word}；格式不像國字注音／注釋的回傳 None。
    char：考的那個國字（注音題）或要解釋的字詞（注釋題）；word：課文的詞語（「」換回國字）"""
    q, a = _flat(q), _flat(a).rstrip("。．.")
    marks, plain = _parts(q)
    if not q or not a:
        return None
    if kind == PHONETIC:
        if len(marks) != 1:
            return None
        x = marks[0]
        if is_syllable(x) and re.fullmatch(_CJK, a):        # 才華洋「ㄧˋ」：溢
            return {"type": kind, "q": q, "a": a, "char": a, "word": plain.replace(x, a), "zhuyin": norm_zhuyin(x)}
        if re.fullmatch(_CJK, x) and is_syllable(a):        # 「椰」子：ㄧㄝˊ
            return {"type": kind, "q": q, "a": norm_zhuyin(a), "char": x, "word": plain, "zhuyin": norm_zhuyin(a)}
        return None
    if len(marks) > 1 or not re.search(_CJK, a) or is_syllable(a) or len(a) > 40:
        return None
    head = marks[0] if marks else plain
    if not re.fullmatch(f"{_CJK}{{1,8}}", head):
        return None
    return {"type": kind, "q": q, "a": a, "char": head, "word": plain}


# 試卷的大題標題：「一、國字注音：10 分」「二、注釋：10 分」
_HEAD = re.compile(r"(?m)^[ \t　]*[一二三四五六七八九十]{1,2}[ \t　]*[、.．][ \t　]*(國字注音|字音字形|注音|注釋|解釋)")
_NEXT = re.compile(r"(?m)^[ \t　]*(?:[一二三四五六七八九十]{1,2}|[壹貳參肆伍陸])[ \t　]*[、.．]")
# 一題：「1. 才華洋「ㄧˋ」：溢」。兩欄排版時同一行有兩題（「1. …：溢 2. …：蜜」）
_ITEM = re.compile(r"(?:^|(?<=\s))\d{1,2}[ \t　]*[.．、][ \t　]*([^：:\n]{1,20}?)[ \t　]*[：:][ \t　]*(\S[^\n]*?)"
                   r"[ \t　]*(?=$|\n|[ \t　]+\d{1,2}[ \t　]*[.．、])", re.M)


def parse_bank(text: str, source: str = "") -> List[dict]:
    """出版社試卷的文字 → 這一課的國字注音、注釋 [{type, q, a, char, word, source}]（切不出來回空陣列）"""
    out, seen = [], set()
    for h in _HEAD.finditer(text or ""):
        kind = ANNOTATION if h.group(1) in ("注釋", "解釋") else PHONETIC
        rest = text[h.end():]
        nxt = _NEXT.search(rest)
        body = rest[:nxt.start() if nxt else 1500]
        for m in _ITEM.finditer(body):
            item = make_item(kind, m.group(1), m.group(2))
            if item and (kind, item["q"]) not in seen:
                seen.add((kind, item["q"]))
                out.append({**item, "source": source})
    return out


def split_stem(stem: str) -> Optional[tuple]:
    """題幹 → (詞語, 空格後面的字)：「樹「梢」：___。」→ (「樹「梢」」, 「。」)。不是一個空格的回傳 None"""
    blanks = list(_BLANK.finditer(stem or ""))
    if len(blanks) != 1:
        return None
    b = blanks[0]
    head = re.sub(r"[ \t　]*[：:][ \t　]*$", "", stem[:b.start()].strip()).strip()
    return head, stem[b.end():].strip()


def key(stem: str, answers, kind: str) -> Optional[str]:
    """這題考哪個字（注音題）／哪個詞（注釋題），同一大題不要重複考"""
    sp = split_stem(stem)
    if not sp or kind not in WORD_TYPES:
        return None
    ans = str((answers or [""])[0]) if isinstance(answers, list) else str(answers or "")
    item = make_item(kind, sp[0], ans)
    return item["char"] if item else None


def bank_match(item: dict, bank: List[dict]) -> Optional[dict]:
    """這題的字詞在試卷清單裡有沒有：同一個字（詞），而且課文的詞語一樣或互相包含（破音字要看詞語）"""
    for b in bank or []:
        if b["type"] != item["type"] or b["char"] != item["char"]:
            continue
        if item["word"] in b["word"] or b["word"] in item["word"]:
            return b
    return None


def bad_item(stem: str, answers, kind: str, bank: Optional[List[dict]] = None) -> Optional[str]:
    """國字注音／注釋的格式和答案檢查，不合格回傳原因（給 AI 看的，說清楚要怎麼改）"""
    if kind not in WORD_TYPES:
        return None
    name = "國字注音" if kind == PHONETIC else "注釋"
    sp = split_stem(stem)
    if not sp:
        return f"{name}一題只能有一個填空（寫成「詞語：___」）"
    head, tail = sp
    if tail.strip("。．. ") or not head:
        return f"{name}的填空要放在最後（寫成「詞語：___」）"
    if _PREAMBLE.search(re.sub(r"「[^」]*」", "", head)):
        return f"{name}的題目前面加了說明；照課次卷只寫課文的詞語，例如「樹「梢」：___」「朦朧：___」"
    marks, plain = _parts(head)
    if len(re.findall(_CJK, plain)) > _MAX_CHARS:
        return f"{name}的題目太長；只寫課文裡的一個詞語（{_MAX_CHARS} 個字以內）"
    ans = [str(a).strip() for a in answers] if isinstance(answers, list) else [str(answers or "").strip()]
    if len(ans) != 1 or not ans[0]:
        return f"{name}一題只有一個答案"
    if kind == PHONETIC and len(marks) != 1:
        return "國字注音一題只能用一組「」標出要考的那一個字"
    if kind == ANNOTATION and len(marks) > 1:
        return "注釋一題最多一組「」（只標出要解釋的字）"
    item = make_item(kind, head, ans[0])
    if not item:
        if kind == PHONETIC:
            return ("國字注音的「」裡只能是一個國字（答案寫注音，含聲調）或一個字的注音（答案寫一個國字），"
                    "例如「「椰」子：___」答 ㄧㄝˊ、「才華洋「ㄧˋ」：___」答 溢")
        return "注釋的答案要是簡短的白話解釋（不是注音），「」裡只標要解釋的字詞"
    b = bank_match(item, bank)
    if not b:
        return None
    if kind == PHONETIC:   # 兩邊可能一個問注音、一個問國字：比那個字的注音
        if item["zhuyin"] != b["zhuyin"]:
            return f"注音和出版社試卷不一樣（試卷：{b['q']}：{b['a']}，「{b['char']}」讀 {b['zhuyin']}）"
        return None
    got, want = re.sub(r"[\W_]", "", item["a"]), re.sub(r"[\W_]", "", b["a"])
    if got in want or want in got or SequenceMatcher(None, got, want).ratio() >= 0.6:
        return None
    return f"解釋和課本注釋不一樣（課本：{b['q']}：{b['a']}），answers 要照課本注釋寫"
