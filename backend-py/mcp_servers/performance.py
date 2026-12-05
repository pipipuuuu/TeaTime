"""從作業紀錄算出成效摘要。records 的 get_student_performance 和 notify 的家長報告都用這一份，數字才會一致。"""
from collections import Counter
from typing import Optional

from models import AttemptEntity

from .common import iso


def attempts_of(db, student_id: str, subjects: Optional[list] = None, subject: Optional[str] = None):
    q = db.query(AttemptEntity).filter(AttemptEntity.student_id == student_id)
    if subjects is not None:
        q = q.filter(AttemptEntity.subject.in_(subjects))
    if subject:
        q = q.filter(AttemptEntity.subject == subject)
    return q.order_by(AttemptEntity.taken_at).all()


def summarize(rows) -> dict:
    """平均、趨勢、最常錯的觀念。紀錄少時 confidence 較低（第 6 週 P25：把不確定性告訴使用者）。"""
    if not rows:
        return {"average": None, "trend": "unknown", "weakTopics": [], "history": [], "confidence": 0.0, "sample_size": 0}
    scores = [a.score for a in rows]
    first, last = scores[0], scores[-1]
    trend = "up" if last - first >= 5 else "down" if first - last >= 5 else "flat"
    counts = Counter(t for a in rows for t in (a.wrong_topics or []))
    return {
        "average": round(sum(scores) / len(scores)),
        "trend": trend,
        "weakTopics": [{"topic": t, "count": c} for t, c in counts.most_common()],
        "history": [{"date": iso(a.taken_at), "subject": a.subject, "unit": a.unit, "score": a.score,
                     "wrongTopics": a.wrong_topics or []} for a in rows],
        "confidence": round(min(1.0, len(rows) / 5), 2),
        "sample_size": len(rows),
    }
