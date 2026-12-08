# ======================================================================
# 檔案：backend-py/mcp_servers/performance.py
# 這是什麼：從作業紀錄算出「學習成效摘要」（平均、趨勢、常錯觀念）。
# 誰會用到：records_server 的 get_student_performance、notify_server 的家長報告、questions 的推薦練習。
#          三個地方共用同一份計算，數字才會一致（AI 驗證時也比較好對）。
# 對應課程（PPT）：
#   【第 6 週 P24】高階工具：一次給「整理好的摘要」，AI 不用自己拿原始資料算平均（自己算容易算錯）
#   【第 6 週 P25】優雅地處理不確定性：紀錄越少，confidence 越低
# ======================================================================
"""從作業紀錄算出成效摘要。records 的 get_student_performance 和 notify 的家長報告都用這一份，數字才會一致。"""
from collections import Counter
from typing import Optional

from models import AttemptEntity

from .common import iso


# 低階：撈出原始作業紀錄（可以限定科目：老師只看得到自己教的科目）
def attempts_of(db, student_id: str, subjects: Optional[list] = None, subject: Optional[str] = None):
    q = db.query(AttemptEntity).filter(AttemptEntity.student_id == student_id)
    if subjects is not None:
        q = q.filter(AttemptEntity.subject.in_(subjects))
    if subject:
        q = q.filter(AttemptEntity.subject == subject)
    return q.order_by(AttemptEntity.taken_at).all()


# 高階：把原始紀錄整理成摘要
# 成績分兩種：上課的「隨堂測驗」（calendar 的 class-practice）和星星助教的「課後作業」（其他來源）
def kind_of(a) -> str:
    return "quiz" if a.source == "class-practice" else "homework"


def _avg_trend(rows) -> dict:
    if not rows:
        return {"average": None, "trend": "unknown", "count": 0}
    scores = [a.score for a in rows]
    first, last = scores[0], scores[-1]
    return {"average": round(sum(scores) / len(scores)),
            "trend": "up" if last - first >= 5 else "down" if first - last >= 5 else "flat",
            "count": len(scores)}


def summarize(rows) -> dict:
    """平均、趨勢、最常錯的觀念。紀錄少時 confidence 較低（第 6 週 P25：把不確定性告訴使用者）。
    byKind：隨堂測驗（quiz）和課後作業（homework）分開算的平均和趨勢。"""
    by_kind = {k: _avg_trend([a for a in rows if kind_of(a) == k]) for k in ("quiz", "homework")}
    if not rows:
        return {"average": None, "trend": "unknown", "weakTopics": [], "history": [], "byKind": by_kind,
                "confidence": 0.0, "sample_size": 0}
    overall = _avg_trend(rows)
    counts = Counter(t for a in rows for t in (a.wrong_topics or []))
    return {
        "average": overall["average"],
        "trend": overall["trend"],
        "byKind": by_kind,
        "weakTopics": [{"topic": t, "count": c} for t, c in counts.most_common()],
        "history": [{"date": iso(a.taken_at), "subject": a.subject, "unit": a.unit, "score": a.score,
                     "kind": kind_of(a), "wrongTopics": a.wrong_topics or []} for a in rows],
        # 【第 6 週 P25】可信度：5 筆以上才算 1.0，筆數少時提醒老師資料不夠
        "confidence": round(min(1.0, len(rows) / 5), 2),
        "sample_size": len(rows),
    }
