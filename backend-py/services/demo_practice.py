# ======================================================================
# 檔案：backend-py/services/demo_practice.py
# 這是什麼：期末 demo 用：王大同（s03）學生分析頁的「針對弱點出題」。
#   老師畫面預設勾「氣候圖判讀」「等高線判讀」、社會單選 2 題＋題組 2 組×2 題（前端 WeakPractice.jsx 的 PRESETS）。
#   這組設定的 12 題事先用正式的出題流程（generate_exam：程式畫圖、AI 出題、另一個 AI 驗算）出好、逐題檢查過，
#   存在 data/demo_practice.json。demo 時按「出題」就照這份存進題庫，不叫 AI：
#   不怕 demo 當下 AI 額度用完、出題要等好幾分鐘、或剛好出到要重出的題目。畫面照常顯示出題進度，每個觀念約 2.5 秒。
#   - 只有學生是 s03、觀念和題型設定都一模一樣才用；改了任何一個（多一題、換觀念、別的學生）就照常叫 AI 出題。
#   - 存進題庫的是新的一份（新的 id、現在的時間）；同一位老師上一次按出題存的那份先刪掉，按幾次題庫都不會越來越多。
#   - 重設示範資料（demo_story.reset）時也刪掉，題庫回到按「出題」之前的樣子。
#   - 換題目：照 data/demo_practice.json 的格式重出一份（說明寫在檔案的 how 欄位）。
# 誰會呼叫：mcp_servers/questions.py 的 generate_exam（有帶 student_id 時）、services/demo_story.py 的 reset
# ======================================================================
import json
import uuid
from datetime import datetime, timedelta
from functools import lru_cache
from pathlib import Path
from typing import Optional

from models import ExamEntity

DATA = Path(__file__).resolve().parent.parent / "data" / "demo_practice.json"
SECONDS_PER_CONCEPT = 2.5   # 每個觀念等多久再存（兩個觀念共約 5 秒）
# 存進題庫時照抄的欄位（id、老師、時間、batch_id 另外給）
FIELDS = ("title", "subject", "grade", "topic", "question_count", "difficulty_level", "bloom_level", "question_type",
          "stem_text", "options_data", "answer_text", "answers_data", "explanation_text", "points", "is_valid",
          "batch_order", "content")


@lru_cache(maxsize=1)
def _load() -> dict:
    try:
        return json.loads(DATA.read_text(encoding="utf-8"))
    except FileNotFoundError:
        return {}


def signature(sections) -> list:
    """題型設定 → 比對用的樣子（題數是 0 的大題不算；標題、配分不算）"""
    out = []
    for s in sections or []:
        s = s if isinstance(s, dict) else s.model_dump()
        if s.get("kind") == "group":
            sizes = [int(n) for n in (s.get("groupSizes") or []) if int(n) > 0]
            if sizes:
                out.append(["group", s.get("type") or "single", s.get("subType") or "", s.get("groupType") or "", sizes])
        elif int(s.get("count") or 0) > 0:
            out.append(["single", s.get("type") or "single", s.get("subType") or "", int(s["count"])])
    return out


def match(student_id: Optional[str], focus: Optional[str], sections) -> Optional[dict]:
    """這次出題是不是 demo 那一組設定：是就回傳那個觀念事先出好的題目，不是回 None（照常出題）"""
    data = _load()
    if not student_id or student_id != data.get("student_id") or not focus:
        return None
    item = (data.get("concepts") or {}).get(focus)
    if not item or signature(sections) != item.get("sections"):
        return None
    return item


def _batch(teacher: str, focus: str) -> uuid.UUID:
    """同一位老師、同一個觀念每次存的都是同一個 batch_id：下次存之前、重設示範資料時用它找出來刪掉"""
    return uuid.uuid5(uuid.NAMESPACE_URL, f"teatime-demo-practice:{teacher}:{focus}")


def save(db, teacher: str, focus: str, item: dict) -> list[str]:
    """把事先出好的題目存進這位老師的題庫（新的 id、現在的時間），回傳題目 id（照原本出題的順序）。會 commit。"""
    batch = _batch(teacher, focus)
    db.query(ExamEntity).filter(ExamEntity.teacher_id == teacher, ExamEntity.batch_id == batch).delete(
        synchronize_session=False)
    rows = item.get("questions") or []
    now = datetime.now()
    ids = []
    for i, q in enumerate(rows):
        e = ExamEntity(id=uuid.uuid4(), teacher_id=teacher, batch_id=batch,
                       # 題庫依時間排（新的在前）：照原本出題的先後隔 1 秒
                       created_at=now - timedelta(seconds=len(rows) - 1 - i), updated_at=now)
        for f in FIELDS:
            setattr(e, f, q.get(f))
        db.add(e)
        ids.append(str(e.id))
    db.commit()
    return ids


def clear(db, teacher: str) -> int:
    """刪掉這位老師之前按出題存的那幾份（重設示範資料用）。不 commit。回傳刪了幾題。"""
    batches = [_batch(teacher, f) for f in (_load().get("concepts") or {})]
    if not batches:
        return 0
    return db.query(ExamEntity).filter(ExamEntity.teacher_id == teacher, ExamEntity.batch_id.in_(batches)).delete(
        synchronize_session=False)


def result(item: dict, ids: list[str], total: int) -> dict:
    """和 generate_exam 一樣的回傳（存了幾題、驗算摘要、要老師確認的題目）"""
    r = item.get("result") or {}
    flagged = []
    for f in r.get("flagged") or []:   # 存的是第幾題（從 0 算），換成這次的 id
        f = dict(f)
        k = f.pop("index", None)
        if isinstance(k, int) and 0 <= k < len(ids):
            f["id"] = ids[k]
        flagged.append(f)
    return {"saved": len(ids), "total": total, "skipped": r.get("skipped") or [], "ids": ids, "figures": [],
            "flagged": flagged, "examples_used": 0, "verification": r.get("verification") or {},
            "units": r.get("units") or []}
