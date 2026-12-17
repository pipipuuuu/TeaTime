# ======================================================================
# 檔案：backend-py/services/scan_service.py
# 這是什麼：把上傳的 PDF／Word／文字檔轉成純文字（之後才能檢索、出題）。
# ======================================================================
import re
import logging
from io import BytesIO

logger = logging.getLogger(__name__)

MAX_CONTEXT = 4000
MIN_PARA = 8
MAX_PARA = 800


class ScanService:

    def analyze_document(self, file_bytes: bytes, filename: str, full: bool = False) -> str:
        """full=True 時回傳整份教材的文字（給「出題範圍」用）；否則回傳濃縮後約 4000 字。"""
        name = filename.lower()
        if name.endswith(".pdf"):
            raw = self._extract_pdf(file_bytes)
        elif name.endswith(".docx"):
            raw = self._extract_docx(file_bytes)
        elif name.endswith((".txt", ".md")):
            raw = file_bytes.decode("utf-8", errors="replace")
        else:
            raise ValueError("不支援的格式，請上傳 PDF、DOCX 或 TXT")

        logger.info("文件 %s，原始字數=%d", filename, len(raw))
        return raw if full else self._smart_extract(raw)

    def _extract_pdf(self, data: bytes) -> str:
        from pdfminer.high_level import extract_text_to_fp
        from pdfminer.layout import LAParams
        buf = BytesIO()
        # detect_vertical：國文課本是直排，沒開的話每個字會變成一行、欄位順序也會亂掉（「子曰：學而時習之」被拆散）
        extract_text_to_fp(BytesIO(data), buf, laparams=LAParams(detect_vertical=True), output_type="text", codec="utf-8")
        text = buf.getvalue().decode("utf-8", errors="replace")
        if self._mostly_english(text):
            # 英文課本：照頁面上下位置一列一列讀，文法表格才不會散掉（預設讀法會把「I／am／a student」拆到不同地方，
            # 連「Say and Write」習題都排到文法表格中間）。中文課本有直排，維持原本的讀法。
            try:
                text = self._extract_pdf_rows(data)
            except Exception:
                logger.exception("英文 PDF 照位置讀失敗，改用一般讀法")
        return self._clean(text, pdf=True)

    @staticmethod
    def _mostly_english(text: str) -> bool:
        """英文字母比中文字多很多：英文課本（中文只有單字解釋）。數學的 x、y 不會到這個比例。"""
        latin = len(re.findall(r"[A-Za-z]", text))
        cjk = len(re.findall(r"[\u4e00-\u9fff]", text))
        return latin > 500 and latin > 3 * cjk

    def _extract_pdf_rows(self, data: bytes) -> str:
        """每一頁的文字行照「由上到下、同一列由左到右」排好，同一列的接成一行（表格的一列就是一行）。
        粗體字被畫兩次讀成「amam」「YouYou」的還原；同一列重複出現的字只留一個。"""
        from pdfminer.high_level import extract_pages
        from pdfminer.layout import LAParams, LTTextLine
        from services.parts_service import dedouble_words
        pages = []
        for page in extract_pages(BytesIO(data), laparams=LAParams()):
            items = []

            def walk(o):
                if isinstance(o, LTTextLine):
                    t = o.get_text().strip()
                    if t:
                        items.append((o.y1, o.x0, dedouble_words(t)))
                elif hasattr(o, "__iter__"):
                    for c in o:
                        walk(c)
            walk(page)
            items.sort(key=lambda r: (-r[0], r[1]))
            rows = []
            for y, x, t in items:
                if rows and abs(rows[-1][0] - y) <= 5:   # 高度差 5 點以內算同一列
                    rows[-1][1].append((x, t))
                else:
                    rows.append([y, [(x, t)]])
            lines = []
            for _, cells in rows:
                seen = []
                for _, t in sorted(cells):
                    if t not in seen:
                        seen.append(t)
                lines.append("  ".join(seen))
            pages.append("\n\n".join(lines))
        return "\n\n".join(pages)

    def _extract_docx(self, data: bytes) -> str:
        from docx import Document
        doc = Document(BytesIO(data))
        parts = []
        for para in doc.paragraphs:
            t = para.text.strip()
            if t:
                parts.append(t)
        for table in doc.tables:
            for row in table.rows:
                for cell in row.cells:
                    t = cell.text.strip()
                    if t:
                        parts.append(t)
        return self._clean("\n\n".join(parts))

    # 中文字和中文標點（中間的空白、換行可以直接拿掉）
    _CJK = r"[\u3400-\u9fff\uf900-\ufaff，。、；：？！「」『』（）《》〈〉—…．﹁﹂﹃﹄]"

    def _clean(self, text: str, pdf: bool = False) -> str:
        # 注音符號要保留：字音字形題、注釋（例如「說，音ㄩㄝˋ」）都靠它（以前會整個刪掉）
        text = text.replace("\u3000", " ").replace("\x0c", "\n")
        if pdf:
            lines = []
            for line in text.split("\n"):
                t = line.strip()
                # 印刷雜訊：排版檔名＋頁碼、印刷時間戳記、單獨的頁碼、只有圈號（①②…）的行
                if re.search(r"\.indd\b", t) or re.fullmatch(r"\d{4}/\d{1,2}/\d{1,2}\s*(上午|下午)?\s*\d{1,2}:\d{2}(:\d{2})?", t):
                    continue
                if re.fullmatch(r"\d{1,3}", t) or re.fullmatch(r"[①-⑳㈠-㈩\s]+", t):
                    continue
                # 課本裝飾用的年表（「前770年前770年」「1279年1279年」「漢 2」這種碎片）
                if re.fullmatch(r"(前?\d{1,4}年){1,2}", t) or re.fullmatch(r"[\u4e00-\u9fff]{1,2}\s?\d", t):
                    continue
                # 同一行連續重複兩次（PDF 的出血版面常這樣）。只看三個字以上的行：直排的國文課本一個字一行，
                # 「輕／輕」「弟／弟」是疊字，不能刪（curriculum/drive.py clean 同一條規則）
                if lines and len(t) >= 3 and t == lines[-1]:
                    continue
                lines.append(t)
            text = "\n".join(lines)
        text = re.sub(r"[ \t]+", " ", text)
        text = re.sub(r"(?m)^ +| +$", "", text)
        text = re.sub(r"\n{3,}", "\n\n", text)
        # 句子被拆成兩段（前一段最後是字、不是句末標點，後一段接著是字）→ 接回去
        text = re.sub(r"(?<=[\u3400-\u9fff，、；：「])\n\n(?=[\u3400-\u9fff])", "", text)
        # 段落裡的單一換行：中文接中文直接接起來，其他情況換成空格（修正 PDF 逐行斷開）
        text = re.sub(rf"(?<={self._CJK})\n(?!\n)(?={self._CJK})", "", text)
        text = re.sub(r"(?<!\n)\n(?!\n)", " ", text)
        # 中文字之間多出來的空白（「論 語 選」→「論語選」）
        text = re.sub(rf"(?<={self._CJK}) +(?={self._CJK})", "", text)
        return text.strip()

    def _smart_extract(self, raw: str, limit: int = MAX_CONTEXT) -> str:
        MAX_CONTEXT = limit
        flat = re.sub(r"\s+", " ", raw).strip()
        if len(flat) <= MAX_CONTEXT:
            return flat

        lines = raw.split("\n")
        buf = []
        paras = []
        for line in lines:
            t = line.strip()
            if not t:
                if buf:
                    paras.append(" ".join(buf))
                    buf = []
            else:
                buf.append(t)
        if buf:
            paras.append(" ".join(buf))

        # 過濾
        paras = [
            p for p in paras
            if len(p) >= MIN_PARA
            and not re.match(r"^\d+$", p)
            and not re.match(r"^[-–—=＝﹦*★]+$", p)
            and not re.match(r"^第\s*\d+\s*頁", p)
        ]
        # 截斷超長段落
        paras = [p[:MAX_PARA] + "…" if len(p) > MAX_PARA else p for p in paras]

        # 依密度排序，貪心選取
        ranked = sorted(enumerate(paras), key=lambda x: len(re.sub(r"\s", "", x[1])), reverse=True)
        selected = []
        total = 0
        for orig_idx, p in ranked:
            if total + len(p) + 1 > MAX_CONTEXT:
                continue
            selected.append(orig_idx)
            total += len(p) + 1
            if total >= MAX_CONTEXT:
                break

        selected.sort()
        result = " ".join(paras[i] for i in selected).strip()
        logger.info("智能萃取完成，輸出 %d 字元", len(result))
        return result
