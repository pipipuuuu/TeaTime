# ======================================================================
# 檔案：backend-py/services/parts_service.py
# 這是什麼：英文課本「只用課文／單字／文法出題」：照課本的英文小標題把一課切成幾段，只留老師勾的（純程式，不用 AI）。
#   康軒英文一課約 6,000 字，課本習題（Say and Write、Listening、True or False…）就佔一半，
#   全部交給 AI 會超過上限被濃縮，AI 只看到一小部分；拿掉習題後課文＋單字＋文法約 2,800 字，整課都看得到。
# 對應課程（PPT）：【第 12 週 P3】RAG 的 Retrieval：只給需要的部分；【第 10 週 P12】上下文載入瓶頸
# ======================================================================
import re
from dataclasses import dataclass, field
from typing import Dict, List

PART_NAMES = ["課文", "單字", "文法", "習題"]
DEFAULT_PARTS = ["課文", "單字", "文法"]

# 每一段的開頭標題（要在一行的最前面）。順序有差：先比對習題，「Reading Comprehension」才不會被當成課文的「Reading」
_HEADS = [
    ("習題", r"(?:\d\.\s*)?(?:Read and Fill In|True or False|Say and Write|Reading Comprehension|Reading Skills|Discuss\b"
             r"|Listening|Listen and|Pronunciation|Using Context Clues|Scanning|Activity|Practice|Exercises?\b"
             r"|Let'?s Practice|Self[- ]Check|Check (?:It|Up)|Fill In|Writing|Speaking)"),
    ("單字", r"(?:Word Bank|Vocabulary|New Words|Words and Phrases|Word Power)"),
    ("文法", r"(?:Grammar|Sentence Patterns?|Tips\b|Language Focus|Let'?s Learn)"),
    ("課文", r"(?:Dialogue|Conversation|Reading|Read Up|Story|Comic)"),
]
_HEAD_RE = [(name, re.compile(rf"^{pat}", re.I)) for name, pat in _HEADS]

# 印刷雜訊：CD 音軌、動畫按鈕、頁尾的「Lesson 1」
_NOISE = re.compile(r"CD\d?\s*:\s*[\d~～\-]+|對話動畫|閱讀動畫|動畫")
_FOOTER = re.compile(r"^(?:LESSON|Lesson\s*\d{1,2}|Unit\s*\d{1,2}|Review\s*\d{1,2})(?:\s+\d{1,3})?$")   # 後面可能接頁碼
# 單字表後面又接著對話（第二段對話常排在第一段的單字表後面）：「Rita: …」「(In the classroom)」算回課文
# 文法頁的縮寫表常排在「Say and Write」旁邊（「you are not = you're not」「＊am not 不可縮寫」）：留在文法
_GRAMMAR_NOTE = re.compile(r"(?:^|\s)=\s|^＊")
_BACK_TO_TEXT = re.compile(r"^(?:\((?:At|In|On|After|Before)\b[^)]{1,40}\)|[A-Z][A-Za-z]{1,12}:\s+[A-Z])")


@dataclass
class PartsResult:
    text: str = ""
    ok: bool = False                                   # 有沒有分得出來（至少認出兩種段落）
    chars: Dict[str, int] = field(default_factory=dict)   # 每一種段落幾個字（沒勾的也算，畫面顯示用）


def dedouble_words(line: str) -> str:
    """PDF 的粗體字常被畫兩次，讀出來每個字重複（「amam areare isis」「YouYou」）。
    整行每個英文字都是重複兩次才還原，避免把真的單字（papa、bonbon）也改掉。"""
    words = re.findall(r"[A-Za-z’']+", line)
    if not words or not all(len(w) >= 2 and len(w) % 2 == 0 and w[:len(w) // 2] == w[len(w) // 2:] for w in words):
        return line
    return re.sub(r"[A-Za-z’']+", lambda m: m.group(0)[:len(m.group(0)) // 2], line)


_NOT_NAMES = {"Hi", "Hello", "Yes", "No", "This", "That", "She", "He", "Who", "What", "It", "They", "We", "You", "Example",
              "Good", "Nice", "Well", "Oh", "Hey", "Really", "Yeah", "Tips", "Reading", "Dialogue", "Grammar", "Vocabulary",
              "Lesson", "Unit", "Class", "English", "Mr", "Mrs", "Ms", "Miss", "Thanks", "Sorry", "Excuse", "Look", "My", "Our"}


def lesson_names(text: str) -> List[str]:
    """課文人物的名字（對話的說話者、「Bella is my sister」「I'm Gina」「his name is Scott」）。
    英文題目不能用這些人物出題：會變成考課文情節（12/17 實測：「Nick's sister, Bella, is a ___ teacher.」）。"""
    t = (text or "").replace("’", "'")
    found = re.findall(r"(?m)^\s*([A-Z][a-z]{2,12})\s*:", t)
    found += re.findall(r"\b([A-Z][a-z]{2,12}) is (?:my|his|her|our|their|[A-Z][a-z]+'s)\b", t)
    found += re.findall(r"\b(?:I'm|I am|name is|This is)\s+([A-Z][a-z]{2,12})\b", t)
    out = []
    for n in found:
        if n not in _NOT_NAMES and n not in out:
            out.append(n)
    return out[:20]


def clean_lines(text: str) -> List[str]:
    out = []
    for line in (text or "").split("\n"):
        t = _NOISE.sub("", line).strip()
        if not t or _FOOTER.match(t):
            continue
        t = dedouble_words(t)
        if out and t == out[-1]:
            continue
        out.append(t)
    return out


def _part_of(line: str):
    for name, pat in _HEAD_RE:
        if pat.match(line):
            return name
    return None


def split_parts(text: str) -> Dict[str, List[str]]:
    """整份文字依小標題分到四種段落。第一個標題前面的內容（課名、單字圖）算單字。"""
    parts: Dict[str, List[str]] = {n: [] for n in PART_NAMES}
    cur, last_head = "單字", ""
    for line in clean_lines(text):
        head = _part_of(line)
        if head:
            cur, last_head = head, (last_head if head == "習題" else head)
        elif cur == "單字" and _BACK_TO_TEXT.match(line):
            cur = "課文"
        elif cur == "習題" and last_head == "文法" and _GRAMMAR_NOTE.search(line):
            parts["文法"].append(line)
            continue
        parts[cur].append(line)
    return parts


def select_parts(text: str, wanted: List[str]) -> PartsResult:
    """只留下老師勾的段落。認不出兩種以上的段落（不是這種格式的課本）就 ok=False，呼叫的人照原本整份用。"""
    res = PartsResult()
    lines = clean_lines(text)
    found = {p for p in (_part_of(l) for l in lines) if p}
    parts = split_parts(text)
    res.chars = {n: sum(len(l) for l in parts[n]) for n in PART_NAMES}
    res.ok = len(found) >= 2
    if res.ok:
        keep = [n for n in PART_NAMES if n in (wanted or [])]
        res.text = "\n\n".join("\n".join(parts[n]) for n in keep if parts[n])
    return res
