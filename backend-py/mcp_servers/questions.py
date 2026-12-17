# ======================================================================
# 檔案：backend-py/mcp_servers/questions.py
# 這是什麼：Question Bank MCP Server（題庫）。AI 出題 ＋ 用「程式」逐題檢查（System 2 的驗證工具）。
# 誰會用到：AI 助理、老師端智能出題
# 提供的能力：validate_question（程式檢查一題）、generate_questions（出題＋自動檢查）、
#            generate_exam（智能出題頁的整份考卷：課本單元或上傳教材、命題範例、進度通知、取消）、recommend_practice（依弱點推薦練習題）
# 這個檔案的區塊：
#   1. 上半部 check_question()、mark_duplicates()：檢查規則（純程式，不用 AI）
#   2. 下半部四個 Tool
# 對應課程（PPT）：
#   【期末報告 System 2】AI 驗證：用程式規則擋住 System 1 的幻覺（每條規則都對應 Verification Log 的一個缺陷）
#   【第 11 週 P44】專業團隊模式：出題（AI）和檢查（程式）分開，各做各的專業
#   【第 12 週 P49–P51】生成品質評估：答案要「忠於」檢索到的教材（faithfulness）
#   【第 12 週 P3】RAG：generate_questions 先檢索教材範圍（_scope），再交給 AI 生成
# ======================================================================
"""Question Bank Server：出題，並用程式檢查每一題（System 2 的驗證工具）。

validate_question 針對 Verification Log 裡的缺陷各有一條規則：
  - 社會 #5「解析與答案矛盾」：解析把沒標示的選項也當成答案 → 「解析沒有肯定未標示的選項」
  - 國文 Case 1「把別課說成論語選」：題目講的東西不在出題範圍 → 「題目提到的詞在教材範圍內」
  - 國文 Case 2「分批出題重複」：generate_questions 整批比對 → 「題目不重複」
這些檢查都是程式做的，不靠 AI 自己判斷，所以 AI 說錯也擋得住。
"""
import ast
import re
import threading
import time
import unicodedata
import uuid
from fractions import Fraction
from typing import List, Optional, Union

import anyio
from mcp.server.mcpserver import Context, MCPServer

from models import AttemptEntity, ExamEntity, FigureCacheEntity, StudentEntity
from schemas import ExamGenerateReq, ExamSectionEntry, FigureRef, PageImage
from services.figure_service import FigureService, letters
from services import demo_practice, syllabus_service as syl
from services.exam_service import MAX_QUESTIONS, ExamService
from services.prompt_service import CONTEXT_LIMIT, GROUP_MARK, ITEM_MARK
from services.range_service import select_range
from services.validation_service import missing_context, needs_figure, similar_stem

from .common import (AI_FAILED, CANCELLED, INVALID_PARAMS, NOT_FOUND, RANGE_NOT_FOUND, SOURCE_UNAVAILABLE, db_session, fail,
                     load_material, material_text, meta)
from .security import STUDENT, TEACHER, ToolGuard, student_of, visible_subjects
from services.errors import user_message

# ---- 檢查規則用到的正規表示式 ----
LETTERS = "ABCDE"
OFF_TOPIC = re.compile(r"理解|閱讀|課文|內容|對話|故事|文章|情節")
NEGATION = re.compile(r"不是|並非|並不|錯誤|不正確|不對|有誤|無關|不屬於|不符|而非|排除|迷思")
# 解析明白說「也對」：未標示的選項真的也是答案
ALSO_RIGHT = re.compile(r"(也|亦|皆|都|均|同樣)(是)?(正確|對|可以|可|符合|成立)|兩者皆|兩個都|都是答案|也是答案")
OPTION_PREFIX = re.compile(r"^\s*[\(（]?\s*[A-Ea-e]\s*[\)）.．、:：]?\s*")
QUOTED = re.compile(r"[「『〈《“\"]([^」』〉》”\"]{2,20})[」』〉》”\"]")
# 選項常帶「省、市」等字尾，解析裡只寫「廣東」也要認得
SUFFIX = re.compile(r"(省|市|縣|鄉|鎮|區|國|州|人|族)$")


mcp = MCPServer(
    "TeaTime Question Bank",
    instructions="出題與題目檢查。出題用 generate_questions（會自動檢查每一題）；"
                 "要用課本單元出題，先用 library 的 list_curriculum 找 unit_id，再傳給 generate_questions 或 generate_exam（整份考卷）；"
                 "自己寫或修改過的題目，用 validate_question 檢查答案是否唯一、解析是否一致、內容是否在教材範圍內。"
                 "要幫學生找練習題用 recommend_practice（依最常錯的觀念）。",
)
guard = ToolGuard("questions")


def _core(option: str) -> str:
    text = OPTION_PREFIX.sub("", str(option)).strip()
    core = SUFFIX.sub("", text) if len(text) > 2 else text
    return re.sub(r"\s", "", core)


def _answer_letters(answer: Union[str, List[str]]) -> List[str]:
    items = answer if isinstance(answer, list) else re.split(r"[,，、\s]+", str(answer))
    return [a.strip().upper()[:1] for a in items if a and a.strip()]


NUMBER = re.compile(r"^[-+－＋]?\d+(\.\d+)?$")
# 「以上皆是」「以上皆非」「都對」這種選項：本來就不是教材裡的詞
META_OPTION = re.compile(r"^(以上|上述|前述)?(皆|都|均|全)(是|非|對|錯|不是|不對|正確|錯誤|可以|不可以|有|沒有)|^(以上|上述)(選項)?(皆|都|均)|^無法(判斷|得知|確定)")
BOPOMOFO = re.compile(r"[㄀-ㄯㆠ-ㆿˊˇˋ˙]")


def _answer_not_from_text(core: str) -> bool:
    """答案本來就不會一字不差出現在教材裡：meta 選項、注音、算式或數字、一整句的理解題選項。"""
    c = re.sub(r"\s", "", core or "")
    return bool(META_OPTION.search(c) or BOPOMOFO.search(c) or re.search(r"\d|[=+\-×÷*/^√]", c)
                or len(re.findall(r"[一-鿿]", c)) > 10)


def _flat(text: str) -> str:
    return re.sub(r"\s", "", text or "").replace("－", "-").replace("＋", "+")


def _mentions(text: str, core: str) -> bool:
    """text 有沒有提到這個選項。數字要完整比對：「105」不能算在「1105」裡。"""
    if NUMBER.match(core):
        return re.search(rf"(?<![\d.]){re.escape(core.lstrip('+'))}(?![\d.])", text) is not None
    return core in text


def _sentences(text: str) -> List[str]:
    return [s for s in re.split(r"[。；;！!？?\n]", text or "") if s.strip()]


# ---------- 計算題驗算（Verification Log：下課自動出題把 (−3)+(−2) 的答案標成 −7） ----------
# AI 不會真的算，答案代號常常和選項對錯格，改 prompt 只能降低機率。
# 題目問「計算…的值／等於多少」，而且題幹裡剛好有一個純數字算式時，由程式自己算，和 AI 標的答案比對。
ASKS_VALUE = re.compile(r"計算|求|的值|等於|結果|多少|=")
MATH_RUN = re.compile(r"[\d.\s+\-*/()]+")


def _math_text(text: str) -> str:
    t = unicodedata.normalize("NFKC", str(text or ""))  # 全形數字、＋、－、（）轉成半形
    for a, b in (("−", "-"), ("–", "-"), ("—", "-"), ("×", "*"), ("÷", "/"), ("[", "("), ("]", ")"), ("{", "("), ("}", ")")):
        t = t.replace(a, b)
    return t


def _eval_node(node) -> Fraction:
    """只算四則運算（用分數算，不會有 0.1+0.2 的誤差）；其他語法一律不算。"""
    if isinstance(node, ast.Expression):
        return _eval_node(node.body)
    if isinstance(node, ast.Constant) and isinstance(node.value, (int, float)) and not isinstance(node.value, bool):
        return Fraction(str(node.value))
    if isinstance(node, ast.UnaryOp) and isinstance(node.op, (ast.UAdd, ast.USub)):
        v = _eval_node(node.operand)
        return v if isinstance(node.op, ast.UAdd) else -v
    if (isinstance(node, ast.Call) and isinstance(node.func, ast.Name) and node.func.id == "abs"
            and len(node.args) == 1 and not node.keywords):  # 絕對值 |x|
        return abs(_eval_node(node.args[0]))
    if isinstance(node, ast.BinOp) and isinstance(node.op, (ast.Add, ast.Sub, ast.Mult, ast.Div)):
        a, b = _eval_node(node.left), _eval_node(node.right)
        if isinstance(node.op, ast.Add):
            return a + b
        if isinstance(node.op, ast.Sub):
            return a - b
        if isinstance(node.op, ast.Mult):
            return a * b
        return a / b  # 除以 0 會丟 ZeroDivisionError，當作「算不出來」
    raise ValueError("不是單純的四則運算")


def arithmetic_value(stem: str) -> Optional[Fraction]:
    """題幹裡唯一的純數字算式的值。沒有算式、有好幾個、或含未知數（2x+3）時回傳 None：不檢查，也不亂判。"""
    text = _math_text(stem)
    if not ASKS_VALUE.search(text):
        return None
    found = []
    for m in MATH_RUN.finditer(text):
        expr = m.group().strip()
        if len(re.findall(r"\d+(?:\.\d+)?", expr)) < 2 or not re.search(r"\d\s*\)*\s*[-+*/]\s*\(*\s*[-+]?\s*\d", expr):
            continue
        before, after = text[:m.start()].rstrip()[-1:], text[m.end():].lstrip()[:1]
        if re.match(r"[A-Za-z]", before) or re.match(r"[A-Za-z]", after):
            return None
        try:
            found.append(_eval_node(ast.parse(expr, mode="eval")))
        except (SyntaxError, ValueError, ZeroDivisionError, TypeError):
            continue
    return found[0] if len(found) == 1 else None


def number_value(text: str) -> Optional[Fraction]:
    """選項或填充答案是不是一個數字（-5、2.5、3/4、x=3），是就回傳數值，不是就回傳 None。"""
    t = _math_text(OPTION_PREFIX.sub("", str(text or ""))).replace(" ", "")
    t = re.sub(r"^[A-Za-z]=", "", t)
    if not re.fullmatch(r"[-+]?\d+(\.\d+)?(/\d+)?", t):
        return None
    try:
        return Fraction(t)
    except (ValueError, ZeroDivisionError):
        return None


def option_value(text: str) -> Optional[Fraction]:
    """選項的數值：數字（-5），或純數字算式（－(3＋2)、｜2－(－5)｜）。不是就回傳 None。"""
    n = number_value(text)
    if n is not None:
        return n
    t = _math_text(OPTION_PREFIX.sub("", str(text or ""))).strip()
    t = re.sub(r"\|([^|]+)\|", r"abs(\1)", t)
    if not re.search(r"\d", t) or not re.fullmatch(r"(abs|[\d.\s+\-*/()])+", t):
        return None
    try:
        return _eval_node(ast.parse(t, mode="eval"))
    except (SyntaxError, ValueError, ZeroDivisionError, TypeError):
        return None


def _show(v: Fraction) -> str:
    return str(v.numerator) if v.denominator == 1 else f"{v.numerator}/{v.denominator}"


_NUM = r"[-+]?\d+(?:\.\d+)?(?:/\d+)?"
_RESULT_AT = re.compile(rf"(?:記為|記作|寫成|得到|得|答案(?:是|為)|結果(?:是|為)|等於|=)\s*({_NUM})(?![\d.(])")


def explanation_results(explanation: str) -> List[Fraction]:
    """解析最後算出的結果（可能的寫法：「記為 −7」「＝ −5」「答案是 −5」，或整段最後出現的數字）。
    Verification Log：老師把答案改成 −5，解析卻還寫「一共移動 2+5=7 個單位長，記為 −7」，學生看解析會學錯。"""
    t = _math_text(explanation or "")
    found = []
    marked = _RESULT_AT.findall(t)
    if marked:
        found.append(marked[-1])
    last = re.findall(rf"(?<![\d.]){_NUM}", t)
    if last:
        found.append(last[-1])
    out = []
    for x in found:
        try:
            out.append(Fraction(x))
        except (ValueError, ZeroDivisionError):
            pass
    return out


# 【System 2 驗證】一題的所有規則（選擇題、填充題）。每條規則都回傳 pass／level／detail，前端照著顯示紅黃綠
# 英文 Yes/No 問句的回答題：Yes 和 No 兩種答法文法都對，題目沒給情境（例如 Tom is a student.）就有兩個正確答案
_PRON_BE = {"i": {"am", "was"}, "he": {"is", "was", "does", "did", "has", "can", "will"},
            "she": {"is", "was", "does", "did", "has", "can", "will"}, "it": {"is", "was", "does", "did", "has", "can", "will"},
            "you": {"are", "were", "do", "did", "have", "can", "will"}, "we": {"are", "were", "do", "did", "have", "can", "will"},
            "they": {"are", "were", "do", "did", "have", "can", "will"}}
_YESNO = re.compile(r"^\s*(yes|no)\s*,?\s*(i|he|she|it|you|we|they)\s+(am|is|are|was|were|do|does|did|has|have|can|will)"
                    r"(n't|\s+not)?\s*[.!]?\s*$", re.I)


def _yes_no_grammatical(option: str) -> Optional[str]:
    """選項是文法正確的 Yes/No 簡答（Yes, he is. / No, he isn't.）就回傳 "yes" 或 "no"，不是就回 None。"""
    m = _YESNO.match(unicodedata.normalize("NFKC", str(option)).replace("’", "'"))
    if not m:
        return None
    kind, pron, verb, neg = m.group(1).lower(), m.group(2).lower(), m.group(3).lower(), m.group(4)
    if verb not in _PRON_BE[pron] or (kind == "yes") == bool(neg) or (pron == "i" and verb == "am" and neg and "n't" in neg):
        return None
    return kind


def _has_context(stem: str) -> bool:
    """題目除了問句以外，有沒有一句交代情境的直述句（例如 Tom is a student.）。"""
    rest = re.sub(r"[「『“\"'][^」』”\"']*[?？][」』”\"']", " ", stem)
    return any(len(s.split()) >= 3 for s in re.findall(r"[A-Za-z][^.!?。]*[.。!]", rest))


def _check_explained_value(add, explanation: str, value: Fraction) -> None:
    """計算題的解析算出的結果要等於程式算的值（解析沒有寫出數字就不判）。"""
    got = explanation_results(explanation)
    if got and value not in got:
        add("解析的計算結果正確", False,
            detail=f"解析算出 {_show(got[0])}，但正確結果是 {_show(value)}")


def check_question(stem: str, options: List[str], answer: Union[str, List[str]], explanation: str = "",
                   q_type: str = "single", scope_text: str = "", accept: Optional[List[str]] = None,
                   point: str = "") -> dict:
    """程式檢查一題。回傳 checks（每條規則的結果）和 valid（沒有 error 就算通過）。
    q_type：single／multiple 是選擇題（answer 填字母）；fill 是填充題（可接受的答案放 accept）。"""
    checks = []

    def add(rule, ok, level="error", detail=""):
        checks.append({"rule": rule, "pass": ok, "level": "ok" if ok else level, "detail": detail})

    # 題目要能單獨作答：學生看不到解析，考卷也不能附圖（題組的小題請把共用題材一起放進 stem 再檢查）
    figure = needs_figure(" ".join([stem] + [str(o) for o in options or []]))
    dangling = missing_context(stem)
    add("題目能單獨作答", not (figure or dangling),
        detail="要看圖（或沒附上的表）才能作答，但考卷不能附圖" if figure else "沒有交代作答需要的情境或條件（例如只寫「此…」「該…」）"
        if dangling else "")

    # 知識點寫「文法」或「單字」，考的卻是課文內容（例如「文法：對話理解」）＝出題沒照教學重點
    head, _, topic = str(point or "").partition("：")
    if topic and head.strip() in ("文法", "單字") and OFF_TOPIC.search(topic):
        add("題目考的是知識點寫的項目", False,
            detail=f"知識點寫「{point}」，但{topic}是課文內容，不是{head.strip()}")

    value = arithmetic_value(stem)
    if q_type == "fill":
        accept = [str(a) for a in (accept or []) if str(a).strip()]
        add("填充題有可接受的答案", bool(accept), detail="" if accept else "沒有填可接受的答案")
        # 填充題的答案要是一個數字或一個詞；一整句（The book is in front of the table）寫法太多，學生寫對也會被判錯
        long = [x for x in accept if len(x.split()) > 3 or len(re.findall(r"[\u4e00-\u9fff]", x)) > 8]
        add("填充題的答案是一個詞", not long, detail=f"答案「{long[0]}」是一整句，正確寫法不只一種" if long else "")
        stem_low = _flat(stem).lower()
        shown = [x for x in accept if len(_flat(x)) >= 3 and not NUMBER.match(_flat(x)) and _flat(x).lower() in stem_low]
        add("題目沒有直接寫出答案", not shown, detail=f"題目裡就寫了答案「{shown[0]}」" if shown else "")
        if value is not None and accept:
            wrong = [a for a in accept if (n := number_value(a)) is not None and n != value]
            add("計算題答案正確", not wrong, detail=f"程式算出 {_show(value)}，但答案寫 {'、'.join(wrong)}" if wrong else "")
        _check_explained_value(add, explanation, value)
        return {"valid": not any(c["level"] == "error" for c in checks), "checks": checks}

    cores = [_flat(_core(o)) for o in options]
    dup = {c for c in cores if c and cores.count(c) > 1}
    add("選項不重複", not dup, detail=f"重複的選項：{'、'.join(sorted(dup))}" if dup else "")

    letters = _answer_letters(answer)
    valid_letters = LETTERS[:len(options)]
    bad = [l for l in letters if l not in valid_letters]
    add("答案是存在的選項", bool(letters) and not bad, detail=f"答案 {answer} 不在 {valid_letters} 裡" if bad or not letters else "")
    if q_type == "single":
        add("單選題只有一個答案", len(letters) == 1, detail=f"標了 {len(letters)} 個答案" if len(letters) != 1 else "")

    marked = {valid_letters.index(l) for l in letters if l in valid_letters}

    # 選項要同一種語言：三個英文、一個中文，學生不用懂也猜得到
    langs = {"zh" if re.search(r"[\u4e00-\u9fff]", o) and not re.search(r"[A-Za-z]{2,}", o)
             else "en" if re.search(r"[A-Za-z]{2,}", o) and not re.search(r"[\u4e00-\u9fff]", o) else "" for o in options}
    add("選項是同一種語言", not {"zh", "en"} <= langs, detail="" if not {"zh", "en"} <= langs
        else "有的選項是中文、有的是英文，學生看語言就猜得到答案")

    # 題目直接寫出了正確選項（例如問 in front of 的介系詞，題目就寫 in front of）
    stem_low = _flat(stem).lower()
    given_away = [LETTERS[i] for i in marked if i < len(options) and len(_flat(_core(options[i]))) >= 3
                  and not NUMBER.match(_core(options[i])) and _flat(_core(options[i])).lower() in stem_low]
    others_in_stem = [o for k, o in enumerate(options) if k not in marked and len(_flat(_core(o))) >= 2
                      and _flat(_core(o)).lower() in stem_low]
    add("題目沒有直接寫出答案", not (given_away and not others_in_stem),
        detail=f"題目裡就寫了正確選項 {'、'.join(given_away)} 的內容" if given_away and not others_in_stem else "")

    kinds = {_yes_no_grammatical(o) for o in options} - {None}
    if kinds == {"yes", "no"} and not _has_context(stem):
        add("Yes/No 題有給情境", False, detail="選項裡 Yes 和 No 的回答文法都對，題目卻沒交代情境，會有兩個正確答案")
    answer_cores = [cores[i] for i in marked if cores[i]]

    nums = [option_value(o) for o in options]  # 每個選項的數值（數字或純數字算式），不是就 None
    if value is not None:
        right = [LETTERS[i] for i, n in enumerate(nums) if n == value]
        given = [nums[i] for i in marked]
        if marked and all(n is not None for n in given):
            ok = all(n == value for n in given)
            add("計算題答案正確", ok, detail="" if ok else
                f"程式算出 {_show(value)}，但答案標 {'、'.join(LETTERS[i] for i in sorted(marked))}"
                f"（{'、'.join(_show(n) for n in given)}）" + (f"，正確的是 {'、'.join(right)}" if right else "，而且四個選項都不是正確答案"))
        _check_explained_value(add, explanation, value)
    affirmed, mentioned = [], []
    stem_flat = _flat(stem)
    for i, c in enumerate(cores):
        # 題目本身就出現的詞（例如算式裡的數字）是已知條件，解析提到它不代表它是答案
        if i in marked or len(c) < 2 or _mentions(stem_flat, c):
            continue
        # 選項是算式時比數值：「3+2」只是答案「−(3+2)」字串的一部分，值不同就不算被肯定（值相同交給下面的「算式選項」規則）
        if nums[i] is not None and any(nums[j] is not None for j in marked):
            continue
        for s in _sentences(explanation):
            if _mentions(_flat(s), c):
                together = any(_mentions(_flat(s), a) for a in answer_cores)
                # 真的「也算對」：這個選項和答案幾乎一樣（「交換律和結合律」⊂「加法交換律和結合律」），或解析直接說它也對
                same = any(c in a or a in c for a in answer_cores if a)
                (mentioned if NEGATION.search(s) else affirmed).append(
                    (LETTERS[i], c, together, together and (same or bool(ALSO_RIGHT.search(s)))))
                break
    # 只是同一句提到（社會的解析常這樣寫：「海岸分為沙岸、岩岸、岬灣海岸和斷層海岸」「西班牙人…被荷蘭人驅離」
    # 「由西南往東北流」）不算錯誤、只提醒；以前一律當錯誤，generate_questions 會把對的題目從題庫刪掉
    strong = [(l, c) for l, c, _, sure in affirmed if sure]
    if strong:
        add("解析沒有肯定未標示的選項", False, "error",
            "解析把未標示的選項和答案並列：" + "、".join(f"{l}「{c}」" for l, c in strong) + "，答案可能不只一個")
    elif affirmed:
        add("解析沒有肯定未標示的選項", False, "warning",
            "解析提到未標示的選項：" + "、".join(f"{l}「{c}」" for l, c, _, _ in affirmed) + "，請確認是不是也算對")
    else:
        add("解析沒有肯定未標示的選項", True)

    # 選項都是數字或算式時：值和答案一樣的未標示選項＝答案不只一個（例如 −5 和 −(3+2) 同時出現）
    if marked and all(nums[j] is not None for j in marked):
        same = [LETTERS[i] for i, n in enumerate(nums) if i not in marked and n is not None and n in {nums[j] for j in marked}]
        add("沒有和答案等值的其他選項", not same,
            detail=f"選項 {'、'.join(same)} 的值和答案一樣，答案不只一個" if same else "")

    if scope_text:
        flat = re.sub(r"\s", "", scope_text)
        missing = [t for t in dict.fromkeys(QUOTED.findall(stem)) if re.sub(r"\s", "", t) not in flat]
        add("題目提到的詞在教材範圍內", not missing,
            detail=f"題目提到「{'」「'.join(missing)}」，但出題範圍裡找不到" if missing else "")
        # 只對「答案是教材裡的一個詞」的題目有意義（例如單字、人名、名詞）。這些不檢查，以前一律跳警告、老師看了很困惑：
        #   以上皆是／以上皆非這種選項、注音（課文不會寫注音）、計算題（答案是算出來的）、
        #   一整句的閱讀理解選項（是 AI 換句話說的，本來就不會一字不差出現在課文）
        lost = [c for c in answer_cores if len(c) >= 2 and not _answer_not_from_text(c)
                and not _mentions(_flat(scope_text), c)]
        add("答案在教材範圍內", not lost, "warning",
            detail=f"答案「{'、'.join(lost)}」在教材裡找不到，請確認是不是教材的內容" if lost else "")

    return {"valid": not any(c["level"] == "error" for c in checks), "checks": checks}


def _similar(a: str, b: str) -> bool:
    """兩個題幹是不是在考同一件事（規則在 services/validation_service.similar_stem，存題庫前也用同一條）。"""
    return similar_stem(a, b)


# 【System 2】整批比對重複題（Verification Log 國文 Case 2：分批出題沒有共享紀錄，出了重複題）
def mark_duplicates(questions: List[dict]) -> None:
    """整批題目互相比對，題幹幾乎一樣的後面那題標成錯誤（國文 Case 2：分批沒有共享紀錄）。"""
    for i, q in enumerate(questions):
        same = [j + 1 for j in range(i) if _similar(q["stem"], questions[j]["stem"])]
        v = q["validation"]
        v["checks"].append({"rule": "題目不重複", "pass": not same, "level": "error" if same else "ok",
                            "detail": f"和第 {'、'.join(map(str, same))} 題幾乎一樣" if same else ""})
        v["valid"] = not any(c["level"] == "error" for c in v["checks"])


# 【第 12 週 P3 Retrieval】先從教材庫取出這次出題的範圍，後面拿來檢查「題目有沒有超出範圍」
def _scope(material_id: Optional[str], range: str) -> str:
    if not material_id:
        return ""
    with db_session() as db:
        text = material_text(load_material(db, material_id))
    if range.strip():
        r = select_range(text, range)
        if not r.text:
            raise fail(RANGE_NOT_FOUND, f"教材裡找不到「{'、'.join(r.missing) or range}」", "先用 library 的 list_lessons 看有哪幾課")
        return r.text
    return text


# 【System 2】程式檢查，不呼叫 AI：AI 說錯也擋得住（_meta.checked_by = program）
@guard.tool(mcp, roles=TEACHER)
def validate_question(stem: str, options: List[str], answer: Union[str, List[str]], ctx: Context, explanation: str = "",
                      q_type: str = "single", material_id: Optional[str] = None, range: str = "") -> dict:
    """System 2 檢查一題選擇題（程式檢查，不用 AI）：選項不重複、答案存在且唯一、
    解析沒有把未標示的選項也說成對的；有給 material_id 時，再檢查題目提到的詞和答案是否在教材範圍（range）內。
    answer 填字母，例如 "B"；多選題填 ["A","C"] 並把 q_type 設成 multiple。"""
    with guard.check(ctx):
        if q_type not in ("single", "multiple"):
            raise fail(INVALID_PARAMS, "validate_question 目前只檢查選擇題（single、multiple）")
        if len(options) < 2:
            raise fail(INVALID_PARAMS, "選項至少要 2 個")
        result = check_question(stem, options, answer, explanation, q_type, _scope(material_id, range))
    return {**result, **meta("questions", checked_by="program")}


# 【第 12 週 P3 RAG 生成】依教材範圍出題 → 每一題都跑 check_question → 回傳通過／失敗數
@guard.tool(mcp, roles=TEACHER, read_only=False, idempotent=False)
def generate_questions(ctx: Context, material_id: Optional[str] = None, range: str = "",
                       unit_ids: Optional[List[str]] = None, count: int = 5, subject: Optional[str] = None,
                       grade: Optional[str] = None, difficulty: int = 2, use_examples: bool = True,
                       ai_first: Optional[str] = None) -> dict:
    """依教材出單選題，並用 validate_question 的規則逐題檢查；只有通過檢查的題目會留在題庫，沒過的列在 rejected（附原因）。
    教材二選一：unit_ids（課本單元，從 library 的 list_curriculum 拿；會帶出版社試卷當命題範例），
    或 material_id＋range（老師上傳的教材，range 必填：課次、課名或觀念，只把那部分教材交給 AI）。
    題目會存進題庫（智能出題頁看得到）。要出有題組、填充、計算的整份考卷用 generate_exam。
    ai_first：先用哪個 AI（gemini／cloudflare；不填或 auto 照後端設定），另一個當備用。"""
    with guard.check(ctx) as actor:
        if not 1 <= count <= 20:
            raise fail(INVALID_PARAMS, "count 要在 1 到 20 之間")
        if unit_ids:
            units, scope, examples, _, _ = _unit_scope(unit_ids, use_examples)
            req = ExamGenerateReq(subject=subject or CORE_FOR_PROMPT.get(units[0]["subject"], units[0]["subject"]),
                                  grade=grade or units[0]["grade"], topic="、".join(u["label"] for u in units),
                                  questionCount=count, documentContext=scope, difficultyLevel=difficulty,
                                  questionTypes=[{"type": "single", "count": count}], styleExamples=examples or None,
                                  contextLimit=CONTEXT_LIMIT, aiFirst=ai_first)
        else:
            if not material_id or not range.strip():
                raise fail(INVALID_PARAMS, "請給 unit_ids（課本單元），或 material_id＋range（上傳的教材）",
                           "課本單元用 library 的 list_curriculum；上傳的教材先用 list_lessons 看有哪幾課，例如填「第3課」")
            scope = _scope(material_id, range)
        with db_session() as db:
            if not unit_ids:
                m = load_material(db, material_id, actor.id)  # 只能用自己的教材出題
                req = ExamGenerateReq(subject=subject or m.subject, grade=grade or m.grade, topic=range, questionCount=count,
                                      documentContext=m.content, materialRange=range, difficultyLevel=difficulty,
                                      questionTypes=[{"type": "single", "count": count}], aiFirst=ai_first)
            skipped: List[dict] = []
            exam_svc = ExamService()   # 每次出題各自一份，多位老師同時出題時不會互相干擾
            exam_svc.teacher_id = actor.id
            try:
                saved = exam_svc.generate_and_save(req, db, skipped)  # 重複題在存之前就擋掉了（skipped）
            except Exception as e:
                raise fail(AI_FAILED, "AI 出題失敗：" + user_message(e, "請稍後再試。"), "稍後再試一次，或減少題數")
            out = []
            for e in saved:
                q = {"id": str(e.id), "stem": e.stem_text, "options": e.options_data or [], "answer": e.answer_text,
                     "explanation": e.explanation_text}
                q["validation"] = check_question(q["stem"] or "", q["options"], q["answer"] or "", q["explanation"] or "",
                                                 "single", scope)
                out.append(q)
            mark_duplicates(out)
            # 【System 2】檢查沒過（有 error）的題目不留在題庫：從資料庫刪掉，改列在 rejected 告訴老師原因
            # （期中 Verification：System 1 標了「可能重複」還是存進去）
            rejected = [q for q in out if not q["validation"]["valid"]]
            for q in rejected:
                row = next((e for e in saved if str(e.id) == q["id"]), None)
                if row is not None:
                    db.delete(row)
                q["reasons"] = [c["detail"] or c["rule"] for c in q["validation"]["checks"] if c["level"] == "error"]
                q["id"] = None
            db.commit()
    kept = [q for q in out if q["validation"]["valid"]]
    rejected += [{"id": None, "stem": x["stem"], "reasons": [x["reason"]]} for x in skipped]
    return {"questions": kept, "passed": len(kept), "failed": len(rejected), "rejected": rejected,
            **meta("questions", scope_chars=len(scope), model=exam_svc.ai.provider, saved_only_valid=True)}


# ======================================================================
# generate_exam：智能出題頁的整份考卷，全程走 MCP
#   1. Retrieval：課本單元（unit_ids）→ 用 library 的資料層讀課本內容；或老師上傳／貼上的教材（document_context）
#   2. 命題範例：同一個單元的出版社試卷題目（few-shot），只學風格
#   3. 生成＋System 2 檢查：ExamService 分批出題，重複題、格式不合、照抄範例都重出；驗算對不上標成未通過
#   4. 進度：MCP progress notification（client 帶 _meta.progressToken 才會送）
#   5. 取消：client 中斷連線 → 這裡收到取消 → 叫出題的執行緒停下來，這次已存的題目全部刪掉
# 對應課程（PPT）：【第 12 週 P3】RAG；【第 10 週 P34】串流與漸進式結果；【第 6 週 P6】韌性；【期末 System 2】
# ======================================================================
# 【出題工作】連線斷掉後畫面還能接著等：generate_exam 帶 job_id，出題進度和結果記在這裡，畫面用 get_exam_job 查。
# 線上實測：題組出題跑了 5 分 40 秒，瀏覽器的連線在 4 分半被中間的 Cloudflare 切斷，後端其實照樣出完、存好，
# 畫面卻只顯示「連線中斷了」，老師以為沒出成功。Cloud Run 只開一個程序（max-instances=1），記在記憶體就好；出完保留 1 小時。
EXAM_JOBS: dict = {}
JOB_KEEP_SECONDS = 3600
_JOB_LOCK = threading.Lock()
_JOB_ID = re.compile(r"[\w-]{8,64}")


def _job_set(job_id: Optional[str], **kw) -> None:
    if not job_id:
        return
    with _JOB_LOCK:
        now = time.time()
        for k in [k for k, j in EXAM_JOBS.items() if j.get("finished") and now - j["finished"] > JOB_KEEP_SECONDS]:
            EXAM_JOBS.pop(k, None)
        job = EXAM_JOBS.setdefault(job_id, {"started": now})
        job.update(kw)
        if kw.get("status") in ("done", "error", "cancelled"):
            job["finished"] = now


def _job_of(actor, job_id: str) -> dict:
    job = EXAM_JOBS.get(job_id)
    if not job or job.get("owner") != actor.id:   # 別的老師的出題工作當作不存在
        raise fail(NOT_FOUND, "找不到這次出題（可能後端剛好重新啟動或更新版本）",
                   "到題庫看看已經存了哪些題目，再決定要不要重出")
    return job


CORE_FOR_PROMPT = {"自然": "自然科學"}   # 出題頁的段考範本、提示詞用「自然科學」
EXAMPLES_PER_EXAM = 6


def _unit_scope(unit_ids: List[str], use_examples: bool) -> tuple[list[dict], str, List[str], List[dict], List[dict]]:
    """課本單元 → (單元清單, 合併後的課本內容, 命題範例, 國文的國字注音／注釋清單, 國文閱讀題組可用的課外文章)。
    會下載，所以在背景執行緒跑。"""
    from curriculum import store as curriculum
    from curriculum.drive import DriveError

    units = []
    for uid in dict.fromkeys(u.strip() for u in unit_ids if u and u.strip()):
        unit = curriculum.find_unit(uid)
        if not unit:
            raise fail(NOT_FOUND, f"找不到課本單元 {uid}", "先用 library 的 list_curriculum 取得 unit_id")
        units.append(unit)
    if len({(u["subject"], u["grade"]) for u in units}) > 1:
        raise fail(INVALID_PARAMS, "一次只能選同一科、同一個年級的單元")
    texts, examples, bank, passages = [], [], [], []
    per_unit = max(1, -(-EXAMPLES_PER_EXAM // len(units)))
    with db_session() as db:
        for u in units:
            try:
                texts.append(f"【{u['label']}】\n{curriculum.unit_text(db, u)}")
            except DriveError as e:
                raise fail(SOURCE_UNAVAILABLE, f"「{u['label']}」的課本下載失敗：{e}", "稍後再試一次")
            if use_examples:
                examples += [example_prompt_text(q) for q in curriculum.exam_examples(db, u, per_unit)]
            # 國文的字音字形、注釋照出版社試卷的國字注音、注釋出（不算照抄範例：那些就是課本的重點字）
            bank += curriculum.word_bank(db, u)
            # 國文閱讀題組的題材只能用出版社試卷選過的課外文章（真實作品），AI 不自己寫
            passages += [p for p in curriculum.outside_texts(db, u) if all(p["text"] != q["text"] for q in passages)]
    return units, "\n\n".join(texts), examples[:EXAMPLES_PER_EXAM], bank, passages[:8]


def example_prompt_text(q: dict) -> str:
    """給 AI 看的範例：拿掉答案括號和題號，前面標大題（選擇題、填充題…）。"""
    text = re.sub(r"^\s*[(（]\s*[A-EＡ-Ｅa-e]?\s*[)）]\s*", "", q["text"])
    text = re.sub(r"^(?:\d{1,2}\s*[.．、]|[(（]\d{1,2}[)）])\s*", "", text)
    head = f"（{q['section']}）" if q.get("section") else ""
    if q.get("context"):   # 題組的小題：連同共用題材一起給，AI 才看得出小題是搭配題材作答的
        return f"{head}{GROUP_MARK}{q['context']}{ITEM_MARK}{text}"
    return head + text


@guard.tool(mcp, roles=TEACHER, read_only=False, idempotent=False)
async def generate_exam(sections: List[ExamSectionEntry], ctx: Context, unit_ids: Optional[List[str]] = None,
                        document_context: Optional[str] = None, material_range: str = "",
                        material_parts: Optional[List[str]] = None,
                        subject: Optional[str] = None, grade: Optional[str] = None, topic: Optional[str] = None,
                        bloom_target: Optional[str] = None, use_examples: bool = True,
                        ai_first: Optional[str] = None, figures: Optional[List[FigureRef]] = None,
                        syllabus_plan: Optional[List[dict]] = None, focus_concept: Optional[str] = None,
                        job_id: Optional[str] = None, student_id: Optional[str] = None) -> dict:
    """依試卷結構（sections：每個大題的題型、題數或題組）出一整份考卷，存進題庫。
    教材來源三選一：unit_ids（課本單元，從 library 的 list_curriculum 拿，可以選好幾課）、
    document_context（老師上傳或貼上的教材文字，可再用 material_range 指定範圍）、都不給（只依科目和主題出題）。
    material_parts：英文課本只用哪幾段出題（課文、單字、文法、習題，例如 ["課文","單字","文法"] 不要課本習題）；
    程式照課本的英文小標題切，分不出段落就整份用。
    use_examples 為 true 時，會拿同一單元的出版社試卷題目當命題範例（只學風格；照抄的題目會被擋下重出）。
    ai_first：先用哪個 AI（gemini／cloudflare；不填或 auto 照後端設定），另一個當備用。
    出題要幾分鐘：有帶 _meta.progressToken 會用 progress notification 回報第幾題。
    figures：讀圖出題，read_figures 看圖得到的圖（圖1、圖2…的文字說明和位置）。出題只用文字說明，Cloudflare 也能出；
    用到圖的題目記下 figure，回傳的 figures 告訴畫面要裁哪一頁的哪一塊，裁好再交給 attach_figure。
    syllabus_plan：plan_exam 對好的課綱考點（不給就出題前自己對）；每題會記下考哪一條（content.syllabus）。
    focus_concept：針對弱點出題，每一題都只考這個觀念（例如 recommend_practice 的 missing_topics「氣候圖判讀」），
    題目的主題記成這個觀念，recommend_practice 之後就找得到；這時不用出版社範例題（範例會把題目帶到單元的其他觀念）。
    job_id：畫面自己產生的編號（8～64 個英數字或 -）。出題常要好幾分鐘，連線中途斷掉的話，用 get_exam_job 查進度、拿結果。
    student_id：針對弱點出題時是哪位學生的練習（學生分析頁會帶）。"""
    with guard.check(ctx) as actor:
        total = sum(sum(s.groupSizes or []) if s.kind == "group" else max(0, s.count) for s in sections)
        if total <= 0:
            raise fail(INVALID_PARAMS, "請至少設定一種題型的題數")
        if total > MAX_QUESTIONS:
            raise fail(INVALID_PARAMS, f"單次最多出 {MAX_QUESTIONS} 題（目前 {total} 題）", "減少題數，或分兩次出題")
        if job_id is not None and not _JOB_ID.fullmatch(job_id):
            raise fail(INVALID_PARAMS, "job_id 要是 8～64 個英數字或 -")
        if job_id and job_id in EXAM_JOBS:
            raise fail(INVALID_PARAMS, "這個 job_id 已經用過了，請換一個")
        units, examples, bank, passages, context_text = [], [], [], [], document_context or ""
        focus = (focus_concept or "").strip()[:30] or None
        prepared = demo_practice.match(sections, student_id, focus, unit_ids)
        if prepared:   # 期末 demo 那幾組設定：用事先出好、驗過的題目（services/demo_practice.py）
            return await _demo_replay(prepared, ctx, actor.id, total, job_id)
        if unit_ids:
            await ctx.report_progress(0, total, "讀取課本內容…")
            units, context_text, examples, bank, passages = await anyio.to_thread.run_sync(
                _unit_scope, unit_ids, use_examples and not focus)
            material_range = ""
        first = units[0] if units else {}
        subj = subject or CORE_FOR_PROMPT.get(first.get("subject"), first.get("subject"))
        if not subj:
            raise fail(INVALID_PARAMS, "請指定科目（subject），或選課本單元", "例如 subject=數學")
        req = ExamGenerateReq(
            subject=subj, grade=grade or first.get("grade") or "",
            topic=topic or focus or "、".join(u["label"] for u in units) or subj, focusConcept=focus,
            questionCount=total, documentContext=context_text or None, materialRange=material_range or None,
            materialParts=None if unit_ids else material_parts,
            bloomTarget=bloom_target or None, sections=sections, styleExamples=examples or None,
            contextLimit=CONTEXT_LIMIT if units else None, aiFirst=ai_first,
            figures=(figures or [])[:15] or None, syllabusPlan=(syllabus_plan or [])[:12] or None,
            wordBank=bank or None, outsideTexts=passages or None, textbook=bool(units))

        cancel = threading.Event()
        outcome: dict = {}
        _job_set(job_id, owner=actor.id, status="running", current=0, total=total, message="準備出題…", cancel=cancel)

        def work():
            def on_event(kind: str, data: dict):
                if kind != "progress":
                    outcome[kind] = data
                    return
                msg = f"出題中（第 {data['current']}／{data['total']} 題）"
                _job_set(job_id, current=data["current"], total=data["total"], message=msg)
                try:   # 從背景執行緒回到 MCP 的事件迴圈送進度（client 斷線後送不出去也沒關係）
                    anyio.from_thread.run(ctx.report_progress, data["current"], data["total"], msg)
                except Exception:
                    pass
            svc = ExamService()           # 每次出題各自一份，多位老師同時出題不會互相干擾
            svc.teacher_id = actor.id
            try:
                with db_session() as db:
                    svc.generate_with_progress(req, on_event, db, cancel)
                outcome["provider"] = svc.ai.provider
            except Exception as e:
                outcome.setdefault("error", {"message": user_message(e, "出題失敗，請稍後再試。")})
            if "error" in outcome:
                _job_set(job_id, status="error", message=outcome["error"].get("message") or "出題失敗，請稍後再試。")
            elif "done" in outcome:
                _job_set(job_id, status="done", result=_exam_result(outcome, total, examples, units, context_text))
            else:
                _job_set(job_id, status="cancelled", message="已取消出題，這次存的題目已經刪掉")

        try:
            await anyio.to_thread.run_sync(work, abandon_on_cancel=True)
        except anyio.get_cancelled_exc_class():
            cancel.set()   # client 斷線（老師按取消、關分頁）：出題執行緒做完手上這批就停，已存的題目會刪掉
            raise
        if "error" in outcome:
            raise fail(AI_FAILED, outcome["error"].get("message") or "出題失敗，請稍後再試。", "稍後再試一次，或減少題數")
        if "done" not in outcome:
            raise fail(CANCELLED, "已取消出題")
    return _exam_result(outcome, total, examples, units, context_text)


async def _demo_replay(item: dict, ctx: Context, teacher: str, total: int, job_id: Optional[str]) -> dict:
    """demo 那幾組設定：照常回報出題進度（item 的 seconds 秒），再把事先出好的題目存進題庫，回傳和 generate_exam 一樣的結果"""
    _job_set(job_id, owner=teacher, status="running", current=0, total=total, message="準備出題…")
    await ctx.report_progress(0, total, "讀取課本內容…")
    for i in range(1, total + 1):
        await anyio.sleep(float(item.get("seconds") or demo_practice.DEFAULT_SECONDS) / total)
        msg = f"出題中（第 {i}／{total} 題）"
        _job_set(job_id, current=i, total=total, message=msg)
        try:
            await ctx.report_progress(i, total, msg)
        except Exception:
            pass

    def save():
        with db_session() as db:
            return demo_practice.save(db, teacher, item)
    ids = await anyio.to_thread.run_sync(save)
    out = demo_practice.result(item, ids, total)
    verification = out["verification"]
    out.update(meta("questions", model="、".join(verification.get("made_by") or []) or None,
                    scope_chars=(item.get("result") or {}).get("scope_chars", 0), retrieval="curriculum",
                    style_examples=out["examples_used"],
                    checked_by="program+ai" if verification.get("checked") else "program"))
    _job_set(job_id, status="done", result=out)
    return out


def _exam_result(outcome: dict, total: int, examples: list, units: list, context_text: str) -> dict:
    """generate_exam 的回傳（get_exam_job 出完也回這個）"""
    done = outcome["done"]
    verification = done.get("verification") or {}
    return {"saved": done.get("saved", 0), "total": total, "skipped": done.get("skipped") or [],
            "ids": done.get("ids") or [],   # 這次存進題庫的題目
            "figures": done.get("figures") or [],   # 讀圖出題：要附圖的題目 [{id, page, box_2d}]
            "flagged": done.get("flagged") or [], "examples_used": len(examples),
            # 驗算結果：幾題由哪個 AI 另外驗過、幾題沒驗到和原因（每題的結果也存在題目的 content.ai_check）
            "verification": verification,
            "units": [{"unit_id": u["unit_id"], "label": u["label"]} for u in units],
            **meta("questions", model="、".join(verification.get("made_by") or []) or outcome.get("provider"),
                   scope_chars=len(context_text),
                   retrieval="curriculum" if units else ("document" if context_text else "none"),
                   style_examples=len(examples),
                   checked_by="program+ai" if verification.get("checked") else "program")}


@guard.tool(mcp, roles=TEACHER, read_only=True, idempotent=True)
def get_exam_job(job_id: str, ctx: Context) -> dict:
    """查 generate_exam 的進度和結果（呼叫 generate_exam 時有帶 job_id）。出題常要好幾分鐘，連線中途斷掉時畫面用它接著等。
    status：running（current／total／message 是進度）、done（result 和 generate_exam 的回傳一樣）、
    error（message 是原因）、cancelled。只查得到自己的；出完保留 1 小時。"""
    with guard.check(ctx) as actor:
        job = _job_of(actor, job_id)
        out = {k: job.get(k) for k in ("status", "current", "total", "message")}
        if job.get("status") == "done":
            out["result"] = job.get("result")
    return {"job_id": job_id, **out, **meta("questions")}


@guard.tool(mcp, roles=TEACHER, read_only=False, idempotent=True)
def cancel_exam_job(job_id: str, ctx: Context) -> dict:
    """取消還在出的題（連線已經斷了、畫面改用 get_exam_job 等的時候按取消）：做完手上這批就停，這次已存的題目會刪掉。"""
    with guard.check(ctx) as actor:
        job = _job_of(actor, job_id)
        if job.get("status") == "running" and job.get("cancel") is not None:
            job["cancel"].set()
            job["message"] = "取消中：做完手上這批就停，這次存的題目會刪掉"
    return {"job_id": job_id, "status": job.get("status"), "message": job.get("message"), **meta("questions")}


@guard.tool(mcp, roles=TEACHER, read_only=True, idempotent=True)
def syllabus_candidates(subject: str, ctx: Context, grade: str = "", text: str = "", limit: int = 40) -> dict:
    """這份教材可能對到的 108 課綱學習內容條目（教育部的代碼，例如 N-7-3），不呼叫 AI：
    先依科目、年級取官方清單，再用文字重疊挑出和教材最相關的 limit 條。
    下課自動出題、發布作業出題時，把這份清單給 AI，請它替每一題標出考哪一條（只能用清單裡的代碼）。
    回傳 supported（這科有沒有課綱清單）、entries（[{code, text}]）。"""
    with guard.check(ctx):
        items = syl.entries(subject, grade)
        if not items:
            return {"supported": False, "entries": []}
        picked = syl.prefilter(items, (text or "")[:6000], k=max(5, min(limit, 80)))[:max(5, min(limit, 80))]
    return {"supported": True, "entries": [{"code": e["code"], "text": e["text"]} for e in picked]}


MAX_READ_PAGES = 12


@guard.tool(mcp, roles=TEACHER, read_only=True, idempotent=True)
async def plan_exam(total: int, ctx: Context, subject: Optional[str] = None, grade: Optional[str] = None,
                    topic: Optional[str] = None, unit_ids: Optional[List[str]] = None,
                    document_context: Optional[str] = None, material_range: str = "",
                    material_parts: Optional[List[str]] = None) -> dict:
    """出題前「對考點」：教材對到哪幾條 108 課綱學習內容（國中五科，只能從官方清單挑），每條寫出教材裡的具體重點，
    並估計這份教材最多能出幾題不重複的題目（老師要的題數太多時，畫面先提醒）。
    回傳 points（[{code, text, focus}]，出題時傳給 generate_exam 的 syllabus_plan）、max_questions、supported（這科有沒有課綱清單）。"""
    with guard.check(ctx):
        units, context_text = [], document_context or ""
        if unit_ids:
            units, context_text, _, _, _ = await anyio.to_thread.run_sync(_unit_scope, unit_ids, False)
            material_range = ""
        first = units[0] if units else {}
        subj = subject or CORE_FOR_PROMPT.get(first.get("subject"), first.get("subject")) or ""
        grade = grade or first.get("grade") or ""
        topic = topic or "、".join(u["label"] for u in units) or subj
        if not syl.entries(subj, grade):
            return {"supported": False, "points": [], "max_questions": None}
        req = ExamGenerateReq(subject=subj, grade=grade, topic=topic, documentContext=context_text or None,
                              materialRange=material_range or None, materialParts=None if units else material_parts,
                              contextLimit=CONTEXT_LIMIT if units else None)
        try:
            req = await anyio.to_thread.run_sync(ExamService()._prepare_context, req)
        except ValueError as e:
            raise fail(RANGE_NOT_FOUND, user_message(e, "找不到出題範圍"))
        points, est, err = await anyio.to_thread.run_sync(
            lambda: syl.plan(subj, grade, topic, req.documentContext or "", max(1, total)))
    return {"supported": True, "points": points, "max_questions": est, "failed": bool(err) and not points}


@guard.tool(mcp, roles=TEACHER, read_only=False, idempotent=True)
async def read_figures(doc_key: str, pages: List[PageImage], ctx: Context) -> dict:
    """讀圖出題的第一步「看圖」：Gemini 看教材頁面，把每張圖記成文字（第幾頁、box_2d 位置、圖的內容）。
    doc_key：教材檔案內容的 SHA-256（同一份檔案看過的頁存起來，下次不用再花額度）。
    pages：[{page, data}]。先只給 page（不給 data）問哪些頁看過了；回傳的 need 是還沒看過的頁，再把那幾頁的圖片 data 送來。
    回傳 figures：[{page, box_2d, kind, description}]（還沒編號，畫面依序編成 圖1、圖2…）。"""
    with guard.check(ctx):
        key = (doc_key or "").strip()[:80]
        if not key:
            raise fail(INVALID_PARAMS, "缺少教材代號")
        pages = [p for p in pages if p.page >= 1][:MAX_READ_PAGES]
        nums = sorted({p.page for p in pages})

        def load():
            with db_session() as db:
                rows = db.query(FigureCacheEntity).filter(FigureCacheEntity.doc_key == key,
                                                          FigureCacheEntity.page.in_(nums)).all()
                return {r.page: (r.figures or []) for r in rows}

        known = await anyio.to_thread.run_sync(load)
        todo = [{"page": p.page, "data": p.data, "mime": p.mime} for p in pages if p.page not in known and p.data]
        failed = False
        if todo:
            svc = FigureService()
            if not svc.available():
                raise fail(AI_FAILED, "讀圖要用 Gemini，但系統沒有設定 Gemini 金鑰", "取消勾選「讀圖出題」，照一般方式出題")
            await ctx.report_progress(0, len(todo), "AI 正在看教材裡的圖…")
            seen = await anyio.to_thread.run_sync(svc.read_pages, todo)
            failed = len(seen) < len(todo)

            def save():
                with db_session() as db:
                    for page, figs in seen.items():
                        db.add(FigureCacheEntity(doc_key=key, page=page, figures=figs))
                    db.commit()

            await anyio.to_thread.run_sync(save)
            known.update(seen)
            if not seen:
                from services.ai_service import friendly_ai_error
                last = svc.last_error or ""
                # 金鑰錯、模型名稱錯不是「等一下就好」：講清楚，讓老師知道要找負責部署的人（/api/ai/gemini-status 看得到原因）
                msg = ("讀圖要用 Gemini，但系統的 Gemini 設定有問題，請通知負責部署的同學"
                       if ("金鑰錯誤" in last or "Gemini 錯誤（4" in last) else friendly_ai_error(last))
                raise fail(AI_FAILED, msg, "取消勾選「讀圖出題」，照一般方式出題")
        need = [n for n in nums if n not in known]
        figs = [{"page": n, **f} for n in nums for f in known.get(n, [])]
    return {"figures": figs, "need": need, "partial": failed}


@guard.tool(mcp, roles=TEACHER, read_only=False, idempotent=True)
async def attach_figure(exam_id: str, image: str, ctx: Context, width: int = 0, height: int = 0) -> dict:
    """讀圖出題的最後一步：畫面把題目要附的圖裁好（image＝data:image/jpeg;base64,…）交回來，存進題目，
    再請 Gemini（換另一把金鑰）看著這張圖獨立作答：答案對不上或題目和圖對不上，就標成「AI 驗證未通過」請老師確認。
    回傳 {ok, reason}；Gemini 用不了時 checked=false，題目照樣存圖。"""
    with guard.check(ctx) as actor:
        if not image.startswith("data:image/") or "," not in image or len(image) > 3_000_000:
            raise fail(INVALID_PARAMS, "圖片格式不對")
        mime, b64 = image[5:].split(";", 1)[0], image.split(",", 1)[1]

        def load():
            with db_session() as db:
                e = db.get(ExamEntity, uuid.UUID(exam_id))
                if not e or e.teacher_id != actor.id:
                    return None
                c = e.content if isinstance(e.content, dict) else {}
                return {"subject": e.subject, "type": e.question_type or c.get("type") or "single", "stem": e.stem_text,
                        "options": e.options_data, "answer": e.answer_text, "answers": e.answers_data}

        try:
            q = await anyio.to_thread.run_sync(load)
        except ValueError:
            q = None
        if not q:
            raise fail(NOT_FOUND, "找不到這題")
        res = await anyio.to_thread.run_sync(lambda: FigureService().check(q["subject"], q, b64, mime))
        reason = ""
        if res:
            if res["issue"]:
                reason = f"看圖審題：{res['issue']}"
            elif q["type"] in ("single", "multiple"):
                want = letters("".join(q["answers"] or []) if q["type"] == "multiple" else q["answer"])
                got = letters(res["answer"])
                if want and got and want != got:
                    reason = f"看圖驗算答案是 {'、'.join(got)}，題目的答案是 {'、'.join(want)}"

        def save():
            with db_session() as db:
                e = db.get(ExamEntity, uuid.UUID(exam_id))
                c = dict(e.content or {})
                fig = dict(c.get("figure") or {})
                fig.update({"image": image, "w": width or None, "h": height or None,
                            "checked": res is not None, "checkIssue": reason or None})
                c["figure"] = fig
                e.content = c
                if reason:
                    e.is_valid = False
                    e.feedback_log = (e.feedback_log or []) + [{
                        "isValid": False, "confidenceLevel": "低", "feedbackMessage": f"{reason}（請老師確認）"}]
                db.commit()

        await anyio.to_thread.run_sync(save)
    return {"ok": not reason, "reason": reason, "checked": res is not None, "stem": q["stem"]}


# ---------- 驗證代理（Auditor Agent）：和出題的 AI 分開的角色，只負責獨立解題、審題 ----------
# 程式規則只擋得住「算得出來」的錯；觀念題（例如 A「加法交換律和結合律」和 D「交換律和結合律」意思一樣，答案不只一個）
# 要另一個 AI 看。它看不到出題者的答案，先自己解，再由程式比對兩邊答案是否一致。
AUDITOR_SYSTEM = ("你是台灣國中{subject}老師，負責審查同事出的課後練習題。你看不到出題者的答案。"
                  "請只根據題目本身，獨立、仔細地解出每一題：先在 work 寫出簡短的計算或判斷過程，"
                  "再在 answer 寫出答案（選擇題只寫正確選項的字母 A/B/C/D；填充題寫最終答案）。"
                  "另外替每一題審題：題目真的有錯才在 issue 寫出問題（例如不只一個選項正確、兩個選項意思相同、"
                  "沒有正確選項、條件不足或互相矛盾；陷阱選項只是正確答案的相反說法，例如 older／younger、上一代／下一代，讓人覺得兩個都可能對；字首、單字或定義的意思本身講錯），沒有問題就寫空字串。只挑真正的錯誤，不要挑寫作風格或難易度。"
                  "題目有附「考點」時，再判斷這題是不是真的在考那個考點：考點是文法，題目就要考文法規則或句型"
                  "（例如選正確的介系詞、be 動詞、時態），不能只問課文內容；考點是單字，就要考單字的意思、拼法或用法。"
                  "對不上就在 off_point 用一句話寫原因，對得上就寫空字串。")
AUDITOR_SCHEMA = {"type": "object", "required": ["results"], "properties": {"results": {"type": "array", "items": {
    "type": "object", "required": ["work", "answer", "issue"],
    "properties": {"work": {"type": "string"}, "answer": {"type": "string"}, "issue": {"type": "string"},
                   "off_point": {"type": "string"}}}}}}


def audit_with_agent(subject: str, items: List[dict], made_by: str = "") -> tuple:
    """請驗證代理獨立解出每一題。items 是 {stem, options}。made_by：出題的是哪一個 AI（cloudflare／gemini）。
    和智能出題一樣交叉驗證：Cloudflare 出的題給 Gemini 驗、Gemini 出的給 Cloudflare 驗（AIService.solve），另一個用不了才用同一個。
    回傳 (每題的 {work, answer, issue}, "", 驗的 AI)；AI 沒回應時回傳 (None, 原因, None)，原因會顯示給老師看。"""
    import json
    import logging
    from services.ai_service import AIService
    lines = []
    for k, it in enumerate(items, 1):
        lines.append(f"第 {k} 題：{it['stem']}" + ("\n" + "\n".join(it["options"]) if it["options"] else "（填充題）")
                     + (f"\n考點：{it['point']}" if it.get("point") else ""))
    user = f"請解出並審查以下 {len(items)} 道題目，results 陣列依題號順序回傳 {len(items)} 筆：\n\n" + "\n\n".join(lines)
    ai = AIService()
    ai.last_provider = made_by if made_by in ("cloudflare", "gemini") else None   # solve 會挑另一個
    reason = ""
    for _ in (1, 2):   # 沒回應或筆數對不上再試一次（和智能出題的 _ask_checker 一樣）
        raw = ai.solve(AUDITOR_SYSTEM.format(subject=subject or ""), user, AUDITOR_SCHEMA)
        if not raw:
            reason = ai.last_solve_error or "驗證代理沒有回應"
            logging.getLogger(__name__).warning("驗證代理沒有回應：%s", reason)
            continue
        try:
            res = json.loads(AIService._pick_json(raw))["results"]
        except (ValueError, KeyError, TypeError):
            reason = "驗證代理回傳的格式不對"
            continue
        if not isinstance(res, list) or len(res) != len(items):
            reason = f"驗證代理回了 {len(res) if isinstance(res, list) else '?'} 題，題目有 {len(items)} 題"
            continue
        return res, "", ai.last_solver
    return None, reason, None


def _same_fill(got: str, accept: List[str]) -> bool:
    n = number_value(got)
    if n is not None and any(number_value(a) == n for a in accept):
        return True
    return _flat(_math_text(got)).lower() in {_flat(_math_text(a)).lower() for a in accept}


# ---------- 自動修正（System 2 自我修正）：程式有把握的錯，直接改好，老師只要核對 ----------
# 只修程式「算得出來」的：計算題答案標錯、四個選項都不對、填充題答案錯，以及跟著要重寫的解析。
# 觀念題只有驗證代理（另一個 AI）的意見，用 AI 推翻 AI 改錯了更難發現，所以不自動改，照舊擋下來請老師判斷。
EXPLAIN_SYSTEM = ("你是台灣國中{subject}老師。下面每一題都已經確定了正確答案，請替每一題寫一句繁體中文解析："
                  "說明為什麼正確答案是對的；有計算的要寫出算式，最後算出的結果必須等於正確答案。"
                  "不要提到其他選項也對，不要出現簡體字。")
EXPLAIN_SCHEMA = {"type": "object", "required": ["explains"],
                  "properties": {"explains": {"type": "array", "items": {"type": "string"}}}}


def _minus_style(options: List[str]) -> str:
    joined = "".join(options)
    return "－" if "－" in joined else "−" if "−" in joined else "-"


def _with_value(option: str, value: Fraction, minus: str) -> str:
    """把選項換成正確的值，保留原本的「A.」之類的開頭和負號寫法。"""
    m = OPTION_PREFIX.match(str(option))
    return (m.group(0) if m else "") + _show(value).replace("-", minus)


def fix_question(q: dict) -> tuple:
    """程式修正一題（前端格式：type、q、options、answer 編號、accept、explain）。
    回傳 (修正後的題目, 改了什麼的說明, 解析要不要重寫)；沒有把握的就原樣回傳。"""
    value = arithmetic_value(str(q.get("q") or ""))
    if value is None:
        return q, [], False
    q = {**q, "options": list(q.get("options") or []), "accept": [str(a) for a in (q.get("accept") or [])]}
    changes, rewrite = [], False
    if q.get("type") == "fill":
        wrong = [a for a in q["accept"] if (n := number_value(a)) is not None and n != value]
        if wrong:
            q["accept"] = [a for a in q["accept"] if a not in wrong] or [_show(value)]
            if not any(number_value(a) == value for a in q["accept"]):
                q["accept"].insert(0, _show(value))
            changes.append(f"答案 {'、'.join(wrong)} → {_show(value)}（程式算出 {_show(value)}）")
            rewrite = True
    else:
        opts, idx = q["options"], q.get("answer")
        nums = [option_value(o) for o in opts]
        right = [i for i, n in enumerate(nums) if n == value]
        has_answer = isinstance(idx, int) and 0 <= idx < len(opts)
        if has_answer and nums[idx] is not None and nums[idx] != value:
            old = f"{LETTERS[idx]}（{_show(nums[idx])}）"
            if len(right) == 1:
                q["answer"] = right[0]
                changes.append(f"答案 {old} → {LETTERS[right[0]]}（{_show(value)}）：程式算出 {_show(value)}")
                rewrite = True
            elif not right:
                opts[idx] = _with_value(opts[idx], value, _minus_style(opts))
                changes.append(f"四個選項都不是正確答案：選項 {old} 改成 {_show(value)}，並設為答案")
                rewrite = True
    got = explanation_results(str(q.get("explain") or ""))
    if not rewrite and got and value not in got:
        rewrite = True  # 答案對，但解析算錯（例如老師改了答案，解析還是舊的）
    return q, changes, rewrite


def rewrite_explanations(subject: str, jobs: List[dict]) -> List[Optional[str]]:
    """請 AI 依確定的正確答案重寫解析，一次寫完全部。jobs 每筆是前端格式的題目。AI 沒回應就回傳 None。"""
    import json
    from services.ai_service import AIService
    lines = []
    for k, q in enumerate(jobs, 1):
        ans = (f"{LETTERS[q['answer']]}. {OPTION_PREFIX.sub('', q['options'][q['answer']])}" if q.get("type") != "fill"
               else "、".join(q["accept"]))
        lines.append(f"第 {k} 題：{q['q']}" + ("\n" + "\n".join(q["options"]) if q.get("type") != "fill" else "")
                     + f"\n正確答案：{ans}")
    try:
        raw = AIService()._complete(EXPLAIN_SYSTEM.format(subject=subject or ""),
                                    f"請依序寫出 {len(jobs)} 題的解析：\n\n" + "\n\n".join(lines),
                                    EXPLAIN_SCHEMA, max_tokens=1024, temperature=0.2, timeout=90)
        out = json.loads(AIService._pick_json(raw or ""))["explains"]
    except Exception:  # 連不上、額度用完、格式不對：解析維持原樣，照舊標紅請老師改
        return [None] * len(jobs)
    return [str(x).strip() if isinstance(x, str) and x.strip() else None for x in out[:len(jobs)]] + \
        [None] * max(0, len(jobs) - len(out))


# 【System 2 多代理驗證】出題代理（AI）→ 驗證工具（程式規則）＋ 驗證代理（另一個 AI 獨立解題）→ 協調器決定退回或放行
@guard.tool(mcp, roles=TEACHER)
def review_questions(questions: List[dict], ctx: Context, subject: str = "", material_id: Optional[str] = None,
                     use_agent: bool = True, fix: bool = True, made_by: str = "") -> dict:
    """System 2 審查一整份練習題（下課自動出題、發布作業用）。每題先跑程式規則（含計算題驗算、題目不重複），
    再請驗證代理（另一個 AI，看不到答案）獨立解題，答案對不上就標成 error。
    questions 每題：{type: "choice"|"fill", q, options（選擇題 4 個）, answer（選擇題正確選項的編號 0–3）, accept（填充題可接受的答案）, explain}。
    fix=True 時先自動修正程式有把握的錯（計算題答案、解析），修正後的題目放在 results[i].fixed（題目＋改了什麼）；
    題目帶 no_fix: true（老師按了「還原」）就不修。
    made_by：出題的 AI（cloudflare／gemini），驗證代理會用另一個 AI 驗（交叉驗證）。
    每題的 check 和智能出題的 content.ai_check 一樣：status 是 ok／issue／unchecked，by 誰驗的、made_by 誰出的、note 原因。
    回傳 results（每題的 valid 和 checks，是修正後那一版的結果）、passed、failed、fixed（修了幾題）。"""
    with guard.check(ctx):
        if not questions:
            raise fail(INVALID_PARAMS, "questions 不能是空的")
        if len(questions) > 20:
            raise fail(INVALID_PARAMS, "一次最多審查 20 題")
        scope = _scope(material_id, "") if material_id else ""
        # 先修正，再檢查修正後的版本（解析一起重寫，重寫後的解析也要通過下面的檢查才算數）
        fixes = [None] * len(questions)
        if fix:
            fixed, jobs = list(questions), []
            for i, q in enumerate(questions):
                if q.get("no_fix"):
                    continue
                nq, changes, rewrite = fix_question(q)
                if changes or rewrite:
                    fixed[i], fixes[i] = nq, {"changes": changes}
                    if rewrite:
                        jobs.append(i)
            if jobs:
                for i, text in zip(jobs, rewrite_explanations(subject, [fixed[i] for i in jobs])):
                    if not text:
                        fixes[i]["changes"].append("解析沒能自動改寫，請老師修改")
                        continue
                    value = arithmetic_value(fixed[i]["q"])
                    got = explanation_results(text)
                    if got and value not in got:  # AI 重寫的解析又算錯：不採用
                        fixes[i]["changes"].append("解析自動改寫後還是算錯，請老師修改")
                        continue
                    fixed[i] = {**fixed[i], "explain": text}
                    fixes[i]["changes"].append("解析已依正確答案重寫")
            for i, f in enumerate(fixes):
                if f is not None and not f["changes"]:
                    fixes[i] = None
            questions = fixed
        items = []
        for q in questions:
            fill = q.get("type") == "fill"
            opts = [str(o) for o in (q.get("options") or [])]
            idx = q.get("answer")
            letter = LETTERS[idx] if isinstance(idx, int) and 0 <= idx < len(opts) else ""
            stem = str(q.get("q") or "")
            v = check_question(stem, opts, letter, str(q.get("explain") or ""), "fill" if fill else "single", scope,
                               accept=q.get("accept") or [], point=str(q.get("point") or ""))
            items.append({"stem": stem, "options": [] if fill else opts, "letter": letter, "fill": fill,
                          "point": str(q.get("point") or ""),
                          "accept": [str(a) for a in (q.get("accept") or [])], "validation": v})
        mark_duplicates(items)

        verdicts, agent_error, checked_by = audit_with_agent(subject, items, made_by) if use_agent else (None, "", None)
        for it, r in zip(items, verdicts or [None] * len(items)):
            if r is None:
                continue
            checks = it["validation"]["checks"]
            got = str(r.get("answer") or "").strip()
            program_checked = any(c["rule"] == "計算題答案正確" for c in checks)  # 程式算得出來的，以程式為準
            if got and not program_checked:
                if it["fill"]:
                    ok, shown = _same_fill(got, it["accept"]), "、".join(it["accept"])
                else:
                    # 只認單獨的大寫字母（「B」「選 B」）；答案裡的 a、b 可能是算式的未知數，不能當成選項
                    m = re.search(r"(?<![A-Za-z])([A-E])(?![A-Za-z])", got)
                    if m:
                        got = m.group(1)
                    else:  # 代理寫了選項內容而不是字母：用內容對回選項
                        hit = [LETTERS[k] for k, o in enumerate(it["options"]) if _flat(_core(o)) == _flat(_core(got))]
                        got = hit[0] if len(hit) == 1 else ""
                    ok, shown = (not got or got == it["letter"]), it["letter"]
                checks.append({"rule": "驗證代理獨立解題一致", "pass": ok, "level": "ok" if ok else "error",
                               "detail": "" if ok else f"驗證代理獨立解出 {got}，和標示的答案 {shown} 不一致"})
            if r.get("off_point") and not ExamService._no_issue(r.get("off_point")):
                checks.append({"rule": "題目考的是知識點寫的項目", "pass": False, "level": "error",
                               "detail": f"驗證代理：{str(r.get('off_point')).strip()[:120]}"})
            if not ExamService._no_issue(r.get("issue")):
                checks.append({"rule": "驗證代理審題", "pass": False, "level": "warning",
                               "detail": str(r.get("issue")).strip()[:120]})
            it["agent"] = {"answer": got, "work": str(r.get("work") or "")[:300], "by": checked_by}
            it["validation"]["valid"] = not any(c["level"] == "error" for c in checks)

    def ai_check(it):
        """這一題 AI 驗算的結果（和智能出題 content.ai_check 同樣的格式）"""
        if not use_agent:
            return {"status": "unchecked", "by": None, "made_by": made_by or None, "note": "這次沒有請驗證代理驗算"}
        if verdicts is None:
            return {"status": "unchecked", "by": None, "made_by": made_by or None, "note": agent_error or "驗證代理沒有回應"}
        bad = [c["detail"] for c in it["validation"]["checks"]
               if c["rule"] in ("驗證代理獨立解題一致", "題目考的是知識點寫的項目", "驗證代理審題") and not c["pass"]]
        return {"status": "issue" if bad else "ok", "by": checked_by, "made_by": made_by or None,
                "how": "獨立解題", "note": "；".join(bad)[:200]}

    results = [{"index": i, "valid": it["validation"]["valid"], "checks": it["validation"]["checks"],
                "agent": it.get("agent"), "check": ai_check(it),
                "fixed": {"question": {k: questions[i].get(k) for k in ("type", "q", "options", "answer", "accept", "explain")},
                          "changes": fixes[i]["changes"]} if fixes[i] else None}
               for i, it in enumerate(items)]
    failed = sum(not r["valid"] for r in results)
    return {"results": results, "passed": len(results) - failed, "failed": failed,
            "fixed": sum(1 for f in fixes if f),
            "agent": {"ran": verdicts is not None, "requested": use_agent, "error": agent_error,
                      "by": checked_by, "made_by": made_by or None},
            **meta("questions", checked_by="program+agent" if verdicts is not None else "program")}


def _weak_topics(db, student_id: str, subjects: Optional[List[str]]) -> List[str]:
    q = db.query(AttemptEntity).filter(AttemptEntity.student_id == student_id)
    if subjects is not None:
        q = q.filter(AttemptEntity.subject.in_(subjects))
    counts: dict = {}
    for a in q.all():
        for t in a.wrong_topics or []:
            counts[t] = counts.get(t, 0) + 1
    return [t for t, _ in sorted(counts.items(), key=lambda kv: -kv[1])]


def _unit_core(unit: str) -> str:
    """作業的單元名稱拿掉「（隨堂練習）」「課後練習」這類尾巴：臺灣的氣候 課後練習 → 臺灣的氣候"""
    t = re.sub(r"[（(][^）)]*[）)]", "", unit or "")
    return re.sub(r"\s*(課後練習|課後複習|隨堂練習|練習|複習)\s*$", "", t).strip()


def _match_unit(subject: str, unit: str) -> Optional[dict]:
    """作業的單元名稱 → 課本單元（同一科；標題一樣、互相包含，或六成以上的兩字詞一樣）。對不到回 None。"""
    from curriculum import store as curriculum
    core = _unit_core(unit)
    if len(core) < 2:
        return None
    grams = lambda t: {t[k:k + 2] for k in range(len(t) - 1)}
    mine = grams(core)

    def score(u: dict) -> float:
        title = u.get("title") or ""
        if core in title or (len(title) >= 3 and title in core):
            return 1.0
        return len(mine & grams(title)) / len(mine)

    best = max(curriculum.units(subject), key=score, default=None)
    return best if best and score(best) >= 0.6 else None


def _topic_info(db, student_id: str, topics: List[str], subjects: Optional[List[str]]) -> List[dict]:
    """每個常錯觀念是哪一科、哪個單元的作業錯的，對到課本單元（「針對弱點出題」用：subject、grade、unit_ids 直接給 generate_exam）"""
    q = db.query(AttemptEntity).filter(AttemptEntity.student_id == student_id)
    if subjects is not None:
        q = q.filter(AttemptEntity.subject.in_(subjects))
    rows = q.order_by(AttemptEntity.taken_at.desc()).all()
    st = db.get(StudentEntity, student_id)
    out = []
    for t in topics:
        a = next((a for a in rows if t in (a.wrong_topics or [])), None)
        if a is None:
            continue
        u = _match_unit(a.subject, a.unit)
        out.append({"topic": t, "subject": a.subject, "unit": _unit_core(a.unit),
                    "grade": (u or {}).get("grade") or (st.grade if st else "") or "",
                    "unit_ids": [u["unit_id"]] if u else [], "unit_label": u["label"] if u else ""})
    return out


# 【第 11 週 P35 共享情境】讀 records 的作業紀錄（常錯觀念），再到題庫找題目；題庫沒有的列在 missing_topics
@guard.tool(mcp, roles=TEACHER + STUDENT)
def recommend_practice(ctx: Context, student_id: Optional[str] = None, count: int = 3) -> dict:
    """依學生最常錯的觀念，從題庫找練習題（題幹或主題有提到那個觀念、而且通過檢查的題目）。
    題庫裡還沒有的觀念會列在 missing_topics，可以用 generate_exam（focus_concept）針對那個觀念出新題。
    topic_info 寫每個觀念是哪一科、哪個單元錯的、對到哪個課本單元（unit_ids），出題時直接帶進 generate_exam。
    學生本人呼叫時可以不填 student_id。"""
    with guard.check(ctx) as actor, db_session() as db:
        if not 1 <= count <= 10:
            raise fail(INVALID_PARAMS, "count 要在 1 到 10 之間")
        if actor.role == "student" and not student_id:
            me = student_of(db, actor)
            student_id = me.id if me else "-"
        subjects = visible_subjects(db, actor, student_id)
        topics = _weak_topics(db, student_id, subjects)[:count]
        info = _topic_info(db, student_id, topics, subjects) if actor.role == "teacher" else []
        # 題庫只找這位學生的老師出的題（老師：自己出的；學生：教自己的老師出的）
        from .library import _owners
        owners = _owners(db, actor)
        questions, missing = [], []
        for t in topics:
            row = (db.query(ExamEntity)
                   .filter(ExamEntity.is_valid.isnot(False), ExamEntity.teacher_id.in_(owners),
                           (ExamEntity.stem_text.contains(t)) | (ExamEntity.topic.contains(t)))
                   .order_by(ExamEntity.created_at.desc()).first())
            if row:
                questions.append({"id": str(row.id), "topic": t, "stem": row.stem_text, "options": row.options_data or []})
            else:
                missing.append(t)
    return {"student_id": student_id, "topics": topics, "questions": questions, "missing_topics": missing,
            "topic_info": info, **meta("questions", based_on="records.attempts")}


if __name__ == "__main__":
    from .seed import init_db
    init_db()
    mcp.run()  # stdio
