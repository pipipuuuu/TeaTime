# ======================================================================
# 檔案：backend-py/services/math_check.py
# 這是什麼：【System 2】數學科智能出題的「程式驗算」。只在科目是數學時由 exam_service._verify 呼叫，其他科目不會用到。
#   12/17 本機實測（1-1、1-2、3-2 共 16 題，全部顯示「AI 驗算通過」）抓到的問題：
#     1. 3(x－2)－5(2x＋1)＝14 的解是 －25/7，四個選項都不對，Gemini 標 A；驗算的 Llama 只能回答字母，也回答 A → 通過
#        → 一元一次方程式、純數字算式由程式自己算，和答案對不上就重出（不靠 AI）
#     2. 解析寫「重新檢查題目…為了符合選項…若題目改為…」：出題的 AI 自己都算不出選項裡的答案
#        → 解析出現這種自我修正的話就重出
#     3. 「－ 3 4 x＝12」：課本 PDF 轉成文字時分數變成上下兩行，AI 照抄 → 分數寫壞了就重出（並在出題規則要求寫成 3/4）
#     4. 「5x－8＝2x＋7…化簡後可得 3x＝15，則 x＝___」：題幹已經寫出化簡後的式子，等於把答案說出來 → 重出
#   每個檢查都是「確定有錯才擋」：看不懂的題目（含其他未知數、應用問題、文字敘述）一律不判斷，交給 AI 驗算。
# ======================================================================
import ast
import re
import unicodedata
from fractions import Fraction
from typing import List, Optional, Tuple

OPTION_PREFIX = re.compile(r"^\s*[\(（]?\s*[A-Ea-e]\s*[\)）.．、:：]?\s*")

# 給老師看的原因都以這個開頭（重出時也會告訴 AI 上一題為什麼不合格）
MARK = "程式驗算："


def is_math(subject: Optional[str]) -> bool:
    return "數學" in (subject or "")


def _text(t) -> str:
    """全形轉半形、各種負號和乘除號統一，方便程式算"""
    t = unicodedata.normalize("NFKC", str(t or ""))
    for a, b in (("−", "-"), ("–", "-"), ("—", "-"), ("×", "*"), ("÷", "/"), ("[", "("), ("]", ")"),
                 ("{", "("), ("}", ")"), ("｜", "|")):
        t = t.replace(a, b)
    return re.sub(r"(\d+)\s*又\s*(\d+)\s*/\s*(\d+)", r"(\1+\2/\3)", t)   # 帶分數 2又1/4 → (2+1/4)


# ---------------- 只算四則運算（用分數算，沒有小數誤差） ----------------

def _eval(node, env: Optional[dict] = None) -> Fraction:
    if isinstance(node, ast.Expression):
        return _eval(node.body, env)
    if isinstance(node, ast.Constant) and isinstance(node.value, (int, float)) and not isinstance(node.value, bool):
        return Fraction(str(node.value))
    if isinstance(node, ast.Name) and env is not None and node.id in env:
        return env[node.id]
    if isinstance(node, ast.UnaryOp) and isinstance(node.op, (ast.UAdd, ast.USub)):
        v = _eval(node.operand, env)
        return v if isinstance(node.op, ast.UAdd) else -v
    if (isinstance(node, ast.Call) and isinstance(node.func, ast.Name) and node.func.id == "abs"
            and len(node.args) == 1 and not node.keywords):
        return abs(_eval(node.args[0], env))
    if isinstance(node, ast.BinOp) and isinstance(node.op, (ast.Add, ast.Sub, ast.Mult, ast.Div)):
        a, b = _eval(node.left, env), _eval(node.right, env)
        if isinstance(node.op, ast.Add):
            return a + b
        if isinstance(node.op, ast.Sub):
            return a - b
        if isinstance(node.op, ast.Mult):
            return a * b
        return a / b
    raise ValueError("不是單純的四則運算")


def _calc(expr: str, env: Optional[dict] = None) -> Optional[Fraction]:
    try:
        return _eval(ast.parse(expr, mode="eval"), env)
    except (SyntaxError, ValueError, ZeroDivisionError, TypeError, RecursionError):
        return None


def _implicit(expr: str) -> str:
    """3x → 3*x、2(x+1) → 2*(x+1)、(x-2)(x+1) → (x-2)*(x+1)、|x| → abs(x)"""
    e = re.sub(r"\|([^|]+)\|", r"abs(\1)", expr)
    e = re.sub(r"\s+", "", e)
    e = re.sub(r"(?<=[\d)a-zA-Z])(?=\()", "*", e).replace("abs*(", "abs(")
    e = re.sub(r"(?<=[\d)])(?=[a-zA-Z])", "*", e)
    e = re.sub(r"(?<=\))(?=\d)", "*", e)
    return e


def _show(v: Fraction) -> str:
    return str(v.numerator) if v.denominator == 1 else f"{v.numerator}/{v.denominator}"


def number_value(text) -> Optional[Fraction]:
    """答案或選項是不是一個數（-5、2.5、3/4、x=3、-3 分），是就回傳數值"""
    t = _text(OPTION_PREFIX.sub("", str(text or ""))).replace(" ", "")
    t = re.sub(r"^[A-Za-z]=", "", t)
    t = re.sub(r"(個單位長|單位長|公分|公尺|平方公分|元|分|度|°|歲|人|個)$", "", t)
    if not re.fullmatch(r"[-+]?\d+(\.\d+)?(/\d+)?", t):
        return None
    try:
        return Fraction(t)
    except (ValueError, ZeroDivisionError):
        return None


def option_value(text) -> Optional[Fraction]:
    """選項的數值：數字，或純數字算式（－(3＋2)）。不是就回傳 None"""
    n = number_value(text)
    if n is not None:
        return n
    t = _text(OPTION_PREFIX.sub("", str(text or ""))).strip()
    t = re.sub(r"\|([^|]+)\|", r"abs(\1)", t)
    if not re.search(r"\d", t) or not re.fullmatch(r"(abs|[\d.\s+\-*/()])+", t):
        return None
    return _calc(t)


# ---------------- 一元一次方程式 ----------------

_SIDE = r"[\dA-Za-z.\s+\-*/()|]+"
_EQ = re.compile(rf"({_SIDE})=({_SIDE})")


def _equations(stem: str) -> List[Tuple[str, str]]:
    """題幹裡的等式（左邊、右邊），已經去掉前後空白"""
    out = []
    for m in _EQ.finditer(_text(stem)):
        left, right = m.group(1).strip(), m.group(2).strip()
        if left and right and re.search(r"[\dA-Za-z]", left) and re.search(r"[\dA-Za-z]", right):
            out.append((left, right))
    return out


def _letters(t: str) -> set:
    return set(re.findall(r"(?<![A-Za-z])[A-Za-z](?![A-Za-z])", t.replace("abs", "")))


def _solve_linear(left: str, right: str, v: str) -> Optional[Fraction]:
    """解一元一次方程式（只有 v 一個未知數）。不是一次式、無解、無限多解都回 None"""
    L, R = _implicit(left), _implicit(right)
    f = lambda x: (lambda a, b: None if a is None or b is None else a - b)(_calc(L, {v: x}), _calc(R, {v: x}))
    f0, f1, f2 = f(Fraction(0)), f(Fraction(1)), f(Fraction(2))
    if None in (f0, f1, f2):
        return None
    slope = f1 - f0
    if slope == 0 or f2 - f1 != slope:   # 沒有未知數、或不是一次式（x² 之類）
        return None
    return -f0 / slope


def _simplified(left: str, right: str, v: str) -> bool:
    """3x＝15、x＝5 這種化簡完的樣子"""
    one = lambda s: re.fullmatch(rf"[-+]?\d*(\.\d+)?\*?{v}", _implicit(s)) is not None
    num = lambda s: number_value(s) is not None
    return (one(left) and num(right)) or (one(right) and num(left))


def _asks(stem: str, v: str) -> bool:
    """題目問的是不是這個未知數的值（或方程式的解）"""
    t = _text(stem)
    return bool(re.search(rf"(則|求)\s*{v}\s*(之值|的值|值|=|為)", t)
                or re.search(rf"解(為|是)\s*{v}?\s*=?\s*(_{{2,}}|何|多少)", t)
                or re.search(r"的解(為何|是多少|是什麼|為\s*_{2,})", t)
                or re.search(rf"(?<![A-Za-z]){v}\s*=\s*_{{2,}}", t)
                or re.search(rf"(?<![A-Za-z]){v}\s*(之值|的值)\s*(為何|是多少|為\s*_{{2,}})", t))


def equation_answer(stem: str) -> Optional[Tuple[str, Fraction, bool]]:
    """題目問一元一次方程式的解時，程式解出來的答案：(問的未知數, 解, 題幹是否已經寫出化簡後的式子)。
    題幹裡有其他未知數（2x＋a＝11）、好幾個方程式解不一樣、或看不出在問解，就回 None（不判斷）"""
    eqs = _equations(stem)
    if not eqs:
        return None
    alias = {}   # 「的解為 x＝a」：問的是 a，a 就是 x 的解
    main = []
    for left, right in eqs:
        ls, rs = _letters(left), _letters(right)
        if re.fullmatch(r"[A-Za-z]", left) and re.fullmatch(r"[A-Za-z]", right):
            alias[right] = left
            continue
        letters = ls | rs
        if len(letters) != 1:
            return None   # 有兩個以上的未知數（含參數 a、b），或根本沒有未知數：不判斷
        main.append((left, right, next(iter(letters))))
    if not main:
        return None
    var = {v for *_, v in main}
    if len(var) != 1:
        return None
    v = var.pop()
    nontrivial = [(l, r) for l, r, _ in main if not (_simplified(l, r, v) and len(main) > 1)]
    sols = {_solve_linear(l, r, v) for l, r in nontrivial or [(l, r) for l, r, _ in main]}
    if None in sols or len(sols) != 1:
        return None
    asked = next((a for a, x in alias.items() if x == v), v)
    if not _asks(stem, asked):
        return None
    given_hint = len(main) > 1 and any(_simplified(l, r, v) for l, r, _ in main)
    return asked, sols.pop(), given_hint


# ---------------- 純數字算式（「計算 (－6)＋(－3) 的值」） ----------------

_ASKS_VALUE = re.compile(r"計算|求|的值|等於|結果|多少")
_RUN = re.compile(r"[\d.\s+\-*/()|]+")


def arithmetic_answer(stem: str) -> Optional[Fraction]:
    """題幹裡唯一的純數字算式的值；有未知數、好幾個算式、或沒在問值就回 None"""
    t = _text(stem)
    if not _ASKS_VALUE.search(t) or re.search(r"(?<![A-Za-z])[A-Za-z](?![A-Za-z])", t):
        return None
    found, others = [], []
    for m in _RUN.finditer(t):
        expr = m.group().strip()
        bare = re.sub(r"[\s()]", "", expr)
        if (len(re.findall(r"\d+(?:\.\d+)?", expr)) < 2 or re.fullmatch(r"[-+]?\d+(/\d+)?", bare)
                or not re.search(r"[\d)|]\s*[-+*/]\s*[(|]*\s*[-+]?\s*\d", expr)):
            if re.search(r"\d", expr):
                others.append(expr)   # 算式以外還有別的數字（5/6 的分母加上 18…）：是文字題，不判斷
            continue
        if expr.count("|") % 2:
            return None
        v = _calc(_implicit(expr))
        if v is not None:
            found.append(v)
    return found[0] if len(found) == 1 and not others else None


# ---------------- 文字檢查 ----------------

# 解析在改題目：出題的 AI 自己算不出選項裡的答案（12/17 實測：「重新檢查題目…為了符合選項中的整數設計…若題目改為…」）
SELF_FIX = re.compile(r"重新(檢查|推導|驗算題目|設計)|若(原題|題目|題目數據)?改為|題目(應|應該|數據應)(改|為)|為了(符合|配合)選項"
                      r"|正確的題目|原題(有誤|錯誤|數據)|題目(有誤|數據有誤|可能有誤)|依原題重新|假設題目"
                      r"|等等[，,]|再次計算|調整題目|另一個設計|使答案落在選項|確保選項有正解")


def self_fix(explanation: str) -> Optional[str]:
    m = SELF_FIX.search(explanation or "")
    return f"{MARK}解析裡出題的 AI 在改題目（「{m.group(0)}」），代表題目和答案對不上" if m else None


# 分數寫壞了：「－ 3 4 x」「12÷(－ 3 4 )」（課本 PDF 轉文字時，分子分母變成兩個分開的數字）
_BROKEN_FRACTION = re.compile(r"(?<![\d.,/])\d{1,3} \d{1,3}(?![\d.,/])")


def broken_fraction(*texts) -> Optional[str]:
    for raw in texts:
        t = _text(raw)
        for m in _BROKEN_FRACTION.finditer(t):
            before = t[:m.start()].rstrip()[-1:]
            after = t[m.end():].lstrip()[:1]
            if (before and before in "-+*/=(") or (after and (after.isascii() and after.isalpha() or after in "()")):
                return f"{MARK}分數寫壞了（「{m.group(0)}」），要寫成 3/4 這種寫法"
    return None


# ---------------- 對答案 ----------------

def _given_values(q_type: str, opts, given) -> Tuple[Optional[Fraction], Optional[str]]:
    """出題者標的答案的數值，和給老師看的寫法"""
    if q_type == "single":
        m = re.search(r"[A-D]", unicodedata.normalize("NFKC", str(given or "")).upper())
        if not m or not opts:
            return None, None
        k = "ABCD".index(m.group())
        if k >= len(opts):
            return None, None
        return option_value(opts[k]), m.group()
    if q_type in ("fill", "calculation"):
        first = given[0] if isinstance(given, list) and given else given
        if isinstance(given, list) and len(given) != 1:
            return None, None   # 好幾個填空：不判斷
        v = number_value(first)
        if v is None and q_type == "calculation":
            nums = re.findall(r"(?<![\d.])-?\d+(?:\.\d+)?(?:/\d+)?", _text(first))
            v = Fraction(nums[-1]) if len(nums) == 1 else None
        return v, str(first)
    return None, None


def _compare(q_type: str, opts, given, want: Fraction, what: str) -> Optional[str]:
    got, shown = _given_values(q_type, opts, given)
    if got is None or got == want:
        return None
    if q_type == "single":
        vals = [option_value(o) for o in opts or []]
        if want not in vals:
            return f"{MARK}{what}，四個選項都不對（題目標 {shown}）"
        return f"{MARK}{what}，應該選 {'ABCD'[vals.index(want)]}，題目卻標 {shown}"
    return f"{MARK}{what}，題目給的答案是 {shown}"


def check(q_type: str, stem: str, options, given, explanation: str = "") -> Optional[str]:
    """一題數學題的程式驗算。確定有錯才回傳原因（給老師看、也告訴 AI 重出），看不懂或沒問題都回 None"""
    opts = [str(o) for o in (options or [])]
    why = self_fix(explanation) or broken_fraction(stem, *opts)
    if why:
        return why
    eq = equation_answer(stem)
    if eq:
        v, sol, hint = eq
        if hint:
            return f"{MARK}題幹已經寫出化簡後的式子，等於把答案說出來了"
        return _compare(q_type, opts, given, sol, f"程式解方程式得 {v}＝{_show(sol)}")
    val = arithmetic_answer(stem)
    if val is not None:
        return _compare(q_type, opts, given, val, f"程式算出這個算式等於 {_show(val)}")
    return None


# 出題規則（只加在數學科的出題提示詞）
PROMPT_RULE = ("【數學格式】分數一律寫成 3/4、－3/4、(2x＋1)/3 這種一行的寫法（帶分數寫成 1又2/3），不要把分子分母拆成兩個數字；"
               "教材文字裡的分數可能因為排版變成「3 4」，請依上下文還原成 3/4 再使用。"
               "選擇題一定要先自己算出正確答案，再把它放進選項；算出來的答案不在選項裡就整題重寫，"
               "不可以在解析裡改題目、寫「重新檢查」「若題目改為」。題幹不可以先寫出化簡後的式子（例如「化簡後可得 3x＝15」）。\n")
