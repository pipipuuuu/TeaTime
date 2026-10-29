import logging
from uuid import UUID
from fastapi import APIRouter, Depends, HTTPException, UploadFile, File, Form
from fastapi.responses import JSONResponse
from sqlalchemy.orm import Session
from database import get_db
from models import MaterialEntity
from services.scan_service import ScanService

logger = logging.getLogger(__name__)
router = APIRouter()
_scan = ScanService()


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
    }


@router.get("")
def list_materials(db: Session = Depends(get_db)):
    items = db.query(MaterialEntity).order_by(MaterialEntity.created_at.desc()).all()
    return [_material_out(m) for m in items]


@router.get("/{material_id}/content")
def get_material_content(material_id: UUID, db: Session = Depends(get_db)):
    m = db.query(MaterialEntity).filter(MaterialEntity.id == material_id).first()
    if not m:
        raise HTTPException(status_code=404, detail="教材不存在")
    return {"id": str(m.id), "filename": m.filename, "subject": m.subject,
            "grade": m.grade, "content": m.content or ""}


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
        subject=subject or None,
        grade=grade or None,
        content=content,
        file_size=size,
    )
    db.add(mat)
    db.commit()
    db.refresh(mat)
    logger.info("教材已上傳：%s (%d bytes, %d chars)", mat.filename, size, len(content))
    return _material_out(mat)


@router.delete("/{material_id}")
def delete_material(material_id: UUID, db: Session = Depends(get_db)):
    m = db.query(MaterialEntity).filter(MaterialEntity.id == material_id).first()
    if not m:
        raise HTTPException(status_code=404, detail="教材不存在")
    db.delete(m)
    db.commit()
    return {"ok": True}
