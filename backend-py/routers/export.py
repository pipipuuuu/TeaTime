# ======================================================================
# 檔案：backend-py/routers/export.py
# 這是什麼：把題目匯出成 Word（.docx）考卷。實際排版在 services/word_export_service.py。
# ======================================================================
from fastapi import APIRouter, HTTPException
from fastapi.responses import Response
from schemas import WordExportReq
from services.word_export_service import WordExportService

from services.errors import user_message

router = APIRouter()
_svc = WordExportService()

DOCX_MIME = "application/vnd.openxmlformats-officedocument.wordprocessingml.document"


@router.post("/docx")
def export_docx(req: WordExportReq):
    try:
        data = _svc.export(req)
        return Response(
            content=data,
            media_type=DOCX_MIME,
            headers={"Content-Disposition": "attachment; filename=TeaTime_Exam.docx"},
        )
    except Exception as e:
        raise HTTPException(status_code=500, detail=user_message(e, "Word 匯出失敗，請稍後再試。"))
