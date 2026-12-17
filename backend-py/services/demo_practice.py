# ======================================================================
# 檔案：backend-py/services/demo_practice.py
# 這是什麼：期末 demo 用：幾組固定的出題設定，用事先出好的題目，不叫 AI。
#   1. 王大同（s03）學生分析頁的「針對弱點出題」：氣候圖判讀、等高線判讀，社會單選 2 題＋題組 2 組×2 題
#      （前端 src/demoPresets.js 的 WEAK_PRESETS）
#   2. 智能出題：自然 國一上 第2章 養分＋第3章 生物的運輸與防禦，選擇題 4 題＋實驗／數據題組 3 組×2 題
#      （前端 src/demoPresets.js 的 SMART_EXAM_PRESET；這組前端也略過對課綱、看課本圖，結果裡已經有）
#   這幾組的題目事先用正式的出題流程（程式畫圖或課本原圖、AI 出題、另一個 AI 驗算）出好、逐題檢查過，
#   存在 data/demo_practice.json。demo 時按「出題」就照這份存進題庫：
#   不怕 demo 當下 AI 額度用完、出題要等好幾分鐘、或剛好出到要重出的題目。畫面照常顯示出題進度（每組幾秒，seconds）。
#   - 設定一模一樣才用（學生、觀念或課本單元、題型題數）；改了任何一個就照常叫 AI 出題。
#   - 存進題庫的是新的一份（新的 id、現在的時間）；同一位老師上一次按出題存的那份先刪掉，按幾次題庫都不會越來越多。
#   - 重設示範資料（demo_story.reset）時也刪掉，題庫回到按「出題」之前的樣子。
#   - 換題目：照 data/demo_practice.json 的格式重出一份（說明寫在檔案的 how 欄位）。
# 誰會呼叫：mcp_servers/questions.py 的 generate_exam、services/demo_story.py 的 reset
# ======================================================================
import json
import uuid
from datetime import datetime, timedelta
from functools import lru_cache
from pathlib import Path
from typing import Optional

from models import ExamEntity

DATA = Path(__file__).resolve().parent.parent / "data" / "demo_practice.json"
DEFAULT_SECONDS = 2.5   # 沒寫 seconds 的那組等多久再存
# 存進題庫時照抄的欄位（id、老師、時間、batch_id 另外給）
FIELDS = ("title", "subject", "grade", "topic", "question_count", "difficulty_level", "bloom_level", "question_type",
          "stem_text", "options_data", "answer_text", "answers_data", "explanation_text", "points", "is_valid",
          "batch_order", "content")


@lru_cache(maxsize=1)
def _sets() -> tuple:
    try:
        return tuple(json.loads(DATA.read_text(encoding="utf-8")).get("sets") or [])
    except FileNotFoundError:
        return ()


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


def match(sections, student_id: Optional[str] = None, focus: Optional[str] = None,
          unit_ids: Optional[list] = None) -> Optional[dict]:
    """這次出題是不是事先出好的那幾組設定：是就回傳那一組（題目、結果），不是回 None（照常出題）"""
    sig = signature(sections)
    for item in _sets():
        if item.get("student_id"):   # 學生分析頁的針對弱點出題：學生＋觀念
            if student_id != item["student_id"] or (focus or None) != item.get("focus"):
                continue
        elif focus or sorted(unit_ids or []) != sorted(item.get("unit_ids") or []):   # 智能出題：課本單元
            continue
        if sig == item.get("sections"):
            return item
    return None


def _batch(teacher: str, key: str) -> uuid.UUID:
    """同一位老師、同一組每次存的都是同一個 batch_id：下次存之前、重設示範資料時用它找出來刪掉"""
    return uuid.uuid5(uuid.NAMESPACE_URL, f"teatime-demo-practice:{teacher}:{key}")


def save(db, teacher: str, item: dict) -> list[str]:
    """把事先出好的題目存進這位老師的題庫（新的 id、現在的時間），回傳題目 id（照原本出題的順序）。會 commit。"""
    batch = _batch(teacher, item["key"])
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
    batches = [_batch(teacher, item["key"]) for item in _sets()]
    if not batches:
        return 0
    return db.query(ExamEntity).filter(ExamEntity.teacher_id == teacher, ExamEntity.batch_id.in_(batches)).delete(
        synchronize_session=False)


def result(item: dict, ids: list[str], total: int) -> dict:
    """和 generate_exam 一樣的回傳（存了幾題、驗算摘要、要老師確認的題目）；
    智能出題那組另外有 plan_points（對到的課綱）、fig_note（讀圖的說明），前端照真的出題那次顯示"""
    r = item.get("result") or {}
    flagged = []
    for f in r.get("flagged") or []:   # 存的是第幾題（從 0 算），換成這次的 id
        f = dict(f)
        k = f.pop("index", None)
        if isinstance(k, int) and 0 <= k < len(ids):
            f["id"] = ids[k]
        flagged.append(f)
    return {"saved": len(ids), "total": total, "skipped": r.get("skipped") or [], "ids": ids, "figures": [],
            "flagged": flagged, "examples_used": r.get("examples_used") or 0, "verification": r.get("verification") or {},
            "units": r.get("units") or [], "plan_points": r.get("plan_points") or [], "fig_note": r.get("fig_note") or ""}
