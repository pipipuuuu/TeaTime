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
from fastapi.responses import Response
from pydantic import BaseModel
from sqlalchemy.orm import Session
from database import get_db
from models import MaterialEntity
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


def _material_out(m: MaterialEntity) -> dict:
    return {
        "id": str(m.id),
        "filename": m.filename,
        "subject": m.subject,
        "grade": m.grade,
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
    if changed:
        db.commit()
    return [_material_out(m) for m in items]


def _rescan_if_old(m: MaterialEntity, db: Session):
    """舊版讀 PDF 沒處理直排課本，內容很亂（字跟字之間有空白、夾著排版檔名 .indd、句子被拆散）。
    打開教材時如果看起來是舊版讀的，而且原始 PDF 還在，就用新版重讀一次存回去，老師不用重新上傳。"""
    content = m.content or ""
    looks_old = ".indd" in content or len(re.findall(r"[\u4e00-\u9fff] [\u4e00-\u9fff] [\u4e00-\u9fff]", content)) > 20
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


class DriveMaterialReq(BaseModel):
    fileId: str
    name: str
    mimeType: str = ""
    sizeBytes: int | None = None
    subject: str = ""
    grade: str = ""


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


@router.patch("/{material_id}")
def update_material(material_id: UUID, req: MaterialPatch, db: Session = Depends(get_db), teacher: str = Depends(current_teacher)):
    """老師在教材庫改科目或年級（檔名猜錯的時候）。"""
    m = _mine(db, material_id, teacher)
    if req.subject is not None:
        m.subject = req.subject or None
    if req.grade is not None:
        m.grade = req.grade or None
    db.commit()
    return _material_out(m)


@router.delete("/{material_id}")
def delete_material(material_id: UUID, db: Session = Depends(get_db), teacher: str = Depends(current_teacher)):
    m = _mine(db, material_id, teacher)
    if name := _original(m):
        file_store.delete(name)
    db.delete(m)
    db.commit()
    return {"ok": True}
