# ======================================================================
# 檔案：backend-py/curriculum/store.py
# 這是什麼：課本單元的「資料層」。Textbook Library MCP server（mcp_servers/library.py）和出題流程都透過這裡拿資料：
#   catalog()        ：課本目錄（curriculum/catalog_<學年>.json，build_catalog.py 產生的）
#   find_unit()      ：用 unit_id 找單元
#   unit_text()      ：單元的課本內容。第一次用到時從出版社公開的雲端下載 PDF、抽文字，存進資料庫 curriculum_files，
#                      之後直接讀資料庫（git 裡只有目錄，沒有課本內容）
#   exam_examples()  ：這個單元的出版社試卷（教用版）切成一題一題，給 AI 當「命題範例」
#   word_bank()      ：國文：出版社試卷的國字注音、注釋（題目＋標準答案），出字音字形、注釋題時用
#   outside_texts()  ：國文：出版社試卷題組裡註明出處的課外文章，出閱讀題組時 AI 只能從這裡挑
# 對應課程（PPT）：
#   【第 12 週 P3】RAG 的 Retrieval：出題前先取這個單元的課本內容
#   【第 12 週 P16 Pillar 4】來源追溯：每段內容都帶出版社、冊別、檔名
#   【第 10 週 P31】快取：下載一次就存起來，之後不用再下載
# ======================================================================
import json
import logging
import re
import threading
from datetime import datetime
from functools import lru_cache
from pathlib import Path

from models import CurriculumFileEntity
from services.validation_service import missing_context, needs_figure
from services.zh_words import parse_bank

from .drive import TEXT_VERSION, DriveError, download, extract_text

log = logging.getLogger(__name__)
SCHOOL_YEAR = 115
_locks: dict[str, threading.Lock] = {}
_locks_guard = threading.Lock()

# 學科別名：老師端有的地方寫「自然科學」「英語」
SUBJECT_ALIAS = {"自然科學": "自然", "理化": "自然", "生物": "自然", "地科": "自然", "英語": "英文", "國語": "國文",
                 "歷史": "社會", "地理": "社會", "公民": "社會"}
GRADE_ALIAS = {"七年級": "國一", "八年級": "國二", "九年級": "國三", "7": "國一", "8": "國二", "9": "國三",
               "1": "國一", "2": "國二", "3": "國三"}


@lru_cache
def catalog() -> dict:
    path = Path(__file__).with_name(f"catalog_{SCHOOL_YEAR}.json")
    return json.loads(path.read_text(encoding="utf-8"))


def norm_subject(s: str | None) -> str | None:
    s = (s or "").strip()
    return SUBJECT_ALIAS.get(s, s) or None


def norm_grade(g: str | None) -> tuple[str | None, str | None]:
    """「國一上」「7上」「國一」→ (國一, 上／None)。"""
    g = (g or "").strip()
    if not g:
        return None, None
    sem = g[-1] if g[-1] in "上下" else None
    base = g[:-1] if sem else g
    return GRADE_ALIAS.get(base, base), sem


def find_unit(unit_id: str) -> dict | None:
    return next((u for u in catalog()["units"] if u["unit_id"] == unit_id), None)


def units(subject: str | None = None, grade: str | None = None, semester: str | None = None) -> list[dict]:
    subject = norm_subject(subject)
    grade, sem2 = norm_grade(grade)
    semester = semester or sem2
    return [u for u in catalog()["units"]
            if (not subject or u["subject"] == subject) and (not grade or u["grade"] == grade)
            and (not semester or u["semester"] == semester)]


def _lock(key: str) -> threading.Lock:
    with _locks_guard:
        return _locks.setdefault(key, threading.Lock())


def cached_ids(db, ids: list[str], current: bool = False) -> set[str]:
    """已經存在資料庫的檔案。current=True 只算用目前規則抽的（舊版抽的要重抽）。"""
    if not ids:
        return set()
    q = db.query(CurriculumFileEntity.drive_id).filter(CurriculumFileEntity.drive_id.in_(ids))
    if current:
        q = q.filter(CurriculumFileEntity.text_version == TEXT_VERSION)
    return {r.drive_id for r in q.all()}


def file_text(db, drive_id: str, kind: str, name: str = "") -> str:
    """雲端檔案的文字：資料庫有就直接用，沒有就下載、抽文字、存起來。同一個檔案同時只下載一次。"""
    row = db.get(CurriculumFileEntity, drive_id)
    if row is not None and row.text_version == TEXT_VERSION:
        return row.text or ""
    with _lock(drive_id):
        db.expire_all()
        row = db.get(CurriculumFileEntity, drive_id)
        if row is not None and row.text_version == TEXT_VERSION:
            return row.text or ""
        old = row.text if row is not None else None
        # 舊版規則抽的文字（例如直排課本的疊字被刪掉）：重新下載、重抽一次
        log.info("%s %s：%s", "重抽" if old is not None else "下載", kind, name or drive_id)
        try:
            text = extract_text(download(drive_id))
        except DriveError as e:
            if old is None:
                raise
            log.warning("重抽 %s 失敗，先用舊的文字：%s", name or drive_id, e)
            return old
        db.merge(CurriculumFileEntity(drive_id=drive_id, kind=kind, name=name[:500], text=text, chars=len(text),
                                      fetched_at=datetime.utcnow(), text_version=TEXT_VERSION))
        db.commit()
        return text


def unit_text(db, unit: dict) -> str:
    return file_text(db, unit["textbook"]["id"], "textbook", unit["textbook"]["name"])


def source_of(unit: dict) -> dict:
    """來源追溯：出版社、學年、冊別、檔名、雲端連結。"""
    tb = unit["textbook"]
    return {"publisher": catalog()["publisher"], "school_year": tb.get("year"), "book": f"{unit['subject']}{unit['book']}",
            "file": tb["name"], "url": f"https://drive.google.com/file/d/{tb['id']}/view"}


# ---------------------------------------------------------------- 試卷 → 一題一題

# 題號：行首的「1.」「( B ) 3.」「（Ｃ）12、」
# 第二種：沒有題號、只有答案括號的卷（自然）。答案括號裡有空格「（D ）」，選項「(A)」沒有，用這點分開
_Q_START = re.compile(r"(?m)^[ \t　]*(?:[(（][ \t　]*[A-EＡ-Ｅa-e]?[ \t　]*[)）][ \t　]*)?(\d{1,2})[ \t　]*[.．、](?!\d)"
                      r"|^[ \t　]*[(（](?=[^)）\n]*[ \t　])[ \t　]*[A-EＡ-Ｅ][ \t　]*[)）][ \t　]*(?=[^\s\d])")
_SECTION = re.compile(r"(?m)^[ \t　]*([一二三四五六七八九十]{1,2})[、.．][ \t　]*([^\n]{0,24}?(?:題|測驗|填充|翻譯|作文|題組|閱讀)[^\n]{0,10})")


def split_questions(text: str) -> list[dict]:
    """把試卷文字切成一題一題：[{section, no, text, context}]。切不出來就回空陣列。
    context：題組的共用題材（「將30公克的白糖倒入90公克的水中…請回答下列問題」）。PDF 抽文字時題材會接在
    上一題最後一個選項後面，這裡把它移到後面的小題上，小題才不會只剩「此糖水溶液…」。"""
    starts = list(_Q_START.finditer(text))
    sections = [(m.start(), m.group(2).strip()) for m in _SECTION.finditer(text)]
    out: list[dict] = []
    pending, context, left = "", "", 0   # 上一題後面接的題材、這一組的題材、這組還能再接幾個小題
    for i, m in enumerate(starts):
        end = starts[i + 1].start() if i + 1 < len(starts) else min(len(text), m.start() + 600)
        end = min([end] + [pos for pos, _ in sections if m.start() < pos < end])   # 不要把下一大題的標題算進來
        body = re.sub(r"\s+", " ", text[m.start():end]).strip()
        if len(body) < 8:
            continue
        sec = next((name for pos, name in reversed(sections) if pos <= m.start()), "")
        sec = re.split(r"[：:（(]", sec)[0].strip()
        no = int(m.group(1)) if m.group(1) else (out[-1]["no"] + 1 if out else 1)
        lead = _section_lead(text, sections, starts[i - 1].start() if i else 0, m.start())
        for k, (no, piece) in enumerate(_chain(body, no, bool(m.group(1)))):
            piece, tail = _split_tail(piece)
            same = bool(out) and out[-1]["section"] == sec
            start = lead if k == 0 and lead else (pending if same else "")
            if start:                       # 前面接著題材：這題是新題組的第一個小題
                context, left = start, GROUP_MAX - 1
            elif same and context and left > 0 and no == out[-1]["no"] + 1:
                left -= 1                   # 同一組的下一個小題
            else:
                context, left = "", 0
            pending = tail
            out.append({"section": sec, "no": no, "text": _clip(piece, 320), "context": _clip(context, 300)})
    return out


GROUP_MAX = 4   # 一組題組最多幾個小題（題材不要一路傳給後面不相干的題目）


_OPTION = re.compile(r"[(（]\s*[A-EＡ-Ｅ]\s*[)）]")


def _section_lead(text: str, sections: list, after: int, before: int) -> str:
    """大題標題的下一行到第一題之間的文字＝這個大題第一組題組的題材
    （「二、題組：(每個答案3分)」下一行「大雄不小心將鐵粉和糖混合…請回答下列問題：」）。沒有就回空字串。"""
    heads = [pos for pos, _ in sections if after < pos < before]
    if not heads:
        return ""
    nl = text.find("\n", heads[-1])
    lead = re.sub(r"\s+", " ", text[nl + 1:before]).strip() if 0 <= nl < before else ""
    return lead if len(re.findall(r"[一-鿿]", lead)) >= 8 else ""


def _clip(t: str, n: int) -> str:
    return t[:n] + ("…" if len(t) > n else "")


def _split_tail(piece: str) -> tuple[str, str]:
    """選擇題最後一個選項的句號之後多出來的文字＝下一組題組的共用題材。回傳 (這題, 題材)。"""
    opts = list(_OPTION.finditer(piece))
    if len(opts) < 2:
        return piece, ""
    end = piece.find("。", opts[-1].end())
    tail = piece[end + 1:].strip() if end >= 0 else ""
    if len(re.findall(r"[一-鿿]", tail)) < 8:   # 頁碼、答案殘字這類短雜訊不算
        return piece, ""
    return piece[:end + 1].strip(), tail


_ANSWER = r"(?:[(（]\s*[A-EＡ-Ｅ]?\s*[)）]\s*)?"


def _chain(body: str, no: int, numbered: bool) -> list[tuple[int, str]]:
    """兩欄排版的卷，下一題常接在同一行（「…(D) 440 4. 已知…」）：照題號順序再切開。
    沒題號開頭的（「(D ) d ( C ) 3. …」，前面是別題的答案殘字）：前幾個字裡有題號，就從題號開始算。"""
    if not numbered:
        m = re.search(rf"(?<=\s){_ANSWER}(\d{{1,2}})\s*[.．、](?!\d)\s*(?=[^\s\d])", body[:40])
        if not m or m.start() > 14:   # 真的沒有題號的卷（自然）：不再往下切，免得把內文的「6.」當成題號
            return [(no, body)]
        body, no = body[m.start():], int(m.group(1))
    pieces = []
    while True:
        m = re.search(rf"(?<=\s){_ANSWER}{no + 1}\s*[.．、](?!\d)\s*(?=\S)", body)
        if not m or m.start() < 8:
            break
        pieces.append((no, body[:m.start()].strip()))
        body, no = body[m.start():], no + 1
    return pieces + [(no, body)]


# 題幹中間指著前文的「此、該」（「下列關於此糖水溶液」「則該處的海洋深度」）；「因此」「應該」「此外」「此時」不算
_REFERS_BACK = re.compile(r"(?<![因如彼從在就藉由])此(?![外時])|(?<!應)該")


def usable_example(q: dict) -> bool:
    """能不能當命題範例：要看圖、表的不行（AI 看不到圖，學了也會寫「如附圖」）；
    沒有題組題材卻指著前文（「此糖水溶液…」）的也不行，AI 會學成沒頭沒尾的題目。"""
    text, context = q.get("text") or "", q.get("context") or ""
    if needs_figure(text) or needs_figure(context):
        return False
    stem = re.split(r"[(（]\s*[AＡ]\s*[)）]", re.sub(r"^\s*[(（]\s*[A-EＡ-Ｅa-e]?\s*[)）]\s*(?:\(\d+\)\s*)?", "", text))[0]
    return bool(context) or not (missing_context(stem) or _REFERS_BACK.search(stem))


def exam_examples(db, unit: dict, count: int = 6) -> list[dict]:
    """這個單元的出版社試卷題目，平均從整份卷挑 count 題（各大題都有），每題附來源。"""
    picked: list[dict] = []
    papers = unit.get("exams") or []
    per = max(1, -(-count // max(1, len(papers))))   # 每份卷挑幾題（無條件進位）
    for paper in papers:
        try:
            qs = split_questions(file_text(db, paper["id"], "exam", paper["name"]))
        except DriveError as e:
            log.warning("試卷 %s 讀不到：%s", paper["name"], e)
            continue
        # 卷首的「重點整理」也有編號，但不是題目：有「選擇題、填充題…」這種大題標題的才算
        real = [q for q in qs if q.get("section", "").endswith(("題", "題組"))]
        qs = real or [q for q in qs if re.search(r"[？?＿_]|[(（][A-EＡ-Ｅ][)）]", q["text"])]
        qs = [q for q in qs if usable_example(q)]
        if not qs:
            continue
        step = max(1, len(qs) // per)
        for q in qs[::step][:per]:
            picked.append({**q, "source": f"{catalog()['publisher']}{paper.get('year', '')} {paper['series']}：{paper['name']}"})
    return picked[:count]


def word_bank(db, unit: dict) -> list[dict]:
    """國文：這一課出版社試卷（課次卷）的「國字注音」「注釋」大題，一題一題抓出來（題目＋標準答案）。
    出題時列給 AI 挑（老師說：注釋考課本下方的注釋，字音字形考課本有注音、有注釋的重點字，考卷上通常都找得到），
    存題前程式再對答案（services/zh_words.py）。不是國文、試卷讀不到就回空陣列（照原本的方式出題）。"""
    if unit.get("subject") != "國文":
        return []
    out: list[dict] = []
    for paper in unit.get("exams") or []:
        try:
            text = file_text(db, paper["id"], "exam", paper["name"])
        except DriveError as e:
            log.warning("試卷 %s 讀不到：%s", paper["name"], e)
            continue
        source = f"{catalog()['publisher']}{paper.get('year', '')} {paper['series']}"
        have = {(b["type"], b["q"]) for b in out}
        out += [b for b in parse_bank(text, source) if (b["type"], b["q"]) not in have]
    return out


def _book_rank(book: str) -> int:
    """「1上」→ 0、「1下」→ 1、「2上」→ 2…（找別冊的文章時，先找年級接近的）"""
    m = re.match(r"(\d)([上下])", book or "")
    return (int(m.group(1)) - 1) * 2 + (m.group(2) == "下") if m else 99


def outside_texts(db, unit: dict, limit: int = 6) -> list[dict]:
    """國文閱讀題組可以用的課外文章：出版社試卷題組裡註明出處的真實作品（services/zh_passages.py）。
    老師說考卷的題組都是找課外的真實作品，不會自己寫，所以 AI 只能從這裡挑。
    先放這一課試卷的文章，不夠再找同一冊、年級接近的其他課；別課的只用已經下載過的（不為了這個另外下載）。"""
    from services.zh_passages import parse_passages
    if unit.get("subject") != "國文":
        return []
    here = _book_rank(unit.get("book"))
    others = sorted((u for u in catalog()["units"] if u.get("subject") == "國文" and u["unit_id"] != unit["unit_id"]),
                    key=lambda u: (abs(_book_rank(u.get("book")) - here), _book_rank(u.get("book")), u.get("order") or 0))
    out: list[dict] = []

    def add(u: dict, paper: dict, text: str) -> bool:
        for p in parse_passages(text or ""):
            if all(p["text"] != o["text"] for o in out):
                out.append({**p, "from": f"{catalog()['publisher']}{paper.get('year', '')} {u['label']} {paper['series']}"})
            if len(out) >= limit:
                return True
        return False

    for paper in unit.get("exams") or []:
        try:
            text = file_text(db, paper["id"], "exam", paper["name"])
        except DriveError as e:
            log.warning("試卷 %s 讀不到：%s", paper["name"], e)
            continue
        if add(unit, paper, text):
            return out
    # 別課：一冊查一次資料庫（線上資料庫在 Supabase，不要一課一課查，也不要一次把全部的試卷都拿回來）
    for book in dict.fromkeys(u.get("book") for u in others):
        group = [u for u in others if u.get("book") == book]
        ids = [p["id"] for u in group for p in u.get("exams") or []]
        cached = dict(db.query(CurriculumFileEntity.drive_id, CurriculumFileEntity.text)
                      .filter(CurriculumFileEntity.drive_id.in_(ids)).all()) if ids else {}
        for u in group:
            for paper in u.get("exams") or []:
                if add(u, paper, cached.get(paper["id"])):
                    return out
    return out
