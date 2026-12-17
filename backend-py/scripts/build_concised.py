# ======================================================================
# 檔案：backend-py/scripts/build_concised.py
# 這是什麼：把教育部《國語辭典簡編本》官方資料（xlsx）轉成後端查詢用的 data/dict_concised.json.gz。
# 資料來源：教育部「辭典公眾授權網」 https://language.moe.gov.tw/001/Upload/Files/site_content/M0001/respub/dict_concised_download.html
#   下載「文字資料庫」zip，解壓縮後得到 dict_concised_2014_XXXXXXXX.xlsx。
# 授權：CC BY-ND 3.0 臺灣（姓名標示－禁止改作）：只換檔案格式，內容一字不改。
# 用法（教育部出新版時重跑一次）：
#   python scripts/build_concised.py <xlsx 路徑>
# 只用 Python 標準函式庫（xlsx 就是 zip 包 XML），不用另外裝套件。
# ======================================================================
import gzip
import json
import re
import sys
import zipfile
from pathlib import Path

OUT = Path(__file__).resolve().parent.parent / "data" / "dict_concised.json.gz"
# xlsx 的欄位（第一列標題）→ 存檔用的短名稱
COLS = {"字詞名": "w", "部首字": "r", "注音一式": "b", "變體類型 1:變 2:又音 3:語音 4:讀音": "vt",
        "變體注音": "vb", "釋義": "d", "多音參見訊息": "see"}


def _strings(z: zipfile.ZipFile) -> list:
    xml = z.read("xl/sharedStrings.xml").decode("utf-8")
    out = []
    for si in re.findall(r"<si>(.*?)</si>", xml, re.S):
        text = "".join(re.findall(r"<t[^>]*>(.*?)</t>", si, re.S))
        text = (text.replace("&lt;", "<").replace("&gt;", ">").replace("&quot;", '"')
                .replace("&apos;", "'").replace("&amp;", "&"))
        # Excel 把換行等控制字元存成 _x000D_：還原成原本的字元（只是解碼，不改內容）
        out.append(re.sub(r"_x([0-9A-Fa-f]{4})_", lambda m: chr(int(m.group(1), 16)), text).replace("\r\n", "\n").replace("\r", "\n"))
    return out


def _rows(z: zipfile.ZipFile, strs: list):
    xml = z.read("xl/worksheets/sheet1.xml").decode("utf-8")
    for row in re.findall(r"<row[^>]*>(.*?)</row>", xml, re.S):
        cells = {}
        for attrs, body in re.findall(r"<c ([^>]*?)(?:/>|>(.*?)</c>)", row, re.S):
            col = re.search(r'r="([A-Z]+)', attrs).group(1)
            v = re.search(r"<v>(.*?)</v>", body or "", re.S)
            is_ = re.search(r"<t[^>]*>(.*?)</t>", body or "", re.S)   # inlineStr
            val = v.group(1) if v else (is_.group(1) if is_ else "")
            if 't="s"' in attrs and val:
                val = strs[int(val)]
            cells[col] = val
        yield cells


def build(xlsx: str) -> None:
    z = zipfile.ZipFile(xlsx)
    rows = _rows(z, _strings(z))
    head = next(rows)
    key = {col: COLS[name.strip()] for col, name in head.items() if name.strip() in COLS}
    data: dict = {}
    for cells in rows:
        e = {key[c]: v.strip() for c, v in cells.items() if c in key and v.strip()}
        w = e.pop("w", "")
        if w:
            data.setdefault(w, []).append(e)
    OUT.parent.mkdir(parents=True, exist_ok=True)
    meta = {"source": "教育部《國語辭典簡編本》", "file": Path(xlsx).name,
            "license": "CC BY-ND 3.0 臺灣（姓名標示－禁止改作）",
            "url": "https://language.moe.gov.tw/001/Upload/Files/site_content/M0001/respub/dict_concised_download.html"}
    with gzip.open(OUT, "wt", encoding="utf-8") as f:
        json.dump({"_meta": meta, "words": data}, f, ensure_ascii=False, separators=(",", ":"))
    print(f"寫好 {OUT}：{len(data)} 個字詞，{OUT.stat().st_size / 1e6:.1f} MB")


if __name__ == "__main__":
    if len(sys.argv) != 2:
        sys.exit("用法：python scripts/build_concised.py <dict_concised_2014_XXXXXXXX.xlsx 的路徑>")
    build(sys.argv[1])
