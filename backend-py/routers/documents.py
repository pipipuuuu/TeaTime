from fastapi import APIRouter, UploadFile, File, HTTPException
from fastapi.responses import PlainTextResponse
from services.scan_service import ScanService
from services.ai_service import AIService

router = APIRouter()
_scan = ScanService()
_ai = AIService()


@router.post("/upload")
async def upload_material(file: UploadFile = File(...)):
    if not file or not file.filename:
        raise HTTPException(status_code=400, detail="檔案不可為空")
    data = await file.read()
    if not data:
        raise HTTPException(status_code=400, detail="檔案不可為空")
    try:
        result = _scan.analyze_document(data, file.filename)
        return PlainTextResponse(result)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"文件解析失敗：{e}")


@router.post("/upload-image")
async def upload_image(file: UploadFile = File(...)):
    if not file or not file.filename:
        raise HTTPException(status_code=400, detail="圖片不可為空")
    content_type = file.content_type or ""
    if not content_type.startswith("image/"):
        raise HTTPException(status_code=400, detail="請上傳圖片格式（JPG / PNG / WEBP / GIF）")
    data = await file.read()
    if len(data) > 10 * 1024 * 1024:
        raise HTTPException(status_code=400, detail="圖片大小請勿超過 10MB")
    try:
        result = _ai.analyze_image(data, content_type)
        return PlainTextResponse(result)
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"圖片讀取失敗：{e}")
