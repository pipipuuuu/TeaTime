import uuid
from datetime import datetime
from sqlalchemy import Column, String, Integer, Boolean, DateTime, Text, JSON, Uuid
from sqlalchemy.dialects.postgresql import JSONB
from database import Base


# PostgreSQL 用原本的 UUID / JSONB；SQLite 自動改用通用型別
def UUID(as_uuid=True):
    return Uuid(as_uuid=as_uuid)


JSONB = JSON().with_variant(JSONB(), "postgresql")


class MaterialEntity(Base):
    __tablename__ = "materials"

    id = Column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    filename = Column(String(500), nullable=False)
    subject = Column(String(50), nullable=True)
    grade = Column(String(50), nullable=True)
    content = Column(Text, nullable=True)
    file_size = Column(Integer, nullable=True)
    created_at = Column(DateTime, default=datetime.now)


class ExamEntity(Base):
    __tablename__ = "exam_entities"

    id = Column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    user_id = Column(UUID(as_uuid=True), nullable=True)
    title = Column(String, nullable=True)
    subject = Column(String(50), nullable=True)
    grade = Column(String(50), nullable=True)
    topic = Column(String(200), nullable=True)
    question_count = Column(Integer, nullable=True)
    difficulty_level = Column(Integer, nullable=True)
    bloom_level = Column(String(50), nullable=True)
    batch_id = Column(UUID(as_uuid=True), nullable=True)
    question_type = Column(String(20), nullable=True)
    stem_text = Column(Text, nullable=True)
    options_data = Column(JSONB, nullable=True)
    answer_text = Column(String(2000), nullable=True)
    answers_data = Column(JSONB, nullable=True)
    explanation_text = Column(Text, nullable=True)
    points = Column(Integer, nullable=True)
    is_valid = Column(Boolean, nullable=True)
    batch_order = Column(Integer, nullable=True)
    content = Column(JSONB, nullable=True)
    feedback_log = Column(JSONB, nullable=True)
    created_at = Column(DateTime, default=datetime.now)
    updated_at = Column(DateTime, default=datetime.now, onupdate=datetime.now)
