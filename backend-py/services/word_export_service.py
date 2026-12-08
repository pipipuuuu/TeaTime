# ======================================================================
# 檔案：backend-py/services/word_export_service.py
# 這是什麼：把題目排成 Word 考卷（python-docx）：紙張、字型、題號樣式、作答區。
# ======================================================================
import re
import base64
from io import BytesIO
from typing import List

from docx import Document
from docx.shared import Pt, Mm, RGBColor
from docx.enum.text import WD_ALIGN_PARAGRAPH
from docx.oxml.ns import qn
from docx.oxml import OxmlElement

from schemas import WordExportReq, ExportSettings, ExportQuestion

TYPE_ORDER = ["single", "multiple", "fill", "calculation", "short"]
TYPE_NAMES = ["單選題", "多選題", "填充題", "計算題", "簡答題"]
CN_NUMS = ["一", "二", "三", "四", "五", "六", "七", "八", "九", "十"]

FONT_MAP = {
    "KaiTi": "標楷體", "楷": "標楷體",
    "SimSun": "新細明體", "明體": "新細明體",
    "Serif": "標楷體", "serif": "標楷體",
    "Sans": "微軟正黑體", "sans": "微軟正黑體",
}


def _cjk_font(css_font: str) -> str:
    for k, v in FONT_MAP.items():
        if k in css_font:
            return v
    return "標楷體"


def _font_size(s: str) -> float:
    try:
        return float(s.replace("pt", "").strip())
    except Exception:
        return 12.0


def _format_num(style: str, n: int) -> str:
    cn = ["一", "二", "三", "四", "五", "六", "七", "八", "九", "十",
          "十一", "十二", "十三", "十四", "十五", "十六", "十七", "十八", "十九", "二十"]
    if style == "一、":
        return (cn[n - 1] if n <= len(cn) else str(n)) + "、"
    if style == "(1)":
        return f"({n})"
    return f"{n}."


def _format_opt_label(style: str, idx: int) -> str:
    letter = chr(ord("A") + idx)
    circles = ["①", "②", "③", "④", "⑤", "⑥", "⑦", "⑧"]
    if style == "A)":
        return letter + ")"
    if style == "(A)":
        return f"({letter})"
    if style == "①":
        return circles[min(idx, 7)]
    return letter + "."


def _strip_opt_prefix(opt: str) -> str:
    return re.sub(r"^[①②③④⑤⑥⑦⑧]\s*|^\([A-Z]\)\s*|^[A-Z][.)、]\s*", "", opt or "").strip()


def _set_run_font(run, cjk_font: str, pt_size: float, bold: bool = False):
    run.bold = bold
    run.font.size = Pt(pt_size)
    run.font.name = "Arial"
    run._element.rPr.rFonts.set(qn("w:eastAsia"), cjk_font)
    run._element.rPr.rFonts.set(qn("w:hAnsi"), cjk_font)
    run._element.rPr.rFonts.set(qn("w:cs"), cjk_font)


def _add_left_border(para, hex_color: str = "8299A8"):
    pPr = para._p.get_or_add_pPr()
    pBdr = OxmlElement("w:pBdr")
    left = OxmlElement("w:left")
    left.set(qn("w:val"), "single")
    left.set(qn("w:sz"), "12")
    left.set(qn("w:space"), "4")
    left.set(qn("w:color"), hex_color)
    pBdr.append(left)
    pPr.append(pBdr)


class WordExportService:

    def export(self, req: WordExportReq) -> bytes:
        s = req.settings
        questions = req.questions or []
        cjk = _cjk_font(s.font)
        pt = _font_size(s.fontSize)

        doc = Document()
        self._setup_page(doc, s)
        self._add_header(doc, s, cjk, pt)
        if not s.showAnswerKey:
            self._add_student_fields(doc, s, cjk)
        self._add_questions(doc, s, questions, cjk, pt)

        buf = BytesIO()
        doc.save(buf)
        return buf.getvalue()

    # ── 頁面設定 ──────────────────────────────────────────────────────────────

    def _setup_page(self, doc: Document, s: ExportSettings):
        section = doc.sections[0]
        section.top_margin = Mm(s.marginTop)
        section.bottom_margin = Mm(s.marginBottom)
        section.left_margin = Mm(s.marginLeft)
        section.right_margin = Mm(s.marginRight)
        if s.orientation == "landscape":
            section.page_width, section.page_height = section.page_height, section.page_width

    # ── 頁首 ─────────────────────────────────────────────────────────────────

    def _add_header(self, doc: Document, s: ExportSettings, cjk: str, pt: float):
        if s.schoolName:
            p = doc.add_paragraph()
            p.alignment = WD_ALIGN_PARAGRAPH.CENTER
            r = p.add_run(s.schoolName)
            _set_run_font(r, cjk, 14, False)

        p = doc.add_paragraph()
        p.alignment = WD_ALIGN_PARAGRAPH.CENTER
        r = p.add_run(s.examTitle or "測驗題目卷")
        _set_run_font(r, cjk, 16, True)

        meta = []
        if s.subject:
            meta.append(f"科目：{s.subject}")
        if s.grade:
            meta.append(f"年級：{s.grade}")
        if s.date:
            meta.append(f"日期：{s.date}")
        if meta:
            p = doc.add_paragraph()
            p.alignment = WD_ALIGN_PARAGRAPH.CENTER
            r = p.add_run("　　".join(meta))
            _set_run_font(r, cjk, 10, False)

    # ── 作答欄位 ─────────────────────────────────────────────────────────────

    def _add_student_fields(self, doc: Document, s: ExportSettings, cjk: str):
        fields = []
        if s.showClassName:
            fields.append("班級：＿＿＿＿")
        if s.showSeatNo:
            fields.append("座號：＿＿")
        if s.showStudentName:
            fields.append("姓名：＿＿＿＿＿＿")
        if s.showTotalScore:
            fields.append("總分：＿＿＿＿")
        if fields:
            p = doc.add_paragraph()
            r = p.add_run("　　".join(fields))
            _set_run_font(r, cjk, 10, False)

    # ── 題目 ─────────────────────────────────────────────────────────────────

    def _add_questions(self, doc: Document, s: ExportSettings, questions: List[ExportQuestion], cjk: str, pt: float):
        if not questions:
            p = doc.add_paragraph()
            _set_run_font(p.add_run("（請從題庫選擇題目）"), cjk, pt, False)
            return

        display_num = max(1, s.questionStartNumber)

        if not s.autoSections:
            title = s.sectionTitle or "第一部分"
            if s.showPoints and s.pointsPerQuestion > 0:
                title += f"（每題 {s.pointsPerQuestion} 分）"
            p = doc.add_paragraph()
            _set_run_font(p.add_run(title), cjk, pt, True)
            for i, q in enumerate(questions):
                self._add_question_item(doc, s, q, cjk, pt, display_num, i > 0)
                display_num += 1
        else:
            # 按題型分組
            groups: list = []
            g_types: list = []
            prev_type = None
            for q in questions:
                qt = q.type or "single"
                if qt != prev_type:
                    groups.append([])
                    g_types.append(qt)
                    prev_type = qt
                groups[-1].append(q)

            first_item = True
            for g_idx, (grp, g_type) in enumerate(zip(groups, g_types)):
                try:
                    # 大題編號照「出現的順序」（只有選擇和填充就是一、二），和畫面預覽一樣；以前照題型固定編號，填充一定是三
                    cn = CN_NUMS[g_idx] if g_idx < len(CN_NUMS) else str(g_idx + 1)
                    name = TYPE_NAMES[TYPE_ORDER.index(g_type)]
                except ValueError:
                    cn = str(g_idx + 1)
                    name = g_type

                title = f"{cn}、{name}"
                if s.showPoints and s.pointsPerQuestion > 0:
                    title += f"（每題 {s.pointsPerQuestion} 分）"
                p = doc.add_paragraph()
                _set_run_font(p.add_run(title), cjk, pt, True)

                for q in grp:
                    self._add_question_item(doc, s, q, cjk, pt, display_num, not first_item)
                    display_num += 1
                    first_item = False

    def _add_question_item(
        self, doc: Document, s: ExportSettings, q: ExportQuestion,
        cjk: str, pt: float, num: int, add_spacing: bool
    ):
        num_str = _format_num(s.numberingStyle, num)
        stem_text = f"{num_str} {q.stem or ''}"

        p = doc.add_paragraph()
        if add_spacing:
            p.paragraph_format.space_before = Pt(s.questionSpacingPt)
        r = p.add_run(stem_text)
        _set_run_font(r, cjk, pt, False)
        if q.figure:
            p.paragraph_format.keep_with_next = True   # 題目和附圖不要被換頁拆開

        # 讀圖出題的附圖：放在題幹下面、選項上面。和段考卷一樣限制在 6.5 × 4.5 公分內，等比例縮放
        if q.figure:
            try:
                raw = base64.b64decode(q.figure.split(",", 1)[-1])
                fp = doc.add_paragraph()
                fp.paragraph_format.left_indent = Mm(s.optionIndentMm)
                fp.paragraph_format.keep_with_next = bool(q.options)   # 圖和第一個選項放同一頁
                shape = fp.add_run().add_picture(BytesIO(raw))
                w, h = shape.width, shape.height
                ratio = min(Mm(65) / w, Mm(45) / h, 1)
                shape.width, shape.height = int(w * ratio), int(h * ratio)
            except Exception:
                pass   # 圖壞了就不放，題目照常匯出

        # 選項
        if q.options:
            cols = max(1, s.optionColumns)
            if cols == 1:
                for i, opt in enumerate(q.options):
                    label = _format_opt_label(s.optionStyle, i)
                    text = _strip_opt_prefix(opt)
                    op = doc.add_paragraph()
                    op.paragraph_format.left_indent = Mm(s.optionIndentMm)
                    _set_run_font(op.add_run(f"{label} {text}"), cjk, pt, False)
            else:
                # 多欄：簡化為 tab 分隔同一段落
                for row_start in range(0, len(q.options), cols):
                    row_opts = q.options[row_start : row_start + cols]
                    line = "    ".join(
                        f"{_format_opt_label(s.optionStyle, row_start + j)} {_strip_opt_prefix(o)}"
                        for j, o in enumerate(row_opts)
                    )
                    op = doc.add_paragraph()
                    op.paragraph_format.left_indent = Mm(s.optionIndentMm)
                    _set_run_font(op.add_run(line), cjk, pt, False)

        # 答案 / 解析（教師版）
        if s.showAnswerKey:
            self._add_inline_answer(doc, q, s, cjk, pt)
        else:
            q_type = q.type or "single"
            ans_lines = s.openQuestionLines if s.openQuestionLines > 0 else 4
            if q_type in ("calculation", "short") and ans_lines > 0:
                for _ in range(ans_lines):
                    lp = doc.add_paragraph()
                    _set_run_font(lp.add_run("　"), cjk, pt * 0.9, False)

    def _add_inline_answer(self, doc: Document, q: ExportQuestion, s: ExportSettings, cjk: str, pt: float):
        q_type = q.type or "single"

        # 答案行
        ans_line = None
        if q_type == "multiple":
            if q.answers:
                ans_line = "答案：" + "、".join(q.answers)
            elif q.answer:
                ans_line = "答案：" + q.answer
        elif q_type == "fill":
            if q.answers:
                ans_line = "答案：" + "；".join(q.answers)
            elif q.answer:
                ans_line = "答案：" + q.answer
        elif q_type == "short":
            pass
        else:
            if q.answer:
                ans_line = "答案：" + q.answer

        if ans_line:
            p = doc.add_paragraph()
            _add_left_border(p, "9CB39E")
            r = p.add_run("    " + ans_line)
            _set_run_font(r, cjk, pt, True)
            r.font.color.rgb = RGBColor(0x2D, 0x6A, 0x4F)

        if q_type == "short" and q.modelAnswer:
            p = doc.add_paragraph()
            _add_left_border(p, "9CB39E")
            r = p.add_run(f"    參考答案：{q.modelAnswer}")
            _set_run_font(r, cjk, pt * 0.92, False)
            r.font.color.rgb = RGBColor(0x2D, 0x6A, 0x4F)

        if q_type == "short" and q.scoringPoints:
            pts_text = "　".join(f"{i+1}. {p}" for i, p in enumerate(q.scoringPoints))
            p = doc.add_paragraph()
            _add_left_border(p, "9CB39E")
            r = p.add_run(f"    評分要點：{pts_text}")
            _set_run_font(r, cjk, pt * 0.88, False)
            r.font.color.rgb = RGBColor(0x55, 0x55, 0x55)

        if q_type == "calculation" and q.solutionSteps:
            p = doc.add_paragraph()
            _add_left_border(p, "D4EDDA")
            r = p.add_run("    解題步驟：")
            _set_run_font(r, cjk, pt * 0.88, True)
            r.font.color.rgb = RGBColor(0x2D, 0x6A, 0x4F)
            for line in q.solutionSteps.split("\n"):
                if not line.strip():
                    continue
                sp = doc.add_paragraph()
                _add_left_border(sp, "D4EDDA")
                sr = sp.add_run(f"    {line}")
                _set_run_font(sr, cjk, pt * 0.88, False)
                sr.font.color.rgb = RGBColor(0x33, 0x33, 0x33)

        if q.explanation:
            p = doc.add_paragraph()
            _add_left_border(p, "E8E8E8")
            r = p.add_run(f"    解析：{q.explanation}")
            _set_run_font(r, cjk, pt * 0.88, False)
            r.font.color.rgb = RGBColor(0x44, 0x44, 0x44)
