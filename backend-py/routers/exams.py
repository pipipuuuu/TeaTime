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
from services.errors import user_message
from routers.owner import current_teacher

router = APIRouter()
_service = ExamService()


def _to_out(exam) -> dict:
    return ExamOut.from_orm_camel(exam).model_dump(mode="json")


@router.get("")
def get_all_exams(db: Session = Depends(get_db), teacher: str = Depends(current_teacher)):
    return [_to_out(e) for e in _service.get_all_exams(db, teacher)]


@router.get("/{exam_id}")
def get_exam(exam_id: uuid.UUID, db: Session = Depends(get_db), teacher: str = Depends(current_teacher)):
    try:
        return _to_out(_service.get_exam_by_id(exam_id, db, teacher))
    except ValueError:
        raise HTTPException(status_code=404)


@router.post("/generate")
def generate_exam(req: ExamGenerateReq, db: Session = Depends(get_db), teacher: str = Depends(current_teacher)):
    try:
        service = ExamService()
        service.teacher_id = teacher
        exams = service.generate_and_save(req, db)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=user_message(e, "出題失敗，請稍後再試。"))
    return [_to_out(e) for e in exams]


@router.post("/generate-stream")
async def generate_exam_stream(req: ExamGenerateReq, db: Session = Depends(get_db), teacher: str = Depends(current_teacher)):
    loop = asyncio.get_event_loop()
    queue: asyncio.Queue = asyncio.Queue()

    service = ExamService()      # 每次出題各自一份：多位老師同時出題時，取消、標記的題目、錯誤原因不會互相干擾
    service.teacher_id = teacher
    cancel = threading.Event()   # 前端按「取消出題」會中斷連線，這裡收到就叫出題的執行緒停下來

    def sync_work():
        def on_event(event_type: str, data: dict):
            asyncio.run_coroutine_threadsafe(queue.put((event_type, data)), loop)

        service.generate_with_progress(req, on_event, db, cancel)
        asyncio.run_coroutine_threadsafe(queue.put(("__done__", {})), loop)

    thread = threading.Thread(target=sync_work, daemon=True)
    thread.start()

    async def event_generator():
        try:
            while True:
                event_type, data = await queue.get()
                if event_type == "__done__":
                    break
                yield f"event: {event_type}\ndata: {json.dumps(data)}\n\n"
        finally:
            cancel.set()   # 正常結束也設，沒有影響；連線中斷（取消、關分頁）時就會讓出題停下來

    return StreamingResponse(event_generator(), media_type="text/event-stream")


@router.put("/{exam_id}")
def update_exam(exam_id: uuid.UUID, req: ExamUpdateReq, db: Session = Depends(get_db), teacher: str = Depends(current_teacher)):
    try:
        return _to_out(_service.update_exam(exam_id, req, db, teacher))
    except ValueError as e:
        raise HTTPException(status_code=400, detail=user_message(e, "儲存失敗，請稍後再試。"))


@router.delete("/{exam_id}", status_code=204)
def delete_exam(exam_id: uuid.UUID, db: Session = Depends(get_db), teacher: str = Depends(current_teacher)):
    try:
        _service.delete_exam(exam_id, db, teacher)
    except ValueError:
        raise HTTPException(status_code=404)


@router.post("/{exam_id}/improve")
def improve_exam(exam_id: uuid.UUID, db: Session = Depends(get_db), teacher: str = Depends(current_teacher)):
    try:
        suggestion = ExamService().suggest_improvement(exam_id, db, teacher)
        return {"suggestion": suggestion}
    except ValueError:
        raise HTTPException(status_code=404)
    except Exception as e:
        raise HTTPException(status_code=500, detail=user_message(e, "AI 修題建議暫時無法使用，請稍後再試。"))
