# ======================================================================
# 檔案：backend-py/routers/materials.py
# 這是什麼：教材庫的 REST API（老師端「教材庫」頁用）：上傳教材、從 Google 雲端匯入、改科目年級、刪除。
#          上傳時用 scan_service 把 PDF／Word 轉成文字存進資料庫，之後 library MCP server 才查得到內容。
# 注意：這裡是一般的 REST API，不是 MCP 工具，所以沒有經過 security.py 的檢查（見報告建議）。
# 對應課程（PPT）：【第 12 週 P10】傳統 RAG 的資料準備（把文件變成可檢索的文字）
# ======================================================================
import logging
from uuid import UUID
from fastapi import APIRouter, Depends, HTTPException, UploadFile, File, Form
from pydantic import BaseModel
from sqlalchemy.orm import Session
from database import get_db
from models import MaterialEntity
from services.scan_service import ScanService

logger = logging.getLogger(__name__)
router = APIRouter()
_scan = ScanService()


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
    }


@router.get("")
def list_materials(db: Session = Depends(get_db)):
    items = db.query(MaterialEntity).order_by(MaterialEntity.created_at.desc()).all()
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


@router.get("/{material_id}/content")
def get_material_content(material_id: UUID, db: Session = Depends(get_db)):
    m = db.query(MaterialEntity).filter(MaterialEntity.id == material_id).first()
    if not m:
        raise HTTPException(status_code=404, detail="教材不存在")
    return {"id": str(m.id), "filename": m.filename, "subject": m.subject, "grade": m.grade,
            "content": m.content or "", "source": m.source or "upload",
            "driveFileId": m.drive_file_id, "mimeType": m.mime_type}


class DriveMaterialReq(BaseModel):
    fileId: str
    name: str
    mimeType: str = ""
    sizeBytes: int | None = None
    subject: str = ""
    grade: str = ""


# Google 雲端的教材：只記檔名和雲端檔案 ID，內容不存在後端（老師的檔案留在老師的雲端）
@router.post("/drive")
def add_drive_material(req: DriveMaterialReq, db: Session = Depends(get_db)):
    """從 Google 雲端匯入：只記檔名和 Drive 檔案 ID，不下載、不存內容。同一個檔案匯入兩次回傳原本那筆。"""
    if not req.fileId.strip():
        raise HTTPException(status_code=400, detail="缺少 Google 雲端檔案 ID")
    old = db.query(MaterialEntity).filter(MaterialEntity.drive_file_id == req.fileId).first()
    if old:
        return _material_out(old)
    mat = MaterialEntity(filename=req.name or "未命名", subject=req.subject or guess_subject(req.name),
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
        raise HTTPException(status_code=400, detail=str(e))
    return {"content": content}


# 上傳教材：轉成文字後存進資料庫
@router.post("/upload")
async def upload_material(
    file: UploadFile = File(...),
    subject: str = Form(""),
    grade: str = Form(""),
    db: Session = Depends(get_db),
):
    raw = await file.read()
    size = len(raw)
    if size > 20 * 1024 * 1024:
        raise HTTPException(status_code=400, detail="檔案不能超過 20 MB")

    try:
        content = _scan.analyze_document(raw, file.filename or "", full=True)
    except Exception as e:
        logger.warning("教材掃描失敗: %s", e)
        content = ""

    mat = MaterialEntity(
        filename=file.filename or "unknown",
        subject=subject or guess_subject(file.filename or ""),
        grade=grade or guess_grade(file.filename or ""),
        content=content,
        file_size=size,
    )
    db.add(mat)
    db.commit()
    db.refresh(mat)
    logger.info("教材已上傳：%s (%d bytes, %d chars)", mat.filename, size, len(content))
    return _material_out(mat)


class MaterialPatch(BaseModel):
    subject: str | None = None
    grade: str | None = None


@router.patch("/{material_id}")
def update_material(material_id: UUID, req: MaterialPatch, db: Session = Depends(get_db)):
    """老師在教材庫改科目或年級（檔名猜錯的時候）。"""
    m = db.query(MaterialEntity).filter(MaterialEntity.id == material_id).first()
    if not m:
        raise HTTPException(status_code=404, detail="教材不存在")
    if req.subject is not None:
        m.subject = req.subject or None
    if req.grade is not None:
        m.grade = req.grade or None
    db.commit()
    return _material_out(m)


@router.delete("/{material_id}")
def delete_material(material_id: UUID, db: Session = Depends(get_db)):
    m = db.query(MaterialEntity).filter(MaterialEntity.id == material_id).first()
    if not m:
        raise HTTPException(status_code=404, detail="教材不存在")
    db.delete(m)
    db.commit()
    return {"ok": True}
