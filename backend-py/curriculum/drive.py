# ======================================================================
# 檔案：backend-py/curriculum/drive.py
# 這是什麼：讀「公開分享」的 Google 雲端資料夾（出版社給老師的教材資料夾），不用登入、不用 API 金鑰。
#   list_folder()：列出資料夾裡的檔案和子資料夾（Google 的嵌入式資料夾檢視）
#   download()   ：下載一個檔案
#   extract_text()：PDF／Word（docx）轉成文字，順便清掉排版軟體留下的雜訊
# 誰會用到：curriculum/build_catalog.py（建目錄）、curriculum/store.py（第一次用到某個單元時下載）
# ======================================================================
import html
import io
import re
import time

import requests

UA = {"User-Agent": "Mozilla/5.0 (TeaTime curriculum importer)"}
_ENTRY = re.compile(r'<div class="flip-entry" id="entry-([^"]+)".*?<a href="([^"]+)".*?flip-entry-title">([^<]*)<', re.S)
MAX_BYTES = 80 * 1024 * 1024   # 網站上現場下載：一個檔案最多 80MB（課本一課大約 5–15MB，Render 記憶體有限）
PREFETCH_MAX_BYTES = 400 * 1024 * 1024   # 在自己電腦跑預先下載：放寬到 400MB（少數整章的大檔）


class DriveError(Exception):
    """雲端硬碟讀不到（沒網路、檔案被移走、下載次數太多被 Google 暫時擋）。訊息是給老師看的中文。"""


def list_folder(folder_id: str, retries: int = 3) -> list[dict]:
    """公開資料夾裡有什麼：[{id, name, folder}]。"""
    for attempt in range(retries):
        try:
            r = requests.get("https://drive.google.com/embeddedfolderview", params={"id": folder_id},
                             headers=UA, timeout=30)
            r.raise_for_status()
            return [{"id": fid, "name": html.unescape(name), "folder": "/folders/" in href}
                    for fid, href, name in _ENTRY.findall(r.text)]
        except requests.RequestException:
            if attempt == retries - 1:
                raise DriveError("連不到 Google 雲端，請稍後再試")
            time.sleep(1 + attempt)
    return []


def download(file_id: str, retries: int = 3, max_bytes: int = MAX_BYTES) -> bytes:
    """下載公開檔案。Google 回的是網頁（例如「下載次數過多」）而不是檔案時，丟 DriveError。"""
    url = "https://drive.usercontent.google.com/download"
    for attempt in range(retries):
        try:
            r = requests.get(url, params={"id": file_id, "export": "download", "confirm": "t"},
                             headers=UA, timeout=120, stream=True)
            r.raise_for_status()
            buf = io.BytesIO()
            for chunk in r.iter_content(1 << 16):
                buf.write(chunk)
                if buf.tell() > max_bytes:
                    raise DriveError("檔案太大，沒有下載")
            data = buf.getvalue()
            if data[:5] == b"%PDF-" or data[:2] == b"PK":
                return data
            raise DriveError("Google 雲端暫時不給下載（可能是這個檔案今天被下載太多次），請稍後再試")
        except requests.RequestException:
            if attempt == retries - 1:
                raise DriveError("從 Google 雲端下載失敗，請稍後再試")
            time.sleep(2 + attempt * 2)
    raise DriveError("從 Google 雲端下載失敗，請稍後再試")


# 排版軟體（InDesign）印在頁面外的檔名、時間戳，抽文字時會一起被抓出來
_NOISE = [re.compile(p) for p in (
    r"\.indd\s+\d+\s*$",
    r"^\s*\d{4}/\d{1,2}/\d{1,2}\s*(上午|下午)?\s*\d{1,2}:\d{2}(:\d{2})?\s*$",
    r"^\s*(素扉|養選)\s*$",
)]


def clean(text: str) -> str:
    lines, prev = [], None
    for raw in (text or "").replace("\x0c", "\n").splitlines():
        line = raw.rstrip()
        if any(p.search(line) for p in _NOISE):
            continue
        if line.strip() and line == prev:   # 同一行印了兩次（出血區）
            continue
        lines.append(line)
        prev = line
    out = re.sub(r"\n\s*\n(\s*\n)+", "\n\n", "\n".join(lines))
    return out.strip()


def extract_text(data: bytes) -> str:
    """PDF 或 docx → 文字（已清掉雜訊）。"""
    if data[:5] == b"%PDF-":
        from pdfminer.high_level import extract_text as pdf_text
        return clean(pdf_text(io.BytesIO(data)))
    if data[:2] == b"PK":
        from docx import Document
        doc = Document(io.BytesIO(data))
        parts = [p.text for p in doc.paragraphs]
        for table in doc.tables:
            for row in table.rows:
                cells = list(dict.fromkeys(c.text.strip() for c in row.cells if c.text.strip()))
                if cells:
                    parts.append("　".join(cells))
        return clean("\n".join(parts))
    raise DriveError("這個檔案不是 PDF 或 Word（docx），讀不出文字")
