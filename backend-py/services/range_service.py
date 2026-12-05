# ======================================================================
# 檔案：backend-py/services/range_service.py
# 這是什麼：「出題範圍」：從整份教材只取出老師指定的課次、課名或觀念（純程式，不用 AI）。
#          library MCP server 的 list_lessons／get_material 也用這一份。
# 對應課程（PPT）：
#   【第 12 週 P3】RAG 的 Retrieval（檢索）：先找到相關段落，再交給 AI
#   【第 12 週 P24–P26】檢索步驟：斷詞 → 比對 → 排序（這裡用課次標題和關鍵字比對，不用 Jaccard）
#   【第 10 週 P12】上下文載入瓶頸：只給需要的部分，不浪費 token
# ======================================================================
"""出題範圍：老師輸入「第 3 課、第 5 課」「師說」或「一元一次方程式」，從整份教材裡只取出那部分。

三種寫法：
  課次     第 3 課、第五課、第 2～5 課、L3、第 2 章、第 1 單元
  課名     論語選、〈差不多先生傳〉（要真的是某一課的標題才算）
  觀念     一元一次方程式、光合作用（只取有提到它的段落，適合筆記、講義、沒有課次的教材）

不用 AI，完全用程式找，所以不花額度、結果每次都一樣。
注意：PDF 的粗體標題常被讀成「每個字重複兩次」（例如「第五五課課 論論語語選選」），
所以比對時允許每個字出現 1～2 次。
"""
import re
from dataclasses import dataclass, field
from typing import List, Optional, Tuple

CN_DIGITS = "零一二三四五六七八九"
NUM_CHARS = "0-9０-９一二三四五六七八九十"
# 課次標題：第 5 課、第五課、第五五課課（重複字）；也認「章、單元」
HEADING_RE = re.compile(rf"第{{1,2}}\s*([{NUM_CHARS}]{{1,8}})\s*(課|章|單元){{1,2}}")
# 其他段落分界（例如國文課本後面的「自學一」）：只用來切開段落，不能用課次查
# 前面不能是「-」、後面要接空白或換行，避免把頁尾檔名「L1-自學三_學習講義」當成標題
EXTRA_BOUNDARY_RE = re.compile(r"(?<![-_\w])(?:自{1,2}\s*學{1,2}\s*[一二三四五六七八九十]{1,2}|附{1,2}\s*錄{1,2})(?=\s)")
MIN_SECTION = 200          # 比這短的段落多半是目錄，不算一課的內容
TITLE_NEAR_HEADING = 80    # 課名離課次標題多近，才算「這一課的標題」
KEYWORD_LIMIT = 8000       # 觀念模式最多取多少字


@dataclass
class RangeResult:
    text: str = ""
    found: List[str] = field(default_factory=list)
    missing: List[str] = field(default_factory=list)


def _dedouble(s: str) -> str:
    """「論論語語選選」→「論語選」；不是成對重複的字串原樣回傳。"""
    if len(s) >= 2 and len(s) % 2 == 0 and all(s[i] == s[i + 1] for i in range(0, len(s), 2)):
        return s[::2]
    return s


def _cn_to_int(s: str) -> Optional[int]:
    s = _dedouble(s.strip()).translate(str.maketrans("０１２３４５６７８９", "0123456789"))
    if s.isdigit():
        return int(s)
    if not s or any(c not in CN_DIGITS + "十" for c in s):
        return None
    if "十" not in s:
        return CN_DIGITS.index(s) if len(s) == 1 else None
    tens, _, ones = s.partition("十")
    t = CN_DIGITS.index(tens) if tens else 1
    o = CN_DIGITS.index(ones) if ones else 0
    return t * 10 + o


def _headings(text: str):
    """所有分段標題：(開始位置, 結束位置, 課次key)。key 例如 ("課", 5)；「自學一」等分界的 key 是 ("其他", 位置)。"""
    out = []
    for m in HEADING_RE.finditer(text):
        n = _cn_to_int(m.group(1))
        if n is not None and 0 < n < 100:
            out.append((m.start(), m.end(), (m.group(2)[0] if m.group(2) != "單元" else "單元", n)))
    for m in EXTRA_BOUNDARY_RE.finditer(text):
        out.append((m.start(), m.end(), ("其他", _dedouble(re.sub(r"\s", "", m.group(0))))))
    return sorted(out)


def _lesson_spans(text: str, heads, n) -> List[Tuple[int, int]]:
    """某一課的所有段落：從它的標題開始，到下一個「別課」的標題為止。"""
    spans = []
    for i, (pos, _, num) in enumerate(heads):
        if num != n:
            continue
        end = next((p for p, _, k in heads[i + 1:] if k != n), len(text))
        spans.append((pos, end))
    long_spans = [s for s in spans if s[1] - s[0] >= MIN_SECTION]
    if not long_spans and spans:
        long_spans = [max(spans, key=lambda s: s[1] - s[0])]
    return long_spans


def _lesson_title(text: str, heads, n) -> str:
    for pos, end, num in heads:
        if num == n:
            line = re.sub(r"\s", "", text[end:end + 60].strip().split("\n")[0])
            line = re.split(r"[，。、：:（(]", line, maxsplit=1)[0]
            return _dedouble(line)[:12]
    return ""


def _title_pattern(title: str, loose: bool = False) -> re.Pattern:
    """每個字允許重複一次、字中間允許換行；loose 時字中間還可以夾 0～3 個字（一元方程式 ≈ 一元一次方程式）"""
    chars = [c for c in title if not c.isspace()]
    gap = r"[^\n。]{0,3}?" if loose else r"\s*"
    return re.compile(gap.join(re.escape(c) + "{1,2}" for c in chars), re.IGNORECASE)  # 英文不分大小寫


def _label(kind_n) -> str:
    kind, n = kind_n
    return f"第{n}{kind}" if kind != "其他" else str(n)


def _keyword_spans(text: str, tok: str) -> Tuple[List[Tuple[int, int]], int]:
    """觀念模式：取出有提到關鍵字的段落（加上後面一段，通常是說明或例題）"""
    pat = _title_pattern(tok)
    if not pat.search(text) and len(tok) >= 4:
        pat = _title_pattern(tok, loose=True)
    paras = [(m.start(), m.end()) for m in re.finditer(r"[^\n]+(?:\n(?!\s*\n)[^\n]+)*", text)]
    hits = [i for i, (a, b) in enumerate(paras) if pat.search(text, a, b)]
    spans, total = [], 0
    for i in hits:
        for j in (i, i + 1):
            if j < len(paras) and total < KEYWORD_LIMIT:
                spans.append(paras[j])
                total += paras[j][1] - paras[j][0]
    return spans, len(hits)


def _split_query(q: str) -> List[str]:
    q = re.sub(r"[〈〉《》「」『』\"'“”]", " ", q)
    q = re.sub(r"(我要|請出|出題|範圍|只要|只出|的部分)", " ", q)
    parts = re.split(r"[、,，;；/\s]+|和|及|與|跟|還有|以及", q)
    return [p.strip() for p in parts if p and p.strip()]


def _expand_number_token(tok: str) -> Optional[List[int]]:
    """「第3課」「第五課」「L5」「3」「第3～5課」→ 課次清單；不是課次就回傳 None。"""
    t = tok.replace(" ", "")
    kind = "章" if "章" in t else "單元" if "單元" in t else "課"
    t = t.replace("單元", "課").replace("章", "課")
    m = re.fullmatch(rf"第?([{NUM_CHARS}]+)(?:課)?(?:~|～|-|－|—|到|至)第?([{NUM_CHARS}]+)課?", t)
    if m:
        a, b = _cn_to_int(m.group(1)), _cn_to_int(m.group(2))
        if a and b and 0 < a <= b < 100:
            return [(kind, n) for n in range(a, b + 1)]
    m = re.fullmatch(rf"(?:第([{NUM_CHARS}]+)課?|([{NUM_CHARS}]+)課|[Ll]([0-9]+)|([0-9０-９]+))", t)
    if m:
        n = _cn_to_int(next(g for g in m.groups() if g))
        if n and 0 < n < 100:
            return [(kind, n)]
    return None


def select_range(text: str, query: str) -> RangeResult:
    res = RangeResult()
    if not text or not query or not query.strip():
        return res
    heads = _headings(text)
    spans: List[Tuple[int, int]] = []

    for tok in _split_query(query):
        nums = _expand_number_token(tok)
        extra = _dedouble(re.sub(r"\s", "", tok))
        if nums is None and re.fullmatch(r"(自學[一二三四五六七八九十]{1,2}|附錄)", extra):
            nums = [("其他", extra)]
        if nums is not None:
            for key in nums:
                sp = _lesson_spans(text, heads, key)
                if sp:
                    spans += sp
                    title = _lesson_title(text, heads, key)
                    res.found.append(_label(key) + (f"〈{title}〉" if title else ""))
                else:
                    res.missing.append(_label(key))
            continue

        # 課名：要緊接在某一課的課次標題後面，才算那一課
        pat = _title_pattern(tok)
        near = [k for m in pat.finditer(text) for (hp, he, k) in heads
                if k[0] != "其他" and 0 <= m.start() - he <= TITLE_NEAR_HEADING]
        if near:
            key = max(set(near), key=near.count)
            sp = _lesson_spans(text, heads, key)
            if sp:
                spans += sp
                res.found.append(f"{_label(key)}〈{tok}〉")
                continue

        # 觀念／關鍵字：只取有提到它的段落
        sp, hits = _keyword_spans(text, tok)
        if sp:
            spans += sp
            res.found.append(f"「{tok}」相關段落 {hits} 處")
        else:
            res.missing.append(tok)

    # 合併重疊的段落，依原文順序串起來
    merged: List[List[int]] = []
    for a, b in sorted(set(spans)):
        if merged and a <= merged[-1][1]:
            merged[-1][1] = max(merged[-1][1], b)
        else:
            merged.append([a, b])
    res.text = "\n\n".join(text[a:b].strip() for a, b in merged)
    # 去掉重複的「找到」項目（例如同時寫了第5課和論語選）
    seen = set()
    res.found = [f for f in res.found if not (f in seen or seen.add(f))]
    return res


def list_lessons(text: str) -> List[dict]:
    """教材裡的每一課：[{"lesson": "第3課", "title": "論語選", "chars": 4210}]，依原文順序。給 MCP 的 list_lessons 用。"""
    heads = _headings(text or "")
    out, seen = [], set()
    for _, _, key in heads:
        if key[0] == "其他" or key in seen:
            continue
        seen.add(key)
        # 頁首常重複印課次（每頁都有「第 1 章」），段落會重疊，先合併再算字數
        merged: List[List[int]] = []
        for a, b in sorted(_lesson_spans(text, heads, key)):
            if merged and a <= merged[-1][1]:
                merged[-1][1] = max(merged[-1][1], b)
            else:
                merged.append([a, b])
        chars = sum(b - a for a, b in merged)
        if chars >= MIN_SECTION:
            out.append({"lesson": _label(key), "title": _lesson_title(text, heads, key), "chars": chars})
    return out
