# ======================================================================
# 檔案：backend-py/routers/materials.py
# 這是什麼：教材庫的 REST API（老師端「教材庫」頁用）：上傳教材、從 Google 雲端匯入、改科目年級、刪除。
#          上傳時用 scan_service 把 PDF／Word 轉成文字存進資料庫，之後 library MCP server 才查得到內容。
# 注意：這裡是一般的 REST API，不是 MCP 工具，所以沒有經過 security.py 的檢查（見報告建議）。
# 對應課程（PPT）：【第 12 週 P10】傳統 RAG 的資料準備（把文件變成可檢索的文字）
# ======================================================================
import logging
import re
from pathlib import Path
from uuid import UUID
from fastapi import APIRouter, Depends, HTTPException, UploadFile, File, Form
from fastapi.responses import Response, StreamingResponse
from pydantic import BaseModel
from sqlalchemy.orm import Session
from database import get_db
from models import ExamEntity, MaterialEntity
from services.scan_service import ScanService
from services import file_store
from routers.owner import current_teacher

logger = logging.getLogger(__name__)
from services.errors import user_message

router = APIRouter()
_scan = ScanService()

# 上傳的原始檔留一份（上課時要照原本的版面一頁一頁顯示，只有文字會看不到圖和排版）
# 存在哪裡見 services/file_store.py（網站：Supabase Storage；本機：uploads/materials）
# 上課可以直接顯示的格式：PDF 和圖片；Word、文字檔上課時顯示轉出來的文字
VIEW_EXTS = {".pdf": "application/pdf", ".png": "image/png", ".jpg": "image/jpeg",
             ".jpeg": "image/jpeg", ".webp": "image/webp"}


def _mine(db: Session, material_id: UUID, teacher: str) -> MaterialEntity:
    """只找得到自己的教材；別人的一律當作不存在（不透露有這份）。"""
    m = db.query(MaterialEntity).filter(MaterialEntity.id == material_id, MaterialEntity.teacher_id == teacher).first()
    if not m:
        raise HTTPException(status_code=404, detail="教材不存在")
    return m


def _original(m: MaterialEntity) -> str | None:
    """原始檔的檔名（「教材 id＋副檔名」）；沒有原始檔回 None。"""
    if m.file_name:
        return m.file_name
    # 以前的教材沒記檔名，只存在本機 uploads：每種副檔名找一次
    for ext in VIEW_EXTS:
        if file_store.local_exists(f"{m.id.hex}{ext}"):
            return f"{m.id.hex}{ext}"
    return None


def _store(m: MaterialEntity, ext: str, raw: bytes) -> None:
    """存原始檔並記下檔名；存不進去就算了（教材還是能用，卡片上會出現「補上原始 PDF」）。"""
    name = f"{m.id.hex}{ext}"
    try:
        file_store.save(name, raw, VIEW_EXTS[ext])
        m.file_name = name
    except Exception as e:
        logger.warning("原始檔存檔失敗：%s", e)


# ---- 從檔名猜科目和年級（例如「05_115國中自然1上附錄本」→ 自然、國一）----
# 老師從雲端一次選很多份教材時，不用一份一份設定；猜錯可以在教材庫改。
# 老師一次匯入很多份教材時，從檔名猜科目／年級（猜錯可以在教材庫改）
_SUBJECT_WORDS = [
    ("國文", ["國文", "國語", "語文"]),
    ("英文", ["英文", "英語", "english"]),
    ("數學", ["數學", "math"]),
    ("社會", ["社會", "歷史", "地理", "公民"]),
    ("自然", ["自然", "理化", "生物", "物理", "化學", "地科", "地球科學"]),
]
_GRADE_BY_NUM = {"1": "國一", "2": "國二", "3": "國三", "七": "國一", "八": "國二", "九": "國三"}


def guess_subject(text: str) -> str | None:
    t = (text or "").lower()
    for subject, words in _SUBJECT_WORDS:
        if any(w in t for w in words):
            return subject
    return None


def guess_grade(text: str) -> str | None:
    import re
    t = text or ""
    if m := re.search(r"國([一二三])", t):
        return "國" + m.group(1)
    if m := re.search(r"([七八九])年級", t):
        return _GRADE_BY_NUM[m.group(1)]
    if m := re.search(r"(?<!\d)([123])\s*[上下]", t):  # 1上、2下：國中第幾冊
        return _GRADE_BY_NUM[m.group(1)]
    return None


# 考卷還是一般教材：檔名有「考卷、試卷、測驗、小考、段考、模擬考、評量、卷」就當考卷（習作、講義不算）。猜錯老師可以在教材庫改。
KINDS = ("material", "exam")
_EXAM_WORDS = ("考卷", "試卷", "試題", "測驗", "小考", "段考", "月考", "期中考", "期末考", "模擬考", "會考", "評量", "隨堂卷", "練習卷", "卷")


def guess_kind(text: str) -> str:
    t = text or ""
    return "exam" if any(w in t for w in _EXAM_WORDS) else "material"


def _material_out(m: MaterialEntity) -> dict:
    return {
        "id": str(m.id),
        "filename": m.filename,
        "subject": m.subject,
        "grade": m.grade,
        "kind": m.kind or guess_kind(m.filename),
        "answerKey": m.answer_key or None,
        "contentPreview": (m.content or "")[:200],
        "contentLength": len(m.content or ""),
        "fileSize": m.file_size,
        "createdAt": m.created_at.isoformat() if m.created_at else None,
        "source": m.source or "upload",
        "driveFileId": m.drive_file_id,
        "mimeType": m.mime_type,
        "hasFile": _original(m) is not None,
    }


@router.get("")
def list_materials(db: Session = Depends(get_db), teacher: str = Depends(current_teacher)):
    items = db.query(MaterialEntity).filter(MaterialEntity.teacher_id == teacher).order_by(MaterialEntity.created_at.desc()).all()
    # 以前匯入、還沒有科目的教材，順便從檔名猜一次
    changed = False
    for m in items:
        if not m.subject and (g := guess_subject(m.filename)):
            m.subject, changed = g, True
        if not m.grade and (g := guess_grade(m.filename)):
            m.grade, changed = g, True
        if not m.kind:
            m.kind, changed = guess_kind(m.filename), True
    if changed:
        db.commit()
    return [_material_out(m) for m in items]


def _rescan_if_old(m: MaterialEntity, db: Session):
    """舊版讀 PDF 沒處理直排課本，內容很亂（字跟字之間有空白、夾著排版檔名 .indd、句子被拆散）。
    打開教材時如果看起來是舊版讀的，而且原始 PDF 還在，就用新版重讀一次存回去，老師不用重新上傳。"""
    content = m.content or ""
    looks_old = ".indd" in content or len(re.findall(r"[\u4e00-\u9fff] [\u4e00-\u9fff] [\u4e00-\u9fff]", content)) > 20
    # 英文課本舊版讀法：粗體字讀成「amam isis YouYou」、文法表格散掉；新版照位置一列一列讀
    looks_old = looks_old or (_scan._mostly_english(content)
                              and len(re.findall(r"\b([A-Za-z]{2,6})\1\b", content)) >= 3)
    name = _original(m)
    if not looks_old or not name or not name.endswith(".pdf"):
        return
    try:
        raw = file_store.load(name)
        if raw is None:
            return
        new = _scan.analyze_document(raw, m.filename or "x.pdf", full=True)
        if new.strip():
            m.content = new
            db.commit()
    except Exception:   # 重讀失敗就維持原本的內容，不影響老師使用
        db.rollback()


@router.get("/{material_id}/content")
def get_material_content(material_id: UUID, db: Session = Depends(get_db), teacher: str = Depends(current_teacher)):
    m = _mine(db, material_id, teacher)
    _rescan_if_old(m, db)
    return {"id": str(m.id), "filename": m.filename, "subject": m.subject, "grade": m.grade,
            "content": m.content or "", "source": m.source or "upload",
            "driveFileId": m.drive_file_id, "mimeType": m.mime_type}


@router.get("/{material_id}/file")
def get_material_file(material_id: UUID, db: Session = Depends(get_db), teacher: str = Depends(current_teacher)):
    """原始檔（PDF／圖片），上課頁用來照原本的版面顯示。舊教材當初沒留原檔，會回 404，上課頁改顯示文字。"""
    m = db.query(MaterialEntity).filter(MaterialEntity.id == material_id, MaterialEntity.teacher_id == teacher).first()
    name = _original(m) if m else None
    data = file_store.load(name) if name else None
    if data is None:
        raise HTTPException(status_code=404, detail="這份教材沒有原始檔")
    return Response(data, media_type=VIEW_EXTS[Path(name).suffix.lower()], headers={"Cache-Control": "no-cache"})


# 【讀圖出題】課本單元的原始 PDF（出版社公開雲端）：智能出題選課本單元時，前端要畫出課本頁面、請 AI 看課本裡的圖，
# 考卷附的是課本原圖（裁下來）。瀏覽器不能直接下載 Google 雲端的檔案（跨網域），由後端下載後轉給前端；
# 下載過的存在檔案儲存（Supabase），下次不用再下載
@router.get("/curriculum/{unit_id}/file")
def get_curriculum_file(unit_id: str, teacher: str = Depends(current_teacher)):
    from curriculum import store as curriculum
    from curriculum.drive import DriveError, download
    unit = curriculum.find_unit(unit_id)
    if not unit or not (unit.get("textbook") or {}).get("id"):
        raise HTTPException(status_code=404, detail="找不到這個課本單元的原始檔")
    drive_id = unit["textbook"]["id"]
    name = f"curriculum/{re.sub(r'[^A-Za-z0-9_-]', '', drive_id)}.pdf"
    data = file_store.load(name)
    if data is None:
        try:
            data = download(drive_id)
        except DriveError as e:
            raise HTTPException(status_code=502, detail=f"課本原檔下載失敗（{e}），請稍後再試；這次會照一般方式出題")
        if not data.startswith(b"%PDF"):
            raise HTTPException(status_code=404, detail="這個課本單元的原始檔不是 PDF，沒辦法讀圖")
        try:
            file_store.save(name, data, "application/pdf")
        except Exception as e:   # 存不了就算了，這次照樣回傳
            logger.warning("課本原檔存不起來：%s", e)
    # 一次傳回去的話，Cloud Run 不接受超過 32MB 的回應（直接回 500、沒有內容）：課本一章常常 50MB 以上
    # （12/18 實測自然第1章 58MB），分段傳（chunked）就沒有這個限制
    def chunks(step=1 << 20):
        for i in range(0, len(data), step):
            yield data[i:i + step]
    return StreamingResponse(chunks(), media_type="application/pdf", headers={"Cache-Control": "private, max-age=86400"})


class DriveMaterialReq(BaseModel):
    fileId: str
    name: str
    mimeType: str = ""
    sizeBytes: int | None = None
    subject: str = ""
    grade: str = ""
    kind: str = ""


# Google 雲端的教材：只記檔名和雲端檔案 ID，內容不存在後端（老師的檔案留在老師的雲端）
@router.post("/drive")
def add_drive_material(req: DriveMaterialReq, db: Session = Depends(get_db), teacher: str = Depends(current_teacher)):
    """從 Google 雲端匯入：只記檔名和 Drive 檔案 ID，不下載、不存內容。同一個檔案匯入兩次回傳原本那筆。"""
    if not req.fileId.strip():
        raise HTTPException(status_code=400, detail="缺少 Google 雲端檔案 ID")
    old = db.query(MaterialEntity).filter(MaterialEntity.drive_file_id == req.fileId, MaterialEntity.teacher_id == teacher).first()
    if old:
        return _material_out(old)
    mat = MaterialEntity(teacher_id=teacher, filename=req.name or "未命名", subject=req.subject or guess_subject(req.name),
                         grade=req.grade or guess_grade(req.name),
                         kind=req.kind if req.kind in KINDS else guess_kind(req.name),
                         content=None, file_size=req.sizeBytes, source="drive",
                         drive_file_id=req.fileId, mime_type=req.mimeType or None)
    db.add(mat)
    db.commit()
    db.refresh(mat)
    logger.info("已匯入 Google 雲端教材：%s", mat.filename)
    return _material_out(mat)


# 只轉文字、不存檔：Google 雲端教材在瀏覽器下載後，送來這裡轉成文字
@router.post("/extract")
async def extract_text(file: UploadFile = File(...)):
    """把檔案轉成文字後直接回傳，不存檔、不存資料庫（Google 雲端的教材用這個讀）。"""
    raw = await file.read()
    if len(raw) > 20 * 1024 * 1024:
        raise HTTPException(status_code=400, detail="檔案不能超過 20 MB")
    try:
        content = _scan.analyze_document(raw, file.filename or "", full=True)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=user_message(e, "教材讀取失敗，請確認檔案格式或換一個檔案再試。"))
    return {"content": content}


# 上傳教材：轉成文字後存進資料庫
@router.post("/upload")
async def upload_material(
    file: UploadFile = File(...),
    subject: str = Form(""),
    grade: str = Form(""),
    kind: str = Form(""),
    db: Session = Depends(get_db),
    teacher: str = Depends(current_teacher),
):
    raw = await file.read()
    size = len(raw)
    if size > 20 * 1024 * 1024:
        raise HTTPException(status_code=400, detail="檔案不能超過 20 MB")

    ext = Path(file.filename or "").suffix.lower()
    if ext not in VIEW_EXTS and ext not in (".docx", ".txt", ".md"):
        raise HTTPException(status_code=400, detail="不支援的格式，請上傳 PDF、圖片（JPG／PNG）、Word 或文字檔")
    try:
        content = "" if ext in VIEW_EXTS and ext != ".pdf" else _scan.analyze_document(raw, file.filename or "", full=True)
    except Exception as e:
        logger.warning("教材掃描失敗: %s", e)
        content = ""

    mat = MaterialEntity(
        teacher_id=teacher,
        filename=file.filename or "unknown",
        subject=subject or guess_subject(file.filename or ""),
        grade=grade or guess_grade(file.filename or ""),
        kind=kind if kind in KINDS else guess_kind(file.filename or ""),
        content=content,
        file_size=size,
        mime_type=VIEW_EXTS.get(ext) or file.content_type,
    )
    db.add(mat)
    db.commit()
    db.refresh(mat)
    if ext in VIEW_EXTS:
        _store(mat, ext, raw)
        db.commit()
    logger.info("教材已上傳：%s (%d bytes, %d chars)", mat.filename, size, len(content))
    return _material_out(mat)


# 舊教材當初只存了文字：老師補上原始 PDF／圖片，上課時就能照原本的版面顯示
@router.post("/{material_id}/file")
async def attach_material_file(material_id: UUID, file: UploadFile = File(...), db: Session = Depends(get_db), teacher: str = Depends(current_teacher)):
    m = _mine(db, material_id, teacher)
    if m.source == "drive":
        raise HTTPException(status_code=400, detail="雲端教材會直接從 Google 雲端讀原始檔，不用補")
    ext = Path(file.filename or "").suffix.lower()
    if ext not in VIEW_EXTS:
        raise HTTPException(status_code=400, detail="請選 PDF 或圖片（JPG／PNG）")
    raw = await file.read()
    if len(raw) > 20 * 1024 * 1024:
        raise HTTPException(status_code=400, detail="檔案不能超過 20 MB")
    if (old := _original(m)) and old != f"{m.id.hex}{ext}":
        file_store.delete(old)
    _store(m, ext, raw)
    # 原本讀不到文字（例如掃描檔）的話，順便用新檔案再轉一次文字
    if ext == ".pdf" and not (m.content or "").strip():
        try:
            m.content = _scan.analyze_document(raw, file.filename or "", full=True)
        except Exception as e:
            logger.warning("教材掃描失敗: %s", e)
    m.mime_type = VIEW_EXTS[ext]
    m.file_size = len(raw)
    db.commit()
    return _material_out(m)


class MaterialPatch(BaseModel):
    subject: str | None = None
    grade: str | None = None
    kind: str | None = None


@router.patch("/{material_id}")
def update_material(material_id: UUID, req: MaterialPatch, db: Session = Depends(get_db), teacher: str = Depends(current_teacher)):
    """老師在教材庫改科目或年級（檔名猜錯的時候）。"""
    m = _mine(db, material_id, teacher)
    if req.subject is not None:
        m.subject = req.subject or None
    if req.grade is not None:
        m.grade = req.grade or None
    if req.kind is not None:
        if req.kind not in KINDS:
            raise HTTPException(status_code=400, detail="類別只能是教材或考卷")
        m.kind = req.kind
    db.commit()
    return _material_out(m)


# ---- 出題的結果存成一份考卷（放進教材庫的「考卷」）----
# 學生看的內容只有題目和選項（不放答案）；答案另外存成答案卡，備課選這份考卷就直接帶入。
_SECTION_OF = {  # 出題的題型 → 考卷上的大題、答案卡的題型
    "single": ("選擇題", "choice"), "multiple": ("多選題", "fill"), "fill": ("填充題", "fill"),
    "calculation": ("計算題", "manual"), "short": ("問答題", "manual"),
}
_ORDER = ["single", "multiple", "fill", "calculation", "short"]
_CN = "一二三四五六七八九十"


class ExamsToPaperReq(BaseModel):
    examIds: list[str]
    title: str = ""


def _choice_letter(e: ExamEntity) -> str:
    a = (e.answer_text or "").strip().upper()
    m = re.match(r"^\(?([A-E])\)?", a)
    return m.group(1) if m else ""


def _paper(exams: list[ExamEntity], title: str) -> tuple[str, list[dict]]:
    """排成考卷文字（學生看的，沒有答案）和答案卡。同一題型放在同一大題，題號每一大題從 1 開始。"""
    lines, sections = [title, ""], []
    groups: dict[str, list[ExamEntity]] = {}
    for e in exams:
        groups.setdefault(e.question_type if e.question_type in _SECTION_OF else "short", []).append(e)
    for t in [x for x in _ORDER if x in groups]:
        name, card_type = _SECTION_OF[t]
        sec_name = f"{_CN[len(sections)] if len(sections) < 10 else len(sections) + 1}、{name}"
        lines.append(sec_name)
        items = []
        for i, e in enumerate(groups[t], 1):
            lines.append(f"{i}. {(e.stem_text or '').strip()}")
            for opt in e.options_data or []:
                lines.append(f"   {opt}")
            lines.append("")
            if card_type == "choice":
                ans = _choice_letter(e)
            elif e.answers_data:
                ans = "/".join(str(x) for x in e.answers_data if str(x).strip())
            else:
                ans = (e.answer_text or "").strip()
            items.append({"n": str(i), "type": card_type, "answer": ans[:200], "pos": None})
        sections.append({"name": sec_name, "items": items})
    return "\n".join(lines).strip() + "\n", sections


@router.post("/from-exams")
def save_exams_as_paper(req: ExamsToPaperReq, db: Session = Depends(get_db), teacher: str = Depends(current_teacher)):
    """把題庫裡選的題目存成教材庫的一份考卷（kind=exam），附答案卡。只能用自己的題目。"""
    ids = []
    for x in req.examIds[:200]:
        try:
            ids.append(UUID(str(x)))
        except ValueError:
            continue
    rows = db.query(ExamEntity).filter(ExamEntity.id.in_(ids), ExamEntity.teacher_id == teacher).all() if ids else []
    if not rows:
        raise HTTPException(status_code=404, detail="找不到這些題目")
    order = {i: n for n, i in enumerate(ids)}
    rows.sort(key=lambda e: (e.batch_order if e.batch_order is not None else 10 ** 6, order.get(e.id, 0)))
    first = rows[0]
    # 主題常常是課本檔名（例如「04-114國中國文1上課本-L03母親的教誨(114f242105)」）：拿掉前面的編號和括號裡的檔案代碼
    topic = re.sub(r"^\d+[-_ ]+|\([0-9a-zA-Z]{6,}\)|\.pdf$", "", (first.topic or "").strip()).strip()
    title = (req.title or "").strip()[:200] or f"{first.subject or ''}{'・' + topic if topic else ''} 練習卷".strip("・ ")
    content, sections = _paper(rows, title)
    mat = MaterialEntity(teacher_id=teacher, filename=title, subject=first.subject or guess_subject(title),
                         grade=first.grade or guess_grade(title), content=content, file_size=len(content.encode()),
                         mime_type="text/plain", kind="exam", answer_key=sections)
    db.add(mat)
    db.commit()
    db.refresh(mat)
    return _material_out(mat)


@router.delete("/{material_id}")
def delete_material(material_id: UUID, db: Session = Depends(get_db), teacher: str = Depends(current_teacher)):
    m = _mine(db, material_id, teacher)
    if name := _original(m):
        file_store.delete(name)
    db.delete(m)
    db.commit()
    return {"ok": True}
