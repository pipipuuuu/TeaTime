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

        if not node.get("stem", "").strip():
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
