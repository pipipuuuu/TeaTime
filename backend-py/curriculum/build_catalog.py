# ======================================================================
# 檔案：backend-py/curriculum/build_catalog.py
# 這是什麼：從出版社（康軒）公開的 Google 雲端資料夾，整理出「科目 → 年級冊別 → 單元」的課本目錄，
#          每個單元記下：課本學生版 PDF 的檔案 ID、配對到的出版社試卷（教用版，含答案）檔案 ID。
#          產生 curriculum/catalog_<學年>.json（只有目錄和檔案 ID，不含課本內容）。
# 什麼時候要跑：換學年（例如 116 學年的課本放上去了）才要重跑一次：
#     cd backend-py
#     python -m curriculum.build_catalog --year 116
#   加 --cache 某個資料夾 可以把爬到的資料夾清單存起來，下次不用重爬。
# 怎麼找檔案：
#   課本：<科目>/●課習備PDF&Word【依年度】/<學年>(一)、(二) 裡面「課本」資料夾的學生版 PDF（一課／一章一個檔）
#   試卷：<科目>/●周邊資源試卷【依年度】/最新一年的 (一)、(二)，挑教用版、檔名對得上這個單元的
# ======================================================================
import argparse
import json
import re
import sys
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

from .drive import list_folder

ROOT_FOLDER = "1IlrkGKuNT24EQYGpH8DD1abzG8t85t6E"   # 康軒配套&資源（公開分享）
PUBLISHER = "康軒"

# (根目錄資料夾名稱裡的字, 科目, 代碼)
SUBJECTS = [("國文", "國文", "zh"), ("英語", "英文", "en"), ("數學", "數學", "ma"), ("自然", "自然", "sc"), ("社會", "社會", "so")]
GRADES = {"1": "國一", "2": "國二", "3": "國三"}
SEMESTERS = {"上": "a", "下": "b"}
SOCIAL_PARTS = [("歷史", "his"), ("地理", "geo"), ("公民", "civ")]
CN_DIGIT = {"一": 1, "二": 2, "三": 3, "四": 4, "五": 5, "六": 6, "七": 7, "八": 8, "九": 9}
CN_OF = {v: k for k, v in CN_DIGIT.items()}

# 每科優先拿來當命題範例的試卷系列（越前面越優先，最多挑 2 種）
EXAM_SERIES = {
    "數學": ["實力評量", "加強演練", "Best試卷", "同步練習", "康軒有GO補"],
    "國文": ["課次卷", "段考複習", "即時測驗", "瞄準形音義"],
    "英文": ["課次段考卷", "主題式測驗卷", "句型熟練卷", "課文填空"],
    "自然": ["單元課次卷", "同步練習", "KBOOK"],
    "社會": ["同步練習卷", "五分鐘小節卷"],
}


# ---------------------------------------------------------------- 爬資料夾

def crawl(folder_id: str, prefix: str, max_depth: int = 6) -> list[dict]:
    """整個資料夾樹：[{path, id, folder}]。同一層的子資料夾一起爬（8 條連線）。"""
    out: list[dict] = []

    def walk(fid, path, depth):
        items = list_folder(fid)
        subs = []
        for it in items:
            p = f"{path}/{it['name']}"
            out.append({"path": p, "id": it["id"], "folder": it["folder"]})
            if it["folder"] and depth < max_depth:
                subs.append((it["id"], p))
        with ThreadPoolExecutor(8) as ex:
            list(ex.map(lambda s: walk(s[0], s[1], depth + 1), subs))

    walk(folder_id, prefix, 0)
    return out


def _year_folders(items: list[dict], year: int) -> dict:
    """依年度的資料夾 → {"上": (id, 名稱), "下": ...}，各學期挑不超過 year 的最新一年。"""
    best: dict = {}
    for it in items:
        m = re.match(r"\s*(\d{3})\s*[(（]\s*([一二12上下])", it["name"])
        if not it["folder"] or not m or int(m.group(1)) > year:
            continue
        sem = "上" if m.group(2) in "一1上" else "下"
        y = int(m.group(1))
        if sem not in best or y > best[sem][0]:
            best[sem] = (y, it["id"], it["name"])
    return {sem: (fid, name, y) for sem, (y, fid, name) in best.items()}


def crawl_sources(year: int, cache: Path | None) -> dict:
    """{科目: {"textbook": {學期: [檔案...]}, "exam": {學期: [檔案...]}, "years": {...}}}"""
    if cache and (cache / f"sources_{year}.json").exists():
        return json.loads((cache / f"sources_{year}.json").read_text(encoding="utf-8"))
    root = list_folder(ROOT_FOLDER)
    sources: dict = {}
    for word, subject, _ in SUBJECTS:
        folder = next((f for f in root if f["folder"] and word in f["name"]), None)
        if not folder:
            print(f"找不到 {subject} 的資料夾", file=sys.stderr)
            continue
        top = list_folder(folder["id"])
        entry = {"textbook": {}, "exam": {}, "years": {}}
        for kind, key in (("textbook", "課習備"), ("exam", "周邊資源試卷")):
            holder = next((f for f in top if f["folder"] and key in f["name"]), None)
            if not holder:
                continue
            for sem, (fid, name, y) in _year_folders(list_folder(holder["id"]), year).items():
                print(f"爬 {subject} {kind} {name} …", file=sys.stderr)
                entry[kind][sem] = crawl(fid, f"{subject}{sem}")
                entry["years"][f"{kind}{sem}"] = y
        sources[subject] = entry
    if cache:
        cache.mkdir(parents=True, exist_ok=True)
        (cache / f"sources_{year}.json").write_text(json.dumps(sources, ensure_ascii=False), encoding="utf-8")
    return sources


# ---------------------------------------------------------------- 找冊別、單元

def book_of(path: str, semester: str) -> tuple[str, str] | None:
    """路徑裡的冊別：1上、2下… 或社會試卷的「01.一年級」。回傳 (年級數字, 上/下)。"""
    for part in path.split("/"):
        m = re.match(r"^\s*([123一二三])\s*([上下])", part)
        if m:
            return str(CN_DIGIT.get(m.group(1), m.group(1))), m.group(2)
        m = re.search(r"([一二三])年級", part)
        if m:
            return str(CN_DIGIT[m.group(1)]), semester
    return None


def social_part(path: str) -> tuple[str, str] | None:
    for name, code in SOCIAL_PARTS:
        if name in path:
            return name, code
    return None


_STUDENT_SKIP = re.compile(r"教用|_T_|教版|[(（]教[)）]|學教共用|修改頁面|備課|習作|附錄|封面|目次|前言|編輯要旨|版權|圖照|"
                           r"解答|字詞表|索引|筆記|體例|拉頁|共同頁|扉頁|全冊|雙語|工具箱|例題解析|繪本|sing|Thumbs")


def parse_unit(subject: str, name: str) -> dict | None:
    """從課本檔名認出單元：回傳 {code, title, n}（n 是排序／比對用的編號）。不是單元（封面、附錄…）回傳 None。"""
    stem = re.sub(r"\.pdf$", "", name, flags=re.I).strip()
    if subject == "數學":
        m = re.search(r"_(\d)-(\d)\s*_?\s*([^_(（]+)", stem)
        if m:
            return {"code": f"{m.group(1)}-{m.group(2)}", "title": m.group(3).strip(), "n": int(m.group(1)) * 10 + int(m.group(2)),
                    "slug": f"u{m.group(1)}-{m.group(2)}"}
    elif subject == "國文":
        m = re.search(r"_(?:L|第)(\d+)課?_(.+?)S?$", stem)
        if m:
            n = int(m.group(1))
            return {"code": f"第{n}課", "title": m.group(2).strip(), "n": n, "lesson": n, "slug": f"l{n:02d}"}
        m = re.search(r"_語([一二三四])_(.+?)S?$", stem) or re.search(r"_語文天地()_(.+?)S?$", stem)
        if m:
            n = CN_DIGIT.get(m.group(1), 1)
            return {"code": f"語文天地{m.group(1)}", "title": m.group(2).strip(), "n": 100 + n, "slug": f"lang{n}"}
        m = re.search(r"_自學?([一二三\d])_(.+?)S?$", stem)
        if m:
            n = int(m.group(1)) if m.group(1).isdigit() else CN_DIGIT[m.group(1)]
            return {"code": f"自學{CN_OF[n]}", "title": m.group(2).strip(), "n": 200 + n, "slug": f"self{n}"}
    elif subject == "英文":
        m = re.search(r"(?:^|[-_ ])([LR])(\d)(?=[-_ pP(]|$)", stem)
        if m:
            n = int(m.group(2))
            kind = "Lesson" if m.group(1) == "L" else "Review"
            return {"code": f"{kind} {n}", "title": "", "n": (n if kind == "Lesson" else 50 + n), m.group(1): n,
                    "slug": f"{m.group(1).lower()}{n}"}
        if re.search(r"(?:^|[-_ ])GR(?=[-_ pP(]|$)", stem):
            return {"code": "Get Ready", "title": "", "n": 0, "GR": 1, "slug": "gr"}
        if "Grammar Review" in stem:
            return {"code": "Grammar Review", "title": "", "n": 90, "slug": "grammar"}
    elif subject == "自然":
        m = re.search(r"_第(\d+)章_(.+?)_?$", stem)
        if m:
            n = int(m.group(1))
            return {"code": f"第{n}章", "title": m.group(2).strip(" _"), "n": n * 10, "chapter": n, "slug": f"ch{n}"}
        m = re.search(r"_跨科主題_(.+?)_?$", stem)
        if m:
            return {"code": "跨科主題", "title": m.group(1).strip(" _"), "n": -1, "slug": f"cross{_prefix_num(stem)}"}
        m = re.search(r"_(科學方法|進入實驗室)_?$", stem)
        if m:
            return {"code": m.group(1), "title": "", "n": -5, "slug": "method" if m.group(1) == "科學方法" else "lab"}
    elif subject == "社會":
        m = re.search(r"_\s*(?:第(\d+)課|L(\d+))_\s*(.+?)\s*[(（]學[)）]?$", stem)
        if m:
            n = int(m.group(1) or m.group(2))
            return {"code": f"第{n}課", "title": m.group(3).strip(), "n": n, "lesson": n, "slug": f"l{n}"}
    return None


def _below_book(path: str) -> str:
    """冊別資料夾底下的路徑（冊別資料夾自己的備註，例如「3下(缺備課)」，不算）。"""
    parts = path.split("/")
    i = next((k for k, p in enumerate(parts) if re.match(r"^\s*[123一二三]\s*[上下]", p)), -1)
    return "/".join(parts[i + 1:])


def _prefix_num(name: str) -> int:
    m = re.match(r"\s*(\d+)", name)
    return int(m.group(1)) if m else 999


def textbook_units(subject: str, code: str, sem: str, files: list[dict], year: int) -> list[dict]:
    units: dict = {}
    for f in files:
        path, name = f["path"], f["path"].rsplit("/", 1)[-1]
        if f["folder"] or not name.lower().endswith(".pdf") or "課本" not in path or _STUDENT_SKIP.search(_below_book(path)):
            continue
        book = book_of(path, sem)
        u = parse_unit(subject, name)
        if not book or not u or book[1] != sem:
            continue
        part = social_part(path) if subject == "社會" else None
        if subject == "社會" and not part:
            continue
        g, s = book
        key = (g, s, part[1] if part else "", u["code"])
        if key in units:   # 同一課有兩份（例如「重新命名」資料夾）：留第一份
            continue
        uid = f"{code}-{g}{SEMESTERS[s]}-" + (f"{part[1]}-" if part else "") + u["slug"]
        label = (f"{part[0]} " if part else "") + u["code"] + (f" {u['title']}" if u["title"] else "")
        units[key] = {
            "unit_id": uid, "subject": subject, "grade": GRADES[g], "semester": s, "book": f"{g}{s}",
            "part": part[0] if part else None, "code": u["code"], "title": u["title"], "label": label,
            "order": (([p for p, _ in SOCIAL_PARTS].index(part[0]) * 1000) if part else 0) + _prefix_num(name),
            "textbook": {"id": f["id"], "name": name, "year": year}, "exams": [], "_match": u,
        }
    return sorted(units.values(), key=lambda u: (u["book"], u["order"]))


# ---------------------------------------------------------------- 配對試卷

_EXAM_TEACHER = re.compile(r"[(（]\s*(?:學\s*[,，]\s*)?教(?:用)?\s*[)）]|教用")
_EXAM_SKIP = re.compile(r"全冊|_全_|全_\(|封面|目次|解答|Thumbs|串檔|[(（]學[)）]")


def _exam_matches(subject: str, unit: dict, name: str, path: str) -> bool:
    u, t = unit["_match"], unit["title"]
    if subject == "社會" and unit["part"] not in path:
        return False
    if t and len(t) >= 2 and t in name:
        return True
    if subject == "數學":
        return re.search(rf"(?<![\d-]){re.escape(u['code'])}(?!\d)", name) is not None
    if subject == "國文" and "lesson" in u:
        return re.search(rf"(?:_|^)L0?{u['lesson']}(?!\d)|第{u['lesson']}課", name) is not None
    if subject == "英文":
        for k in ("L", "R"):
            if k in u:
                return re.search(rf"(?:^|[-_ ]){k}{u[k]}(?=[-_ (pP]|$)", name) is not None
        if "GR" in u:
            return re.search(r"(?:^|[-_ ])GR(?=[-_ (pP]|$)|Get Ready", name) is not None
        return False
    if subject == "自然" and "chapter" in u:
        n = u["chapter"]
        return re.search(rf"第{n}章|第{CN_OF.get(n, n)}章|(?:^|_){n}-\d", name) is not None
    if subject == "社會" and "lesson" in u:
        return re.search(rf"第{u['lesson']}課|(?:_|^)L{u['lesson']}(?!\d)", name) is not None
    return False


def attach_exams(subject: str, units: list[dict], files: list[dict], sem: str, year: int) -> None:
    series = EXAM_SERIES.get(subject, [])
    cands = []
    for f in files:
        path, name = f["path"], f["path"].rsplit("/", 1)[-1]
        low = name.lower()
        if f["folder"] or not low.endswith((".pdf", ".docx")) or _EXAM_SKIP.search(name) or not _EXAM_TEACHER.search(path):
            continue
        book = book_of(path, sem)
        if not book:
            continue
        rank = next((i for i, s in enumerate(series) if s in path), 99)
        cands.append((rank, 0 if low.endswith(".docx") else 1, book, name, path, f["id"]))
    for unit in units:
        hits = []
        for rank, docx_last, book, name, path, fid in cands:
            if rank == 99 or book != (unit["book"][0], unit["semester"]) or not _exam_matches(subject, unit, name, path):
                continue
            # 自然：整章的卷（第一章）比只考前兩節的卷（1-1至1-2）好
            whole = 0 if "chapter" in unit["_match"] and re.search(
                rf"第{unit['_match']['chapter']}章|第{CN_OF.get(unit['_match']['chapter'], '')}章", name) else 1
            hits.append((rank, whole, docx_last, name, fid))
        picked, used = [], set()
        for rank, _, _, name, fid in sorted(hits):
            if rank not in used:
                picked.append({"id": fid, "name": name, "series": series[rank], "year": year})
                used.add(rank)
            if len(picked) >= 2:
                break
        unit["exams"] = picked


# ---------------------------------------------------------------- 主程式

def build(year: int, cache: Path | None = None) -> dict:
    sources = crawl_sources(year, cache)
    units = []
    for _, subject, code in SUBJECTS:
        src = sources.get(subject)
        if not src:
            continue
        for sem in ("上", "下"):
            files = src["textbook"].get(sem) or []
            us = textbook_units(subject, code, sem, files, src["years"].get(f"textbook{sem}", year))
            attach_exams(subject, us, src["exam"].get(sem) or [], sem, src["years"].get(f"exam{sem}", year))
            units += us
    for u in units:
        u.pop("_match", None)
    return {"publisher": PUBLISHER, "school_year": year, "source_folder": ROOT_FOLDER,
            "note": "康軒國中課本單元目錄（只有目錄和雲端檔案 ID；內容第一次用到時才下載）", "units": units}


def main():
    ap = argparse.ArgumentParser(description="從康軒公開雲端資料夾建立課本單元目錄")
    ap.add_argument("--year", type=int, default=115)
    ap.add_argument("--cache", type=Path, default=None, help="把爬到的資料夾清單存在這裡，下次不用重爬")
    args = ap.parse_args()
    catalog = build(args.year, args.cache)
    out = Path(__file__).with_name(f"catalog_{args.year}.json")
    out.write_text(json.dumps(catalog, ensure_ascii=False, indent=1), encoding="utf-8")
    n_ex = sum(1 for u in catalog["units"] if u["exams"])
    print(f"寫入 {out.name}：{len(catalog['units'])} 個單元，{n_ex} 個有配到試卷", file=sys.stderr)


if __name__ == "__main__":
    main()
