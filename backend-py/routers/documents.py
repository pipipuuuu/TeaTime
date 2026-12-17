# ======================================================================
# 檔案：backend-py/routers/documents.py
# 這是什麼：智能出題頁用的文件 API：上傳講義轉文字、預覽「出題範圍」會取到哪一段、上傳圖片請 AI 看圖說明。
# 對應課程（PPT）：【第 12 週 P3】RAG 的 Retrieval：range-preview 讓老師先看到 AI 會拿到哪一段教材
# ======================================================================
from fastapi import APIRouter, UploadFile, File, HTTPException
from fastapi.responses import PlainTextResponse
from services.scan_service import ScanService
from services.ai_service import AIService
from services.range_service import select_range
from services.parts_service import select_parts
from typing import List, Optional
from pydantic import BaseModel
from services.errors import user_message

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
        result = _scan.analyze_document(data, file.filename, full=True)
        return PlainTextResponse(result)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=user_message(e, "文件解析失敗，請確認檔案格式或換一個檔案再試。"))
    except Exception as e:
        raise HTTPException(status_code=500, detail=user_message(e, "文件解析失敗，請確認檔案格式或換一個檔案再試。"))


class RangePreviewReq(BaseModel):
    text: str = ""
    range: str = ""
    parts: Optional[List[str]] = None   # 英文課本只用哪幾段：課文、單字、文法、習題


@router.post("/range-preview")
def range_preview(req: RangePreviewReq):
    """老師輸入出題範圍、勾選要用的段落時即時檢查：找到哪幾課、找不到哪些、每段幾字、最後共幾字（不呼叫 AI）。
    parts 有給時多回傳 parts（每一段幾字）和 partsOk（分不分得出段落；分不出來出題時會整份交給 AI）。"""
    text = req.text
    out = {"found": [], "missing": [], "chars": len(text), "preview": ""}
    if req.range.strip():
        r = select_range(text, req.range)
        out.update(found=r.found, missing=r.missing, chars=len(r.text), preview=r.text[:200])
        text = r.text
    if req.parts is not None and text:
        p = select_parts(text, req.parts)
        out.update(parts=p.chars, partsOk=p.ok)
        if p.ok:
            out.update(chars=len(p.text), preview=p.text[:200])
    return out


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
        raise HTTPException(status_code=500, detail=user_message(e, "圖片讀取失敗，請換一張圖片再試。"))
