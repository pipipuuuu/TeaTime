# ======================================================================
# 檔案：backend-py/services/word_export_service.py
# 這是什麼：把題目排成 Word 考卷（python-docx）：紙張、字型、題號樣式、作答區。
#   換頁規則和網頁預覽一樣：同一題的段落設「與下段同頁」＋「段落不分頁」，整題不會被拆到兩頁；大題標題跟著第一題走。
#   紙張（A4／B4…）、雙欄、頁碼、頁底備註、教師版答案放最後，都照前端的設定。
# ======================================================================
import re
import base64
from io import BytesIO
from typing import List, Optional

from docx import Document
from docx.shared import Pt, Mm, RGBColor
from docx.enum.text import WD_ALIGN_PARAGRAPH, WD_BREAK
from docx.enum.section import WD_ORIENT, WD_SECTION
from docx.oxml.ns import qn
from docx.oxml import OxmlElement

from schemas import WordExportReq, ExportSettings, ExportQuestion

TYPE_ORDER = ["single", "multiple", "fill", "calculation", "short"]
TYPE_NAMES = ["單選題", "多選題", "填充題", "計算題", "簡答題"]
CN_NUMS = ["一", "二", "三", "四", "五", "六", "七", "八", "九", "十"]
SECTION_NAMES = {**dict(zip(TYPE_ORDER, TYPE_NAMES)), "group": "題組"}

# 紙張大小（直向的寬、高 mm），和前端 examLayoutCore.js 的 PAPER_SIZES 一樣
PAPER_MM = {"a4": (210, 297), "b4": (257, 364), "a3": (297, 420), "b5": (176, 250), "us-letter": (215.9, 279.4)}
COLUMN_GAP_MM = 8

FONT_MAP = {
    "Noto Serif": "新細明體", "Noto Sans": "微軟正黑體",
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


def _format_num(style: str, n: int, q_type: str = "single") -> str:
    cn = ["一", "二", "三", "四", "五", "六", "七", "八", "九", "十",
          "十一", "十二", "十三", "十四", "十五", "十六", "十七", "十八", "十九", "二十"]
    if style == "一、":
        return (cn[n - 1] if n <= len(cn) else str(n)) + "、"
    if style == "(1)":
        return f"({n})"
    if style == "（）1.":   # 選擇題前面留答案括號，其他題型照「1.」
        return f"（\u3000\u3000）{n}." if q_type in ("single", "multiple") else f"{n}."
    return f"{n}."


def _opt_columns(cols: int, options: List[str], line_chars: float) -> int:
    """選項一行排幾個（0 = 自動：短的四個、中等兩個、長的一個），和前端 resolveOptionColumns 一樣"""
    n = len(options or [])
    if not n:
        return 1
    if cols:
        return min(cols, n)
    def length(o):
        return sum(0.55 if 0x20 <= ord(ch) <= 0x7e else 1 for ch in _strip_opt_prefix(o)) + 3
    longest = max(length(o) for o in options)
    if n >= 4 and longest * 4 <= line_chars:
        return 4
    if longest * 2 <= line_chars:
        return 2
    return 1


def _answer_of(q: ExportQuestion) -> str:
    q_type = q.type or "single"
    lst = q.answers or ([q.answer] if q.answer else [])
    if q_type == "short":
        return q.modelAnswer or "；".join(lst)
    if q_type == "calculation":
        return q.answer or ""
    return ("；" if q_type == "fill" else "、").join(lst)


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
    return re.sub(r"^[①②③④⑤⑥⑦⑧]\s*|^[(（][A-Za-z][)）]\s*|^[A-Za-z][.)、]\s*", "", opt or "").strip()


def _section_key(q: ExportQuestion) -> str:
    """題目在考卷上屬於哪個大題：題組的小題一律放「題組」大題（和前端 sectionKey 一樣），其他照題型。
    自然科前端會給 section（智能出題設定的大題名稱），照那個分（和前端 scienceSections 一樣）。"""
    if q.section:
        return "sec:" + q.section
    return "group" if q.groupId else (q.type or "single")


def _split_table(text: str) -> Optional[list]:
    """自然科題材裡用「｜」分欄的數據（兩行以上連在一起）拆成表格（和前端 splitDataTable 一樣）。
    回傳 [str 或 [[欄, ...], ...]]；沒有表格回傳 None"""
    parts, buf, rows = [], [], []

    def flush_text():
        if "".join(buf).strip():
            parts.append("\n".join(buf).strip())
        buf.clear()

    def flush_rows():
        if len(rows) >= 2:
            flush_text()
            parts.append([list(r) for r in rows])
        else:
            buf.extend("｜".join(r) for r in rows)
        rows.clear()

    for line in (text or "").split("\n"):
        cells = re.split(r"[｜|]", line)
        if len(cells) >= 2:
            rows.append([c.strip() for c in cells])
        else:
            flush_rows()
            buf.append(line)
    flush_rows()
    flush_text()
    return parts if any(isinstance(p, list) for p in parts) else None


def _group_intro(items: List[ExportQuestion], i: int, num: int) -> Optional[str]:
    """items[i] 是一組題組的第一個小題時，回傳印在它前面的題材，照出版社段考卷的寫法：
    「小胖準備了大鼓及蠟燭進行實驗……請回答第 3～4 題：」。不是第一個小題就回傳 None（和前端 groupIntroAt 一樣）。"""
    q = items[i]
    if not q.groupId or not (q.groupContext or "").strip():
        return None
    if i > 0 and items[i - 1].groupId == q.groupId:
        return None
    n = 1
    while i + n < len(items) and items[i + n].groupId == q.groupId:
        n += 1
    rng = f"第 {num}～{num + n - 1} 題" if n > 1 else f"第 {num} 題"
    context = re.sub(r"[，,。]?\s*請?(?:依據?[^，。]{0,8})?回答下列[^。：:]{0,6}[：:。]?\s*$", "", q.groupContext.strip())
    if q.science and re.search(r"[｜|]", context.split("\n")[-1]):   # 自然科題材最後一行是數據表：「請回答…」另起一行
        return f"{context}\n請回答{rng}："
    end = "" if re.search(r"[。！？!?」）)]$", context) else "。"
    return f"{context}{end}請回答{rng}："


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
        self._setup_page(doc, s, cjk, pt)
        self._add_header(doc, s, cjk, pt)
        if not s.showAnswerKey:
            self._add_student_fields(doc, s, cjk)
        if s.twoColumnLayout:
            # 頁首橫跨整頁，題目分左右兩欄：從這裡開一個「接續」的新節，設成兩欄
            sec = doc.add_section(WD_SECTION.CONTINUOUS)
            cols = sec._sectPr.find(qn("w:cols"))
            if cols is None:
                cols = OxmlElement("w:cols")
                sec._sectPr.append(cols)
            cols.set(qn("w:num"), "2")
            cols.set(qn("w:space"), str(int(COLUMN_GAP_MM * 56.7)))   # 1 mm ≈ 56.7 twips
            cols.set(qn("w:sep"), "1")   # 兩欄中間畫一條線
        self._add_questions(doc, s, questions, cjk, pt)
        if s.showAnswerKey and s.answerKeyPosition == "end":
            self._add_answer_table(doc, s, questions, cjk, pt)

        buf = BytesIO()
        doc.save(buf)
        return buf.getvalue()

    # ── 頁面設定 ──────────────────────────────────────────────────────────────

    def _setup_page(self, doc: Document, s: ExportSettings, cjk: str, pt: float):
        section = doc.sections[0]
        w, h = PAPER_MM.get(s.paper, PAPER_MM["a4"])   # python-docx 預設是 Letter，一定要照設定改
        if s.orientation == "landscape":
            w, h = h, w
            section.orientation = WD_ORIENT.LANDSCAPE
        section.page_width, section.page_height = Mm(w), Mm(h)
        section.top_margin = Mm(s.marginTop)
        section.bottom_margin = Mm(s.marginBottom)
        section.left_margin = Mm(s.marginLeft)
        section.right_margin = Mm(s.marginRight)
        section.footer_distance = Mm(max(4, s.marginBottom * 0.4))
        # 內文的行距、段落間距（和預覽一樣：題目之間的距離另外加）
        normal = doc.styles["Normal"].paragraph_format
        try:
            normal.line_spacing = float(s.lineSpacing)
        except ValueError:
            normal.line_spacing = 1.5
        normal.space_before = Pt(0)
        normal.space_after = Pt(0)
        self._add_footer(section, s, cjk)

    # ── 頁尾：備註、頁碼 ─────────────────────────────────────────────────────

    def _add_footer(self, section, s: ExportSettings, cjk: str):
        if not (s.showPageNumber or s.footerNote):
            return
        p = section.footer.paragraphs[0]
        align = {"left": WD_ALIGN_PARAGRAPH.LEFT, "right": WD_ALIGN_PARAGRAPH.RIGHT}.get(s.pageNumberAlign, WD_ALIGN_PARAGRAPH.CENTER)
        p.alignment = align if s.showPageNumber else WD_ALIGN_PARAGRAPH.LEFT

        def text(t):
            r = p.add_run(t)
            _set_run_font(r, cjk, 9, False)
            r.font.color.rgb = RGBColor(0x88, 0x88, 0x88)

        def field(code):   # Word 的欄位：PAGE（第幾頁）、NUMPAGES（共幾頁）
            r = p.add_run()
            _set_run_font(r, cjk, 9, False)
            r.font.color.rgb = RGBColor(0x88, 0x88, 0x88)
            for kind, val in (("begin", None), ("instr", code), ("separate", None), ("end", None)):
                if kind == "instr":
                    el = OxmlElement("w:instrText")
                    el.set(qn("xml:space"), "preserve")
                    el.text = f" {val} "
                else:
                    el = OxmlElement("w:fldChar")
                    el.set(qn("w:fldCharType"), kind)
                r._r.append(el)

        if s.footerNote:
            text(s.footerNote + ("　　" if s.showPageNumber else ""))
        if s.showPageNumber:
            text("第 ")
            field("PAGE")
            text(" 頁／共 ")
            field("NUMPAGES")
            text(" 頁")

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
        if s.showAnswerKey:
            r = p.add_run("（教師版）")
            _set_run_font(r, cjk, 11, False)
            r.font.color.rgb = RGBColor(0x5E, 0x8A, 0x62)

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
            title = (s.sectionTitle or "").strip()   # 沒填就不印（和預覽一樣）
            if title:
                p = doc.add_paragraph()
                p.paragraph_format.keep_with_next = True
                _set_run_font(p.add_run(title), cjk, pt, True)
            for i, q in enumerate(questions):
                self._add_question_item(doc, s, q, cjk, pt, display_num, i > 0,
                                        _group_intro(questions, i, display_num))
                display_num += 1
        else:
            # 按題型分大題（前端已經排好順序）；題組的小題自己一個「題組」大題
            groups: list = []
            g_types: list = []
            prev_type = None
            for q in questions:
                qt = _section_key(q)
                if qt != prev_type:
                    groups.append([])
                    g_types.append(qt)
                    prev_type = qt
                groups[-1].append(q)

            first_item = True
            for g_idx, (grp, g_type) in enumerate(zip(groups, g_types)):
                # 大題編號照出現順序（一、二、三…），和畫面上的預覽一樣
                cn = CN_NUMS[g_idx] if g_idx < len(CN_NUMS) else str(g_idx + 1)
                name = re.sub(r"^[一二三四五六七八九十]+[、．.]\s*", "", g_type[4:]) if g_type.startswith("sec:") \
                    else SECTION_NAMES.get(g_type, g_type)

                title = f"{cn}、{name}"
                pts = (s.pointsPerType or {}).get(grp[0].type or "single", s.pointsPerQuestion)
                if s.showPoints and pts:
                    title += f"（每題 {pts} 分）"
                p = doc.add_paragraph()
                if g_idx > 0:
                    p.paragraph_format.space_before = Pt(12)
                p.paragraph_format.space_after = Pt(4)
                p.paragraph_format.keep_with_next = True   # 大題標題一定和第一題放同一頁
                _set_run_font(p.add_run(title), cjk, pt, True)

                for i, q in enumerate(grp):
                    self._add_question_item(doc, s, q, cjk, pt, display_num, not first_item,
                                            _group_intro(grp, i, display_num))
                    display_num += 1
                    first_item = False

    def _add_question_item(
        self, doc: Document, s: ExportSettings, q: ExportQuestion,
        cjk: str, pt: float, num: int, add_spacing: bool, intro: Optional[str] = None
    ):
        num_str = _format_num(s.numberingStyle, num, q.type or "single")
        stem_text = f"{num_str} {q.stem or ''}"
        first_para = len(doc.paragraphs)   # 從這裡開始是這一題的段落（最後一起設定「不要被換頁拆開」）

        parts = _split_table(intro) if (intro and q.science) else None
        if parts:   # 自然科題組：題材裡的數據排成表格
            for k, part in enumerate(parts):
                if isinstance(part, list):
                    cols = max(len(r) for r in part)
                    table = doc.add_table(rows=len(part), cols=cols)
                    table.style = "Table Grid"
                    for ri, r in enumerate(part):
                        for ci in range(cols):
                            cell = table.cell(ri, ci)
                            cp = cell.paragraphs[0]
                            cp.alignment = WD_ALIGN_PARAGRAPH.CENTER
                            _set_run_font(cp.add_run(r[ci] if ci < len(r) else ""), cjk, pt, ri == 0)
                else:
                    head = doc.add_paragraph()
                    if add_spacing and k == 0:
                        head.paragraph_format.space_before = Pt(s.questionSpacingPt)
                    head.paragraph_format.keep_with_next = True
                    _set_run_font(head.add_run(part), cjk, pt, False)
            add_spacing = False
        elif intro:   # 題組：題材（結尾「請回答第 3～4 題：」）印在第一個小題前面
            head = doc.add_paragraph()
            if add_spacing:
                head.paragraph_format.space_before = Pt(s.questionSpacingPt)
            _set_run_font(head.add_run(intro), cjk, pt, False)
            add_spacing = False

        p = doc.add_paragraph()
        if add_spacing:
            p.paragraph_format.space_before = Pt(s.questionSpacingPt)
        r = p.add_run(stem_text)
        _set_run_font(r, cjk, pt, False)

        # 讀圖出題的附圖：放在題幹下面、選項上面。和段考卷一樣限制在 6.5 × 4.5 公分內，等比例縮放
        if q.figure:
            try:
                raw = base64.b64decode(q.figure.split(",", 1)[-1])
                fp = doc.add_paragraph()
                fp.paragraph_format.left_indent = Mm(s.optionIndentMm)
                shape = fp.add_run().add_picture(BytesIO(raw))
                w, h = shape.width, shape.height
                ratio = min(Mm(65) / w, Mm(45) / h, 1)
                shape.width, shape.height = int(w * ratio), int(h * ratio)
            except Exception:
                pass   # 圖壞了就不放，題目照常匯出

        # 選項
        if q.options and (q.type or "single") in ("single", "multiple"):
            page_w = PAPER_MM.get(s.paper, PAPER_MM["a4"])[1 if s.orientation == "landscape" else 0]
            page_cols = 2 if s.twoColumnLayout else 1
            col_w = (page_w - s.marginLeft - s.marginRight - (page_cols - 1) * COLUMN_GAP_MM) / page_cols
            avail = col_w - s.optionIndentMm
            cols = _opt_columns(s.optionColumns, q.options, avail / (pt * 0.3528))
            if cols == 1:
                for i, opt in enumerate(q.options):
                    label = _format_opt_label(s.optionStyle, i)
                    text = _strip_opt_prefix(opt)
                    op = doc.add_paragraph()
                    op.paragraph_format.left_indent = Mm(s.optionIndentMm)
                    _set_run_font(op.add_run(f"{label} {text}"), cjk, pt, False)
            else:
                # 多欄：一行幾個選項，用定位點（tab）對齊，每一欄的開頭都對整齊
                cell = avail / cols
                for row_start in range(0, len(q.options), cols):
                    row_opts = q.options[row_start : row_start + cols]
                    line = "\t".join(
                        f"{_format_opt_label(s.optionStyle, row_start + j)} {_strip_opt_prefix(o)}"
                        for j, o in enumerate(row_opts)
                    )
                    op = doc.add_paragraph()
                    op.paragraph_format.left_indent = Mm(s.optionIndentMm)
                    for k in range(1, cols):
                        op.paragraph_format.tab_stops.add_tab_stop(Mm(s.optionIndentMm + k * cell))
                    _set_run_font(op.add_run(line), cjk, pt, False)

        # 答案 / 解析（教師版）；學生版的計算、簡答題留作答空白
        if s.showAnswerKey:
            if s.answerKeyPosition != "end":
                self._add_inline_answer(doc, q, s, cjk, pt)
        else:
            q_type = q.type or "single"
            if q_type in ("calculation", "short") and s.openQuestionLines > 0:
                for _ in range(s.openQuestionLines):
                    lp = doc.add_paragraph()
                    _set_run_font(lp.add_run("\u3000"), cjk, pt * 0.9, False)

        # 整題不要被換頁拆開：每段都「段落不分頁」，除了最後一段都「與下段同頁」
        paras = doc.paragraphs[first_para:]
        for i, para in enumerate(paras):
            para.paragraph_format.keep_together = True
            para.paragraph_format.keep_with_next = i < len(paras) - 1

    # ── 教師版：最後附答案表 ─────────────────────────────────────────────────

    def _add_answer_table(self, doc: Document, s: ExportSettings, questions: List[ExportQuestion], cjk: str, pt: float):
        p = doc.add_paragraph()
        p.add_run().add_break(WD_BREAK.PAGE)
        _set_run_font(p.add_run("參考答案"), cjk, 13, True)
        p.paragraph_format.keep_with_next = True
        start = max(1, s.questionStartNumber)
        shorts, longs = [], []
        for i, q in enumerate(questions):
            a = _answer_of(q) or "—"
            item = (start + i, a, q)
            (shorts if len(a) <= 8 and not (q.type == "calculation" and q.solutionSteps) else longs).append(item)
        per_row = 4 if s.twoColumnLayout else 5
        for k in range(0, len(shorts), per_row):
            row = doc.add_paragraph()
            row.paragraph_format.space_before = Pt(3)
            for j in range(1, per_row):
                row.paragraph_format.tab_stops.add_tab_stop(Mm(j * 30))
            _set_run_font(row.add_run("\t".join(f"{n}. {a}" for n, a, _ in shorts[k:k + per_row])), cjk, pt, False)
        for n, a, q in longs:
            lp = doc.add_paragraph()
            lp.paragraph_format.space_before = Pt(6)
            _set_run_font(lp.add_run(f"{n}. {a}"), cjk, pt, False)
            if q.type == "calculation" and q.solutionSteps:
                for line in q.solutionSteps.split("\n"):
                    if line.strip():
                        sp = doc.add_paragraph()
                        sp.paragraph_format.left_indent = Mm(6)
                        _set_run_font(sp.add_run(line), cjk, pt * 0.9, False)
        explained = [(start + i, q.explanation) for i, q in enumerate(questions) if q.explanation]
        if explained:
            hp = doc.add_paragraph()
            hp.paragraph_format.space_before = Pt(12)
            hp.paragraph_format.keep_with_next = True
            _set_run_font(hp.add_run("解析"), cjk, pt, True)
            for n, e in explained:
                ep = doc.add_paragraph()
                ep.paragraph_format.space_before = Pt(3)
                _set_run_font(ep.add_run(f"{n}. {e}"), cjk, pt * 0.92, False)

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

        if q.syllabus:   # 這題考哪一條 108 課綱學習內容
            p = doc.add_paragraph()
            r = p.add_run(f"    課綱：{q.syllabus}")
            _set_run_font(r, cjk, pt * 0.8, False)
            r.font.color.rgb = RGBColor(0x8A, 0x87, 0x90)
