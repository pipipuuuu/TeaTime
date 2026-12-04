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

from models import MaterialEntity
from services.range_service import list_lessons as split_lessons, select_range

from .common import INVALID_PARAMS, RANGE_NOT_FOUND, db_session, fail, load_material, material_text, meta
from .security import STUDENT, TEACHER, ToolGuard

MAX_PAGE = 12000  # get_material 一次最多回多少字

mcp = MCPServer(
    "TeaTime Textbook Library",
    instructions="查詢老師上傳的教材。出題前先用 search_materials 找教材，再用 list_lessons 看有哪幾課，"
                 "最後用 get_material 指定 range 只讀需要的課，不要讀整冊。",
)
guard = ToolGuard("library")


def _summary(m: MaterialEntity) -> dict:
    return {"id": str(m.id), "title": m.filename, "subject": m.subject, "grade": m.grade, "chars": len(m.content or ""),
            "source": m.source or "upload"}


@guard.tool(mcp, roles=TEACHER + STUDENT)
def search_materials(query: str, ctx: Context, subject: Optional[str] = None) -> dict:
    """用關鍵字或科目搜尋教材。query 可以是課名（論語選）、課次（第3課）、觀念（一元一次方程式），填 * 列出全部。
    每份教材會附上 matched：在哪幾課找到這個關鍵字。"""
    with guard.check(ctx), db_session() as db:
        q = (query or "").strip()
        if not q:
            raise fail(INVALID_PARAMS, "query 不能是空的", "想列出全部教材請填 *")
        rows = db.query(MaterialEntity).order_by(MaterialEntity.created_at.desc()).all()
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


@guard.tool(mcp, roles=TEACHER + STUDENT)
def list_lessons(material_id: str, ctx: Context) -> dict:
    """列出一份教材分成哪幾課（課次、課名、字數），讓 AI 決定要讀哪一課。"""
    with guard.check(ctx), db_session() as db:
        m = load_material(db, material_id)
        lessons = split_lessons(material_text(m))
        return {"material": _summary(m), "lessons": lessons,
                **meta("library", note="" if lessons else "這份教材沒有「第 N 課」標題，請用觀念關鍵字當 range")}


@guard.tool(mcp, roles=TEACHER + STUDENT)
def get_material(material_id: str, ctx: Context, range: str = "", offset: int = 0, max_chars: int = 6000) -> dict:
    """讀取教材內容。range 填課次、課名或觀念（例如「第3課」「論語選」），只回那部分；留空回整份。
    內容比 max_chars 長時會分頁：truncated 為 true，用 next_offset 再呼叫一次讀下一頁。"""
    with guard.check(ctx), db_session() as db:
        if offset < 0 or max_chars <= 0:
            raise fail(INVALID_PARAMS, "offset 不能是負數，max_chars 要大於 0")
        max_chars = min(max_chars, MAX_PAGE)
        m = load_material(db, material_id)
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
            "truncated": end < len(text), "next_offset": end if end < len(text) else None,
            **meta("library"),
        }


@mcp.resource("library://material/{material_id}", mime_type="text/plain")
def material_resource(material_id: str) -> str:
    """教材全文（給能讀 resource 的 client，例如 Claude Desktop）。"""
    with db_session() as db:
        return material_text(load_material(db, material_id))


if __name__ == "__main__":
    from .seed import init_db
    init_db()
    mcp.run()  # stdio
