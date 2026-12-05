# ======================================================================
# 檔案：backend-py/database.py
# 這是什麼：資料庫連線設定。預設用 SQLite（不用安裝，資料存在 backend-py/teatime.db）；
#          .env 設 USE_POSTGRES=1 或 DATABASE_URL 就改用 PostgreSQL。
# ======================================================================
import os
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker, declarative_base

POSTGRES_USER = os.getenv("POSTGRES_USER", "postgres")
POSTGRES_PASSWORD = os.getenv("POSTGRES_PASSWORD", "123456")
POSTGRES_DB = os.getenv("POSTGRES_DB", "teatime_db")
POSTGRES_HOST = os.getenv("POSTGRES_HOST", "localhost")
POSTGRES_PORT = os.getenv("POSTGRES_PORT", "5432")

# 預設使用 SQLite（不用安裝資料庫，資料存在 backend-py/teatime.db）
# 想用 PostgreSQL：在 .env 設定 USE_POSTGRES=1（或直接設定 DATABASE_URL）
USE_POSTGRES = os.getenv("USE_POSTGRES", "").strip().lower() in ("1", "true", "yes")
SQLITE_PATH = os.path.join(os.path.dirname(os.path.abspath(__file__)), "teatime.db")

DATABASE_URL = os.getenv("DATABASE_URL") or (
    f"postgresql://{POSTGRES_USER}:{POSTGRES_PASSWORD}"
    f"@{POSTGRES_HOST}:{POSTGRES_PORT}/{POSTGRES_DB}"
    if USE_POSTGRES
    else f"sqlite:///{SQLITE_PATH}"
)

if DATABASE_URL.startswith("sqlite"):
    engine = create_engine(DATABASE_URL, connect_args={"check_same_thread": False})
else:
    engine = create_engine(DATABASE_URL, pool_pre_ping=True)
SessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=engine)
Base = declarative_base()


def get_db():
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()
