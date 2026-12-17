# ======================================================================
# 檔案：backend-py/services/validation_service.py
# 這是什麼：System 1 原本就有的「結構檢查」：AI 回傳的 JSON 格式對不對、答案是不是 A–D。
#          更進一步的內容檢查（答案唯一、解析一致、在教材範圍內）在 mcp_servers/questions.py。
# ======================================================================
import json
import re
from difflib import SequenceMatcher
from typing import Dict
from dataclasses import dataclass

VALID_SINGLE = {"A", "B", "C", "D"}
VALID_OPTION_LETTERS = {"A", "B", "C", "D", "E"}


def _flat_stem(text: str) -> str:
    return re.sub(r"\s", "", text or "").replace("－", "-").replace("＋", "+")


def similar_stem(a: str, b: str) -> bool:
    """兩個題幹是不是在考同一件事：文字相似度夠高，或算式裡的數字完全一樣（換句話問同一題）。
    出題存題庫前（exam_service）和 questions MCP 的重複題檢查都用這一條。"""
    fa, fb = re.sub(r"[\W_]", "", _flat_stem(a)), re.sub(r"[\W_]", "", _flat_stem(b))
    if not fa or not fb:
        return False
    # 數字都一樣（數學換句話問同一題）。填空編號 (1)(2)、①、第 3 課這類不是題目裡的數字，先拿掉，
    # 不然兩題國文填充只要都有 (1)(2) 就會被當成重複。
    na, nb = _signed_numbers(a), _signed_numbers(b)
    if len(na) >= 2 and len(nb) >= 2:
        # 兩題都是算式：只看數字。計算題的題幹格式都一樣（「計算 (…) + (…) 的值」），
        # 只比文字相似度會把 (−7)+15 和 (−23)−18 當成重複（實測一整份計算題只剩第 1 題沒被擋）
        return sorted(na) == sorted(nb)
    return SequenceMatcher(None, fa, fb).ratio() >= 0.75


def _signed_numbers(text: str) -> list:
    """題目裡的數字（帶正負號）：(−3)+(−2) → ['-3', '-2']"""
    t = _strip_labels(text).replace("−", "-")
    return re.findall(r"(?:(?<=\()-)?\d+(?:\.\d+)?", t)


def copied_from(text: str, source: str, min_chars: int = 15) -> bool:
    """text 是不是大段照抄 source（命題範例用）：兩段長短差很多時 similar_stem 的比例會偏低，
    所以改看「較短那段」有多少字依序對得上；至少 min_chars 字、85% 以上對得上就算照抄（只換幾個字也算）。"""
    fa, fb = re.sub(r"[\W_]", "", _flat_stem(text)), re.sub(r"[\W_]", "", _flat_stem(source))
    short = min(len(fa), len(fb))
    if short < min_chars:
        return False
    matched = sum(b.size for b in SequenceMatcher(None, fa, fb, autojunk=False).get_matching_blocks())
    return matched / short >= 0.85


# 【System 2】題目能不能單獨作答（Verification Log：教師版考卷第 1 題只有「此糖水溶液中的溶質有多少公克？」，
# 條件只寫在解析裡；出版社試卷約 9% 的題目要看圖或表，AI 學了也寫「如附圖」，可是考卷不能附圖）
# 要看圖或表才能作答：「如附圖」「下表」「由圖可知」「圖（一）」「示意圖」。「地圖」「代表」「表示」這類一般用字不算
_REF_HEAD = r"(?:如|見|下|上|右|左|附|參考|根據|依據|由|從|在|於|觀察|看|讀)\s*(?:附)?\s*"
IMAGE_REF = re.compile(_REF_HEAD + r"圖(?![示達現明情演格式面揚彰率決書])"
                       r"|示意圖|(?<!地)圖\s*[(（]\s*[一二三四五六七八九十\d]{1,2}\s*[)）]")
TABLE_REF = re.compile(_REF_HEAD + r"表(?![示達現明情演格式現面揚彰率決])|(?<![代發儀外時年課報手])表\s*[(（]\s*[一二三四五\d]\s*[)）]")
# 針對弱點出題實測（等高線判讀、氣候圖判讀）：AI 照課本寫「圖1-3-20中…」「圖中甲、乙、丙、丁…」「根據表格資料…」，
# 上面兩條都沒抓到。課本式的圖號、句首的「圖中」一律算要看圖；「表格」沒附文字表格才算
FIGURE_NO = re.compile(r"(?<![地])圖\s*\d{1,2}(?:\s*[-－–]\s*\d{1,3}){0,2}(?![\d年月日])|(?:^|[，。；：、！？\s（(])圖(?:中|上|內)")
TABLE_WORD = re.compile(r"表格(?:中|內|裡|上|資料|所示|的資料|數據)|(?:根據|依據|由|從|如|見|參考|觀察)\s*(?:下|上|右|左|附)?\s*表格")
# 文字表格（「時間(分)｜溫度(°C)」）：題目自己附了數據，寫「下表」不算缺資料。自然、社會的題組提示詞就是這樣要求的
def _has_text_table(t: str) -> bool:
    """一行裡有兩個以上的「｜」，或有兩行以上用「｜」分欄。"""
    rows = [line for line in t.splitlines() if re.search(r"[｜|]", line)]
    return len(rows) >= 2 or any(len(re.findall(r"[｜|]", line)) >= 2 for line in rows)
# 沒交代情境就開始問：「此糖水…」「該物質…」「承上題…」「當他連續敲打…」。題組的小題有共用題材，不算
DANGLING_START = re.compile(r"^\s*(?:承上|承前|續上|上述|前述|此(?!外)|該|這(?!是)|那|當?(?:他|她|它))")
# 指著一篇沒附上的文章：「根據上文」「本篇」。題幹本身夠長（自己附了短文）就不算
PASSAGE_REF = re.compile(r"上文|前文|這篇|此篇|本篇|(?<!課)本文|根據文章|依據文章|文章中")


def needs_figure(text: str) -> bool:
    """題目（或題組題材）要看圖、表才能作答：提到圖一律算（考卷不能附圖）；提到表但沒有附文字表格才算。"""
    t = text or ""
    return bool(IMAGE_REF.search(t) or FIGURE_NO.search(t)
                or ((TABLE_REF.search(t) or TABLE_WORD.search(t)) and not _has_text_table(t)))


def missing_context(stem: str, context: str = "") -> bool:
    """沒有題組題材時，題幹沒頭沒尾：開頭是「此、該、承上…」，或指著沒附上的文章。"""
    if (context or "").strip():
        return False
    s = (stem or "").strip()
    return bool(DANGLING_START.match(s) or (len(s) < 80 and PASSAGE_REF.search(s)))


# 【System 2】題組的答案直接寫在題材裡（實測：社會題組把課本重點濃縮成題材「荷蘭人…建立熱蘭遮城作為統治中心」，
# 小題再問「荷蘭人建立的統治中心稱為什麼？」，學生照抄題材就答得出來；驗算只看答案對不對，所以沒擋到）
_ASK_WORDS = re.compile(r"下列|何者|哪一|哪個|哪些|哪|什麼|甚麼|為何|何|請問|根據|依據|題材|資料|文中|稱為|叫做|是|的|了|呢")
_CJK = re.compile(r"[\u3400-\u9fff]")


def answer_in_context(stem: str, answer: str, context: str) -> str:
    """題組小題的正確答案是不是題材裡原本就寫明的：回傳題材裡洩漏答案的那句話（給 AI 看哪裡要改），沒有回傳空字串。
    算洩漏的兩種：
    ‧ 題材裡有一句話同時寫了正確答案、和題幹問的字詞（題幹的兩字詞有 4 個以上、或一半以上在那句話裡）。
      答案是「日本和歐洲」這種好幾樣東西的，每一樣都在同一句就算（題材寫「日本與歐洲」也抓得到）
    ‧ 正確答案是 8 字以上的一整句，和題材一字不差（「下列敘述何者正確」的正解直接抄題材）
    答案是純數字（數學要算出來）、英文題目（閱讀測驗、克漏字）不檢查。"""
    flat = lambda t: re.sub(r"[\W_]", "", t or "")
    ans = flat(answer)
    if len(ans) < 2 or re.fullmatch(r"[\d.]+", ans) or not _CJK.search(stem or ""):
        return ""
    sentences = [s for s in re.split(r"[。！？!?；;\n]", context or "") if s.strip()]
    if len(ans) >= 8 and ans in flat(context):
        return next((s.strip() for s in sentences if ans in flat(s)), ans)
    parts = [flat(p) for p in re.split(r"[和與及跟、,，/／]", answer or "")]
    if len(parts) < 2 or any(len(p) < 2 for p in parts):   # 「共和國」「和平」不拆
        parts = [ans]
    words = "".join(_CJK.findall(_ASK_WORDS.sub("", stem)))
    grams = {words[i:i + 2] for i in range(len(words) - 1)}
    if len(grams) < 4:
        return ""
    for s in sentences:
        f = flat(s)
        if all(p in f for p in parts):
            hit = sum(g in f for g in grams)
            if hit >= 4 or (hit >= 3 and hit / len(grams) >= 0.5):
                return s.strip()
    return ""


_QUESTION = re.compile(r"何|哪|誰|是否|嗎|多少|幾|為什麼|甚麼|什麼|怎麼|如何|下列|選出|[？?（(]\s*[）)]|_{2,}|＿")


def answer_in_stem(q_type: str, stem: str, options, answer_text: str, answers) -> str:
    """一般題目（不是題組）的題幹自己把答案說出來了：回傳洩漏答案的那一段，沒有回空字串。程式判斷，不花 AI 額度。
    ‧ 單選：正確選項的內容出現在題幹的敘述句裡（不是問句），而且錯的選項一個都沒出現
      （「甲地、乙地」這種選項全是題幹提到的東西，不算；只有正解被寫出來才算）。
    ‧ 填充：答案在題幹裡已經寫了（空格以外的地方）。
    答案是純數字（數學要算）、不含中文（英文題目）、只有一個字的不檢查。"""
    flat = lambda t: re.sub(r"[\W_]", "", t or "")
    if not _CJK.search(stem or ""):
        return ""
    said = [c for c in re.split(r"[，,。；;：:！!\n]", stem or "") if c.strip() and not _QUESTION.search(c)]
    usable = lambda a: len(a) >= 2 and _CJK.search(a) and not re.fullmatch(r"[\d.]+", a)
    if q_type == "fill":
        whole = flat(re.sub(r"[（(]\s*[）)]|_{2,}|＿+", "", stem or ""))
        for a in answers or ([answer_text] if answer_text else []):
            a = flat(str(a))
            if usable(a) and a in whole:
                return a
        return ""
    if q_type != "single" or not options or not answer_text:
        return ""
    m = re.search(r"[A-H]", str(answer_text).upper())
    k = "ABCDEFGH".index(m.group(0)) if m else -1
    if not 0 <= k < len(options):
        return ""
    cores = [flat(re.sub(r"^\s*[\(（]?[A-Ha-h][\)）.、．]\s*", "", str(o))) for o in options]
    right = cores[k]
    if not usable(right):
        return ""
    for c in said:
        f = flat(c)
        if right in f and not any(len(w) >= 2 and w in flat("".join(said)) for j, w in enumerate(cores) if j != k):
            return c.strip()
    return ""


def _strip_labels(text: str) -> str:
    t = _flat_stem(text)
    t = re.sub(r"[（(]\s*\d{1,2}\s*[)）]", "", t)          # (1) （2）
    t = re.sub(r"第\s*\d+\s*[課題章節回冊]", "", t)          # 第3課、第 2 題
    return re.sub(r"(?<![\d.])\d{1,2}\s*[.、](?!\d)", "", t)  # 1. 2、 這種小題編號


@dataclass
class ValidationResult:
    is_valid: bool
    confidence_level: str
    feedback_message: str


def _extract_json(text: str) -> str:
    if not text:
        return "{}"
    clean = re.sub(r"(?s)```(?:json)?\s*", "", text).strip()
    start = clean.find("{")
    end = clean.rfind("}")
    if start != -1 and end != -1 and end > start:
        return clean[start : end + 1]
    return clean


def _fail(msg: str) -> ValidationResult:
    return ValidationResult(is_valid=False, confidence_level="Needs Human Review", feedback_message=msg)


def _ok_or_warning(node: Dict) -> ValidationResult:
    has_exp = bool(node.get("explanation", "").strip())
    if not has_exp:
        return ValidationResult(is_valid=True, confidence_level="Needs Human Review", feedback_message="題目結構正確，但缺少解析說明，建議補充。")
    return ValidationResult(is_valid=True, confidence_level="High Confidence", feedback_message="題目結構完整。")


class ValidationPipelineService:

    def run_pipeline(self, generated: str, q_type: str) -> ValidationResult:
        if not generated or not generated.strip():
            return _fail("AI 未回傳任何內容")
        try:
            node = json.loads(_extract_json(generated))
        except Exception as e:
            return _fail(f"AI 回傳內容無法解析為 JSON：{e}")

        if not isinstance(node, dict):   # 付費 AI 偶爾只回一個字母（「B」）：不是題目
            return _fail("AI 回的不是題目")
        node = {k: ([x for x in v if x is not None] if isinstance(v, list) else v)
                for k, v in node.items() if v is not None}   # 欄位、選項寫 null 當作沒寫
        if not str(node.get("stem") or "").strip():
            return _fail("缺少題幹（stem）欄位")

        validators = {
            "multiple": self._validate_multiple,
            "fill": self._validate_fill,
            "calculation": self._validate_calculation,
            "short": self._validate_short,
        }
        return validators.get(q_type, self._validate_single)(node)

    def _validate_single(self, node: Dict) -> ValidationResult:
        opts = node.get("options", [])
        if not isinstance(opts, list) or len(opts) != 4:
            return _fail("單選題 options 須為恰好 4 個元素的陣列")
        if any(not str(o).strip() for o in opts):
            return _fail("選項內容不能為空")
        answer = str(node.get("answer", "")).strip().upper()
        if answer not in VALID_SINGLE:
            return _fail(f"單選題 answer 必須是 A/B/C/D，目前值：{answer}")
        return _ok_or_warning(node)

    def _validate_multiple(self, node: Dict) -> ValidationResult:
        opts = node.get("options", [])
        if not isinstance(opts, list) or not (4 <= len(opts) <= 5):
            return _fail("多選題 options 須為 4 或 5 個元素的陣列")
        if any(not str(o).strip() for o in opts):
            return _fail("選項內容不能為空")
        answers = node.get("answers", [])
        if not isinstance(answers, list) or not (2 <= len(answers) <= 4):
            return _fail("多選題 answers 須為 2–4 個字母的陣列")
        for a in answers:
            if str(a).strip().upper() not in VALID_OPTION_LETTERS:
                return _fail(f"多選題答案字母無效：{a}")
        return _ok_or_warning(node)

    def _validate_fill(self, node: Dict) -> ValidationResult:
        stem = node.get("stem", "")
        blank_count = stem.count("___")
        if blank_count == 0:
            return _fail("填充題 stem 中未找到 ___ 填空符號")
        answers = node.get("answers", [])
        if not isinstance(answers, list) or len(answers) == 0:
            return _fail("填充題 answers 不能為空")
        if len(answers) != blank_count:
            return _fail(f"填充題 answers 數量（{len(answers)}）與 stem 中填空數（{blank_count}）不符")
        return _ok_or_warning(node)

    def _validate_calculation(self, node: Dict) -> ValidationResult:
        if not node.get("solution_steps", "").strip():
            return _fail("計算題缺少 solution_steps 欄位")
        if not node.get("answer", "").strip():
            return _fail("計算題缺少 answer 欄位")
        return _ok_or_warning(node)

    def _validate_short(self, node: Dict) -> ValidationResult:
        if not node.get("model_answer", "").strip():
            return _fail("簡答題缺少 model_answer 欄位")
        pts = node.get("scoring_points", [])
        if not isinstance(pts, list) or len(pts) == 0:
            return _fail("簡答題 scoring_points 不能為空")
        return _ok_or_warning(node)
