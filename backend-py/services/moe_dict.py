# ======================================================================
# 檔案：backend-py/services/moe_dict.py
# 這是什麼：國文字音字形、改錯字的「查辭典」驗算（程式判斷，不花 AI 額度）。
# 資料來源（國中教的標準優先）：
#   1. 教育部《國語辭典簡編本》：依《國語一字多音審訂表》，國中課本、會考的標準讀音（例：「蛻變」讀 ㄊㄨㄟˋ ㄅㄧㄢˋ）。
#      查專案裡的 data/dict_concised.json.gz（官方資料轉的，見 data/README.md），不用連網；資料檔不在才查網站。
#   2. 簡編本沒收的詞才查《重編國語辭典修訂本》（萌典 API https://www.moedict.tw，要連網）
# 查不到網路時不擋題目，但一定回傳原因（題目的 content.dict_check 標 unchecked），不可以悄悄跳過。
# ======================================================================
"""國文辭典檢查：注音和國字對不對得上、改錯字的錯字是不是真的形近／音近、訂正後是不是真的詞。"""
import gzip
import html
import json
import logging
import re
from functools import lru_cache
from pathlib import Path
from typing import Dict, List, Optional, Tuple

import requests

logger = logging.getLogger(__name__)

API = "https://www.moedict.tw/uni/"
CONCISED = "https://dict.concised.moe.edu.tw/search.jsp"
TIMEOUT = 4
BOPO = re.compile(r"˙?[ㄅ-ㄩ]+[ˊˇˋ]?")   # 輕聲 ˙ 在前面
HAN = re.compile(r"[一-鿿]")
_ROW = re.compile(r"<tr data-link=.*?</tr>", re.S)


class DictDown(Exception):
    """辭典網站連不上（不是查無此詞）"""


@lru_cache(maxsize=2048)
def _moe(word: str) -> Optional[Dict]:
    """查《重編本》（萌典）：查到回傳 JSON，查無此詞回傳 None，連不上丟 DictDown。"""
    try:
        r = requests.get(API + word, timeout=TIMEOUT)
    except requests.RequestException as e:
        raise DictDown(str(e)) from e
    if r.status_code == 404:
        return None
    if not r.ok:
        raise DictDown(f"HTTP {r.status_code}")
    data = r.json()
    data["src"] = "重編本"
    return data


DATA = Path(__file__).resolve().parent.parent / "data" / "dict_concised.json.gz"


@lru_cache(maxsize=1)
def _local() -> Optional[Dict[str, list]]:
    """專案裡的簡編本資料（scripts/build_concised.py 從教育部官方資料轉的）；沒有這個檔回傳 None，改查網站"""
    try:
        with gzip.open(DATA, "rt", encoding="utf-8") as f:
            return json.load(f)["words"]
    except FileNotFoundError:
        logger.error("找不到 %s：簡編本改查網站（比較慢）。請照 data/README.md 重建資料檔", DATA)
    except Exception as e:
        logger.error("簡編本資料檔讀不了（%s）：改查網站。請照 data/README.md 重建資料檔", e)
    return None


def _concised(word: str) -> Optional[Dict]:
    """查《簡編本》：先查專案裡的資料檔（不用連網），資料檔不在才查網站。
    回傳 {"heteronyms": [{"bopomofo", "def"}...], "radical", "src"}；沒收這個詞回傳 None。
    又音、語音、讀音（變體注音）也算這個詞的讀音。"""
    local = _local()
    if local is None:
        return _concised_web(word)
    rows = local.get(word)
    if not rows:
        return None
    hets = []
    for e in rows:
        hets.append({"bopomofo": e.get("b", ""), "def": e.get("d", "")})
        if e.get("vb"):
            hets.append({"bopomofo": e["vb"], "def": "", "variant": e.get("vt", "")})
    return {"heteronyms": hets, "radical": rows[0].get("r", ""), "src": "簡編本"}


def definition(word: str) -> str:
    """簡編本的釋義（注釋題給驗算的 AI 當標準）；沒收回傳空字串"""
    hit = _concised(word) if HAN.search(word or "") else None
    return "\n".join(h["def"] for h in (hit or {}).get("heteronyms", []) if h.get("def"))


@lru_cache(maxsize=2048)
def _concised_web(word: str) -> Optional[Dict]:
    """資料檔不在時才用：查簡編本網站，結果列表裡「字詞」和 word 完全一樣的每一列是一個讀音。"""
    try:
        r = requests.get(CONCISED, params={"md": "1", "word": word, "qMd": "0", "qCol": "1"}, timeout=TIMEOUT)
    except requests.RequestException as e:
        raise DictDown(str(e)) from e
    if not r.ok:
        raise DictDown(f"HTTP {r.status_code}")
    hets = []
    for row in _ROW.findall(r.text):
        cells = re.findall(r"<td[^>]*>(.*?)</td>", row, re.S)
        if len(cells) < 3:
            continue
        text = lambda s: html.unescape(re.sub(r"<[^>]+>", "", s)).strip()
        if text(cells[1]) == word:
            hets.append({"bopomofo": re.sub(r"\s+([ˊˇˋ])", r"\1", text(cells[2]))})
    return {"heteronyms": hets, "src": "簡編本"} if hets else None


def _lookup(word: str) -> Optional[Dict]:
    """先查簡編本（國中標準），沒收再查重編本。簡編本連不上就只用重編本（記 log；來源寫在 src，題目看得到）。"""
    try:
        hit = _concised(word)
        if hit:
            return hit
    except DictDown as e:
        logger.warning("簡編本連不上，改查重編本：%s", e)
    return _moe(word)


def _readings(data: Optional[Dict]) -> List[List[str]]:
    """每個讀音拆成一個字一個音節，例如 [["ㄇㄧㄥˊ","ㄐㄧㄥˋ"]]；（讀音）（語音）等註記拿掉"""
    out = []
    for h in (data or {}).get("heteronyms", []):
        syl = BOPO.findall(h.get("bopomofo") or "")
        if syl:
            out.append(syl)
    return out


def _norm(syl: str) -> str:
    """一聲不標、輕聲 ˙ 放前面或後面都當一樣"""
    s = syl.strip().replace(" ", "")
    if s.endswith("˙"):
        s = "˙" + s[:-1]
    return s


# 台灣學生常混的音（ㄓㄗ、ㄔㄘ、ㄕㄙ、ㄣㄥ）算音近
_NEAR = str.maketrans({"ㄓ": "ㄗ", "ㄔ": "ㄘ", "ㄕ": "ㄙ", "ㄥ": "ㄣ"})


def _toneless(syl: str) -> str:
    return re.sub(r"[ˊˇˋ˙]", "", syl).translate(_NEAR)


def is_word(word: str) -> bool:
    return _lookup(word) is not None


def reading_of(text: str, pos: int) -> List[str]:
    """text 裡第 pos 個國字（只數國字）在這個詞裡怎麼念，照教育部辭典（一字多音依詞決定，例如「參差」的「差」讀 ㄘ）。
    先找包含這個字、本機簡編本有收的最長的詞（不用連網）；都沒有才查單字的所有讀音。回傳排序過的讀音清單。"""
    word = "".join(HAN.findall(text or ""))
    if not (0 <= pos < len(word)):
        return []
    for n in sorted({len(word), 4, 3, 2}, reverse=True):
        for s in range(max(0, pos - n + 1), pos + 1):
            cand = word[s:s + n]
            if len(cand) == n > 1:
                hit = _concised(cand) if _local() is not None else None
                rs = {_norm(r[pos - s]) for r in _readings(hit) if len(r) == len(cand)}
                if rs:
                    return sorted(rs)
    return sorted({_norm(r[0]) for r in _readings(_lookup(word[pos]))})


def marked_readings(phrase: str) -> List[List[str]]:
    """「蛻」變、「說」服 這種寫法：每個用「」標出的字在它那個詞裡的讀音（一個「」一組）"""
    out = []
    for m in re.finditer(r"「([一-鿿])」", phrase or ""):
        before = phrase[:m.start()]
        # 只看這個標記所在的那個詞（遇到標點、空白、斜線就斷開）
        head = re.split(r"[，。、；：！？／/\s|（）()]", before)[-1]
        tail = re.split(r"[，。、；：！？／/\s|（）()]", phrase[m.end():])[0]
        word = head.replace("「", "").replace("」", "") + m.group(1) + tail.replace("「", "").replace("」", "")
        out.append(reading_of(word, len(HAN.findall(head))))
    return out


# ── 國字注音（zh_phonetic）────────────────────────────────────────────
def word_part(stem: str) -> str:
    """題幹裡真正要考的詞語：拿掉「：___」、AI 自己加的作答說明（「請寫出下列詞語「」中的國字：」）和題號（2.）"""
    head = re.split(r"[：:]\s*(?:_{2,}|＿{2,})", stem)[0]
    head = re.split(r"[\n：:]", head)[-1]
    return re.sub(r"^\s*[（(]?\d+[)）.、．]?\s*", "", head).strip()


def check_phonetic(stem: str, answer: str) -> Tuple[Optional[str], str]:
    """回傳 (不合格原因或 None, 備註)。
    題幹兩種：「明鏡高「ㄒㄩㄢˊ」：___」（答案國字）、「「蛻」變：___」（答案注音）。"""
    head = word_part(stem)
    m = re.search(r"「([^「」]+)」", head)
    if not m:
        return "字音字形題沒有用「」標出要考的字", ""
    inner, ans = m.group(1).strip(), (answer or "").strip()
    asked_bopo = bool(BOPO.fullmatch(inner))
    if asked_bopo:   # 注音寫國字
        if len(HAN.findall(ans)) != 1:
            return f"注音寫國字的答案要是一個國字（現在是「{ans}」）", ""
        char, bopo = ans, inner
    else:            # 國字寫注音
        if len(inner) != 1 or not HAN.fullmatch(inner):
            return "「」裡要放一個國字或一個注音", ""
        if not BOPO.fullmatch(ans.replace(" ", "")):
            return f"國字寫注音的答案要是注音（現在是「{ans}」）", ""
        char, bopo = inner, ans
    word = (head[:m.start()] + char + head[m.end():])
    word = "".join(HAN.findall(word))   # 只留國字（拿掉「」、標點）
    pos = len(HAN.findall(head[:m.start()]))
    bopo = _norm(bopo)
    try:
        cdata = _lookup(char)
        char_readings = [_norm(s[0]) for s in _readings(cdata)]
        csrc = (cdata or {}).get("src", "辭典")
        # 找辭典裡有收、包含這個字的最長的詞（整句、四字、三字、二字）
        hit, w, p = None, "", 0
        for n in sorted({len(word), 4, 3, 2}, reverse=True):
            for s in range(max(0, pos - n + 1), pos + 1):
                cand = word[s:s + n]
                if len(cand) == n > 1 and (hit := _lookup(cand)):
                    w, p = cand, pos - s
                    break
            if hit:
                break
        if hit:
            rights = [_norm(s[p]) for s in _readings(hit) if len(s) == len(w)]
            if bopo in rights:
                return None, f"教育部{hit['src']}「{w}」"
            if len(set(rights)) == 1:   # 辭典只有一個讀音：照辭典改正（不是擋題目）
                fixed = rights[0]
                return None, f"fix:{fixed}:原本寫「{bopo}」，已依教育部{hit['src']}「{w}」改為「{fixed}」"
            return f"「{w}」的「{char}」教育部{hit['src']}有「{'、'.join(rights)}」幾種讀法，題目寫「{bopo}」，無法判斷用哪個", ""
        if bopo not in char_readings:
            if len(set(char_readings)) == 1:
                return None, f"fix:{char_readings[0]}:原本寫「{bopo}」，已依教育部{csrc}「{char}」改為「{char_readings[0]}」"
            return f"「{char}」教育部{csrc}讀「{'、'.join(char_readings) or '查不到'}」，沒有「{bopo}」這個音", ""
        # 辭典裡找不到任何包含這個字的詞：多半是 AI 編的詞（實測：「針鋒相對」寫成「針芒相對」，AI 驗算還說對）
        return f"「{word}」不是教育部辭典收的詞語，「{char}」可能用錯字；請用課文或辭典裡有的詞語、成語", ""
    except DictDown as e:
        logger.warning("萌典連不上，字音題沒有查辭典：%s", e)
        return None, f"unchecked：萌典連不上（{e}），注音沒有查辭典"


# ── 改錯字（zh_correction）────────────────────────────────────────────
def _similar(wrong: str, right: str) -> bool:
    """形近（同部首）或音近（同音、只差聲調、ㄓㄗ／ㄣㄥ 這類常混的音）。任一讀音符合就算。"""
    from services.zh_bank import SHAPE_PAIRS   # 經典形近字（粟／栗、祟／崇…）部首不同、讀音也不近，另外列
    if (wrong, right) in SHAPE_PAIRS:
        return True
    a, b = _lookup(wrong), _lookup(right)   # 簡編本優先（本機資料有部首），沒收的字查重編本
    if a is None or b is None:
        return False
    ra, rb = (a.get("radical") or "").strip(), (b.get("radical") or "").strip()
    if not (ra and rb):   # 網站查到的簡編本沒有部首：部首從重編本拿（兩本一樣）
        ra, rb = ra or ((_moe(wrong) or {}).get("radical") or ""), rb or ((_moe(right) or {}).get("radical") or "")
    if ra and ra == rb:
        return True
    sa = {_toneless(s[0]) for s in _readings(a)}
    sb = {_toneless(s[0]) for s in _readings(b)}
    return bool(sa & sb)


def check_correction(sentence: str, wrong: str, right: str) -> Tuple[Optional[str], str]:
    """句子裡的錯字換成正確字後要是辭典裡的詞，錯的寫法本身不能也是一個詞（不然兩種都對），錯字要和正確字形近或音近。"""
    if len(wrong) != 1 or len(right) != 1:
        return None, "錯字不是單一個字，只檢查格式"
    pos = sentence.find(wrong)
    if pos < 0:
        return "改錯字題的錯字沒有出現在句子裡", ""
    try:
        if not _similar(wrong, right):
            return (f"「{wrong}」和「{right}」既不同部首、讀音也不相近，學生不會這樣寫錯；"
                    "錯字要用形近字（例：辨／辯、侯／候）或音近字（例：再／在、廢／費）"), ""
        fixed = sentence[:pos] + right + sentence[pos + 1:]
        best, src = "", ""
        for n in (4, 3, 2):   # 找訂正後包含這個字、最長的辭典詞
            for s in range(max(0, pos - n + 1), pos + 1):
                w = fixed[s:s + n]
                if len(w) == n and HAN.fullmatch(w[0]) and all(HAN.fullmatch(c) for c in w) and is_word(w):
                    best, src = w, _lookup(w)["src"]
                    wrong_w = sentence[s:s + n]
                    break
            if best:
                break
        if not best:
            return f"把「{wrong}」改成「{right}」後，句子裡找不到教育部辭典收錄的詞；請改用課本或常見的詞語、成語", ""
        if is_word(wrong_w):
            return f"「{wrong_w}」本身也是辭典裡的詞，錯字不算錯（兩種寫法都對）", ""
        return None, f"教育部{src}「{best}」"
    except DictDown as e:
        logger.warning("萌典連不上，改錯字題沒有查辭典：%s", e)
        return None, f"unchecked：萌典連不上（{e}），錯字沒有查辭典"
