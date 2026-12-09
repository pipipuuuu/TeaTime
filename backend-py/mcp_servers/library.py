# ======================================================================
# 檔案：backend-py/mcp_servers/library.py
# 這是什麼：Textbook Library MCP Server（教材庫）。讓 AI 自己「查」教材，而不是把整本課本塞進 prompt。
#          這個 server 就是 TeaTime 的 MCP-RAG：Retrieval（找教材、找課次）→ 給 AI → AI 依教材出題／回答。
# 誰會用到：AI 助理、questions server（出題前先取教材範圍）、星星助教
# 提供的能力：
#   Tools    ：search_materials（搜尋）、list_lessons（看有哪幾課）、get_material（只讀需要的課，太長會分頁）
#              課本單元（康軒，公開雲端資料夾，資料層在 backend-py/curriculum/）：
#              list_curriculum（科目 → 冊別 → 單元）、get_unit（一個單元的課本內容＋原檔來源）、
#              get_exam_examples（同單元出版社試卷的題目，只給出題當命題範例）
#   Resource ：library://material/{material_id}（教材全文）、curriculum://unit/{unit_id}（課本單元）
# 對應課程（PPT）：
#   【第 12 週 P3】RAG 三步驟：檢索 Retrieval → 增強 Augmentation → 生成 Generation
#   【第 12 週 P15 Pillar 2】標準化檢索：不管教材是上傳的還是 Google 雲端的，client 都用同一個 tools/call
#   【第 12 週 P16 Pillar 4】來源追溯：結果帶 material_id、title、found／missing，AI 回答可以引用出處
#   【第 12 週 P44】多階段檢索（由粗到細）：search_materials → list_lessons → get_material
#   【第 7 週 P14–P17、第 10 週 P12】情境管理：只拿需要的那幾課，不浪費 token，也不會被截斷
#   【第 6 週 P16–P17】漸進揭露：先給摘要，需要再拿全文；太長就分頁（next_offset）
# ======================================================================
"""Textbook Library Server：讓 AI 自己查教材，而不是由程式先截一段塞進 prompt。

System 1 的問題（Verification Log 國文 Case 1）：程式把整冊課本濃縮成 4000 字再給 AI，
〈論語選〉剛好被丟掉，AI 只好拿別課的內容出題，還說是論語選的內容。
這個 server 的做法：
  - search_materials：先找到教材、知道哪幾課有提到關鍵字
  - list_lessons：看這份教材分成哪幾課
  - get_material：只拿需要的那幾課；太長就分頁，回傳 next_offset，不會偷偷截掉
"""
from typing import Optional

from mcp.server.mcpserver import Context, MCPServer

from curriculum import store as curriculum
from curriculum.drive import DriveError
from models import EnrollmentEntity, MaterialEntity
from services.range_service import list_lessons as split_lessons, select_range

from .common import (INVALID_PARAMS, NOT_FOUND, RANGE_NOT_FOUND, SOURCE_UNAVAILABLE, db_session, fail, load_material,
                     material_text, meta)
from .security import STUDENT, TEACHER, ToolGuard, student_of

# 【第 10 週 P12 上下文載入瓶頸】一次最多回 12000 字，超過就分頁
MAX_PAGE = 12000  # get_material 一次最多回多少字

mcp = MCPServer(
    "TeaTime Textbook Library",
    instructions="查詢教材。兩種來源："
                 "(1) 課本單元（康軒國中五科）：list_curriculum 看科目、冊別、單元 → get_unit 讀單元內容 → "
                 "get_exam_examples 拿出版社試卷當命題範例（只學風格，不可照抄）；"
                 "(2) 老師上傳的教材：search_materials 找教材 → list_lessons 看有哪幾課 → get_material 指定 range 只讀需要的課，不要讀整冊。",
)
guard = ToolGuard("library")


# 【第 9 週 P20 情境式授權】看得到誰的教材：老師只看自己的；學生看教自己的老師的
def _owners(db, actor) -> list[str]:
    if actor.role == "teacher":
        return [actor.id]
    me = student_of(db, actor)
    if not me:
        return []
    return [r.teacher_id for r in db.query(EnrollmentEntity.teacher_id).filter(EnrollmentEntity.student_id == me.id).distinct()]


def _load(db, actor, material_id: str) -> MaterialEntity:
    m = load_material(db, material_id)
    if m.teacher_id not in _owners(db, actor):  # 別人的教材：當作找不到，不透露有這份
        raise fail(NOT_FOUND, f"找不到教材 {material_id}", "先呼叫 search_materials 取得正確的 material_id")
    return m


def _summary(m: MaterialEntity) -> dict:
    return {"id": str(m.id), "title": m.filename, "subject": m.subject, "grade": m.grade, "chars": len(m.content or ""),
            "source": m.source or "upload", "kind": m.kind or "material"}


# 【第 12 週 P44 多階段檢索 第 1 步】先找到是哪一份教材、哪幾課有提到關鍵字（matched）
@guard.tool(mcp, roles=TEACHER + STUDENT)
def search_materials(query: str, ctx: Context, subject: Optional[str] = None) -> dict:
    """用關鍵字或科目搜尋教材。query 可以是課名（論語選）、課次（第3課）、觀念（一元一次方程式），填 * 列出全部。
    每份教材會附上 matched：在哪幾課找到這個關鍵字。"""
    with guard.check(ctx) as actor, db_session() as db:
        q = (query or "").strip()
        if not q:
            raise fail(INVALID_PARAMS, "query 不能是空的", "想列出全部教材請填 *")
        rows = (db.query(MaterialEntity).filter(MaterialEntity.teacher_id.in_(_owners(db, actor)))
                .order_by(MaterialEntity.created_at.desc()).all())
        out = []
        for m in rows:
            if subject and m.subject != subject:
                continue
            if q == "*":
                out.append(_summary(m))
                continue
            matched = select_range(m.content or "", q).found if m.content else []
            if matched or q in (m.filename or ""):
                out.append({**_summary(m), "matched": matched})
    return {"materials": out, **meta("library", total=len(out))}


# 【第 12 週 P44 第 2 步】看這份教材分成哪幾課，讓 AI 決定要讀哪一課
@guard.tool(mcp, roles=TEACHER + STUDENT)
def list_lessons(material_id: str, ctx: Context) -> dict:
    """列出一份教材分成哪幾課（課次、課名、字數），讓 AI 決定要讀哪一課。"""
    with guard.check(ctx) as actor, db_session() as db:
        m = _load(db, actor, material_id)
        lessons = split_lessons(material_text(m))
        return {"material": _summary(m), "lessons": lessons,
                **meta("library", note="" if lessons else "這份教材沒有「第 N 課」標題，請用觀念關鍵字當 range")}


# 【第 12 週 P44 第 3 步、第 6 週 P17 漸進揭露】只讀指定範圍；找不到時回 RANGE_NOT_FOUND，
# hint 列出教材裡真的有的課（讓 AI 修正，而不是自己編一課出來）
@guard.tool(mcp, roles=TEACHER + STUDENT)
def get_material(material_id: str, ctx: Context, range: str = "", offset: int = 0, max_chars: int = 6000) -> dict:
    """讀取教材內容。range 填課次、課名或觀念（例如「第3課」「論語選」），只回那部分；留空回整份。
    內容比 max_chars 長時會分頁：truncated 為 true，用 next_offset 再呼叫一次讀下一頁。"""
    with guard.check(ctx) as actor, db_session() as db:
        if offset < 0 or max_chars <= 0:
            raise fail(INVALID_PARAMS, "offset 不能是負數，max_chars 要大於 0")
        max_chars = min(max_chars, MAX_PAGE)
        m = _load(db, actor, material_id)
        text, found, missing = material_text(m), [], []
        if range.strip():
            r = select_range(text, range)
            if not r.text:
                names = "、".join(l["lesson"] + (f"〈{l['title']}〉" if l["title"] else "") for l in split_lessons(text)[:12])
                raise fail(RANGE_NOT_FOUND, f"教材裡找不到「{'、'.join(r.missing) or range}」",
                           f"這份教材有：{names}" if names else "這份教材沒有課次標題，改用觀念關鍵字")
            text, found, missing = r.text, r.found, r.missing
        page = text[offset:offset + max_chars]
        end = offset + len(page)
        return {
            "material_id": str(m.id), "title": m.filename, "range": range, "found": found, "missing": missing,
            "text": page, "offset": offset, "total_chars": len(text),
            # 【第 7 週 P16】不偷偷截斷：明確告訴 AI 還有沒有下一頁
            "truncated": end < len(text), "next_offset": end if end < len(text) else None,
            **meta("library"),
        }


# 【第 5 週 P11–P13 Resource】教材全文用 URI 讀（給能讀 resource 的 client，例如 Claude Desktop）
@mcp.resource("library://material/{material_id}", mime_type="text/plain")
def material_resource(material_id: str) -> str:
    """教材全文（給能讀 resource 的 client，例如 Claude Desktop）。"""
    with db_session() as db:
        return material_text(load_material(db, material_id))


# ======================================================================
# 課本單元（出版社公開教材）：科目 → 年級冊別 → 單元
# 老師出題時選「數學／國一上／1-1 負數與數線」，AI 拿到的就是那一課的課本內容，不用自己上傳。
# 資料層在 curriculum/store.py（第一次用到才從出版社的公開雲端下載，之後讀資料庫）。
# 【第 12 週 P44 多階段檢索】list_curriculum（目錄）→ get_unit（單元內容）→ get_exam_examples（命題範例）
# ======================================================================

def _unit_or_fail(unit_id: str) -> dict:
    unit = curriculum.find_unit((unit_id or "").strip())
    if not unit:
        raise fail(NOT_FOUND, f"找不到課本單元 {unit_id}", "先呼叫 list_curriculum（帶 subject、grade）取得正確的 unit_id")
    return unit


def _unit_summary(u: dict, cached: set) -> dict:
    return {"unit_id": u["unit_id"], "label": u["label"], "code": u["code"], "title": u["title"], "part": u["part"],
            "subject": u["subject"], "grade": u["grade"], "semester": u["semester"],
            "has_examples": bool(u["exams"]), "downloaded": u["textbook"]["id"] in cached}


# 【第 6 週 P16 漸進揭露】不帶參數只回「有哪幾冊」；指定科目＋年級才回單元清單，結果不會一次塞爆
@guard.tool(mcp, roles=TEACHER + STUDENT)
def list_curriculum(ctx: Context, subject: Optional[str] = None, grade: Optional[str] = None,
                    semester: Optional[str] = None) -> dict:
    """課本單元目錄（康軒國中國文、英文、數學、自然、社會）。
    不帶參數：列出有哪些科目、哪幾冊（國一上、國一下…）。
    帶 subject（例如 數學）和 grade（國一、國二、國三，也可以寫「國一上」）：列出那幾冊的單元，每個單元有 unit_id，
    出題用 questions 的 generate_exam（unit_ids）、讀內容用 get_unit。"""
    with guard.check(ctx):
        if semester and semester not in ("上", "下"):
            raise fail(INVALID_PARAMS, "semester 只能是「上」或「下」")
        cat = curriculum.catalog()
        subjects = list(dict.fromkeys(u["subject"] for u in cat["units"]))
        cat_order = subjects.index
        books: dict = {}
        for u in curriculum.units(subject):
            key = (u["subject"], u["grade"], u["semester"])
            books.setdefault(key, 0)
            books[key] += 1
        out = {"publisher": cat["publisher"], "school_year": cat["school_year"],
               "subjects": subjects,
               "books": [{"subject": s, "grade": g, "semester": m, "label": f"{g}{m}", "units": n}
                         for (s, g, m), n in sorted(books.items(), key=lambda kv: (  # 國一上、國一下、國二上…
                             cat_order(kv[0][0]), "一二三".find(kv[0][1][-1:]), kv[0][2] != "上"))]}
        if subject and grade:
            us = curriculum.units(subject, grade, semester)
            if not us:
                raise fail(NOT_FOUND, f"目錄裡沒有 {subject} {grade}{semester or ''}",
                           "不帶參數呼叫 list_curriculum 看有哪些科目和冊別")
            with db_session() as db:
                cached = curriculum.cached_ids(db, [u["textbook"]["id"] for u in us])
            out["units"] = [_unit_summary(u, cached) for u in us]
    return {**out, **meta("library", source_detail=f"{cat['publisher']} {cat['school_year']} 學年課本（公開雲端資料夾）")}


# 【第 12 週 P3 Retrieval、P16 來源追溯】一個單元的課本內容；太長就分頁（和 get_material 一樣不偷偷截斷）
@guard.tool(mcp, roles=TEACHER + STUDENT)
def get_unit(unit_id: str, ctx: Context, offset: int = 0, max_chars: int = 6000) -> dict:
    """讀一個課本單元的內容（課本學生版轉成的文字）。unit_id 從 list_curriculum 拿。
    第一次讀某個單元會從出版社的公開雲端下載（要等幾秒），之後直接讀資料庫。
    內容比 max_chars 長時會分頁：truncated 為 true，用 next_offset 再呼叫一次讀下一頁。"""
    with guard.check(ctx):
        if offset < 0 or max_chars <= 0:
            raise fail(INVALID_PARAMS, "offset 不能是負數，max_chars 要大於 0")
        max_chars = min(max_chars, MAX_PAGE)
        unit = _unit_or_fail(unit_id)
        with db_session() as db:
            try:
                text = curriculum.unit_text(db, unit)
            except DriveError as e:
                raise fail(SOURCE_UNAVAILABLE, f"「{unit['label']}」的課本下載失敗：{e}", "稍後再試一次")
        page = text[offset:offset + max_chars]
        end = offset + len(page)
        return {"unit_id": unit["unit_id"], "label": unit["label"], "subject": unit["subject"], "grade": unit["grade"],
                "semester": unit["semester"], "text": page, "offset": offset, "total_chars": len(text),
                "truncated": end < len(text), "next_offset": end if end < len(text) else None,
                "source": curriculum.source_of(unit), **meta("library")}


# 【第 11 週 P44 專業分工、第 12 週 P49 品質】出版社試卷的題目，給 AI 學「出題風格」（題型、難度、問法），不是拿來抄。
# 試卷是教用版（含答案），所以只給老師用，學生（星星助教）呼叫會被擋。
@guard.tool(mcp, roles=TEACHER)
def get_exam_examples(unit_id: str, ctx: Context, count: int = 6) -> dict:
    """這個單元的出版社試卷題目（教用版，含答案），從整份卷平均挑 count 題，當作 AI 出題的「命題範例」：
    只參考題型、難度、問法，出新題時不可以照抄（generate_exam 會用程式檢查有沒有照抄）。
    沒有配到試卷的單元回傳空陣列。"""
    with guard.check(ctx):
        if not 1 <= count <= 12:
            raise fail(INVALID_PARAMS, "count 要在 1 到 12 之間")
        unit = _unit_or_fail(unit_id)
        with db_session() as db:
            examples = curriculum.exam_examples(db, unit, count)
        return {"unit_id": unit["unit_id"], "label": unit["label"], "examples": examples,
                "papers": [{"name": e["name"], "series": e["series"], "year": e.get("year")} for e in unit["exams"]],
                **meta("library", usage="style_reference_only", note="" if examples else "這個單元沒有可用的出版社試卷")}


# 【第 5 週 P11 Resource】課本單元全文也可以用 URI 讀
@mcp.resource("curriculum://unit/{unit_id}", mime_type="text/plain")
def unit_resource(unit_id: str) -> str:
    """課本單元全文（康軒課本學生版轉成的文字）。"""
    unit = _unit_or_fail(unit_id)
    with db_session() as db:
        return curriculum.unit_text(db, unit)


if __name__ == "__main__":
    from .seed import init_db
    init_db()
    mcp.run()  # stdio
