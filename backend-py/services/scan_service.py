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
        extract_text_to_fp(BytesIO(data), buf, laparams=LAParams(), output_type="text", codec="utf-8")
        text = buf.getvalue().decode("utf-8", errors="replace")
        return self._clean(text)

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

    def _clean(self, text: str) -> str:
        text = re.sub(r"[ˇˉ-ˋ˙ㄅ-ㄯㆠ-ㆿ]", "", text)
        text = re.sub(r"[ \t]+", " ", text)
        text = re.sub(r"(?m)^\s+$", "", text)
        text = re.sub(r"\n{3,}", "\n\n", text)
        # 把不是段落分隔的單個換行折疊為空格（修正 PDF 逐字換行問題）
        text = re.sub(r"(?<!\n)\n(?!\n)", " ", text)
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
