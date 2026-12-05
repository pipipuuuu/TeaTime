# ======================================================================
# 檔案：backend-py/routers/exams.py
# 這是什麼：智能出題（System 1 原本就有的功能）的 REST API：出題、串流出題進度、修改、刪除、AI 改題建議。
#          MCP 版的出題在 mcp_servers/questions.py（多了程式驗證），兩邊共用 services/exam_service.py。
# 對應課程（PPT）：【第 10 週 P34】串流與漸進式結果：/generate-stream 一題一題回傳進度，老師不用乾等
# ======================================================================
import json
import asyncio
import threading
import uuid
from fastapi import APIRouter, Depends, HTTPException
from fastapi.responses import StreamingResponse
from sqlalchemy.orm import Session

from database import get_db
from schemas import ExamGenerateReq, ExamUpdateReq, ExamOut
from services.exam_service import ExamService

router = APIRouter()
_service = ExamService()


def _to_out(exam) -> dict:
    return ExamOut.from_orm_camel(exam).model_dump(mode="json")


@router.get("")
def get_all_exams(db: Session = Depends(get_db)):
    return [_to_out(e) for e in _service.get_all_exams(db)]


@router.get("/{exam_id}")
def get_exam(exam_id: uuid.UUID, db: Session = Depends(get_db)):
    try:
        return _to_out(_service.get_exam_by_id(exam_id, db))
    except ValueError:
        raise HTTPException(status_code=404)


@router.post("/generate")
def generate_exam(req: ExamGenerateReq, db: Session = Depends(get_db)):
    try:
        exams = _service.generate_and_save(req, db)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    return [_to_out(e) for e in exams]


@router.post("/generate-stream")
async def generate_exam_stream(req: ExamGenerateReq, db: Session = Depends(get_db)):
    loop = asyncio.get_event_loop()
    queue: asyncio.Queue = asyncio.Queue()

    def sync_work():
        def on_event(event_type: str, data: dict):
            asyncio.run_coroutine_threadsafe(queue.put((event_type, data)), loop)

        _service.generate_with_progress(req, on_event, db)
        asyncio.run_coroutine_threadsafe(queue.put(("__done__", {})), loop)

    thread = threading.Thread(target=sync_work, daemon=True)
    thread.start()

    async def event_generator():
        while True:
            event_type, data = await queue.get()
            if event_type == "__done__":
                break
            yield f"event: {event_type}\ndata: {json.dumps(data)}\n\n"

    return StreamingResponse(event_generator(), media_type="text/event-stream")


@router.put("/{exam_id}")
def update_exam(exam_id: uuid.UUID, req: ExamUpdateReq, db: Session = Depends(get_db)):
    try:
        return _to_out(_service.update_exam(exam_id, req, db))
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))


@router.delete("/{exam_id}", status_code=204)
def delete_exam(exam_id: uuid.UUID, db: Session = Depends(get_db)):
    try:
        _service.delete_exam(exam_id, db)
    except ValueError:
        raise HTTPException(status_code=404)


@router.post("/{exam_id}/improve")
def improve_exam(exam_id: uuid.UUID, db: Session = Depends(get_db)):
    try:
        suggestion = _service.suggest_improvement(exam_id, db)
        return {"suggestion": suggestion}
    except ValueError:
        raise HTTPException(status_code=404)
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"AI 修題建議失敗：{e}")
