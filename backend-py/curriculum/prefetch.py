# ======================================================================
# 檔案：backend-py/curriculum/prefetch.py
# 這是什麼：一次把課本目錄裡所有單元的課本、試卷先下載、轉成文字存進資料庫。
#          不跑也可以：老師第一次選到某個單元時會自動下載（只是第一次要多等幾秒到一分鐘）。
# 怎麼跑（在 backend-py 資料夾）：
#     python -m curriculum.prefetch                 全部，存進本機資料庫
#     python -m curriculum.prefetch --subject 數學   只抓數學（--grade 國二、--no-exams 只抓課本）
#     python -m curriculum.prefetch --online        存進線上資料庫（Supabase）：
#         .env 加一行 ONLINE_DATABASE_URL=（Supabase 的連線字串，和 Render 的 DATABASE_URL 一樣）。
#         不要改 DATABASE_URL，不然本機的後端也會連到線上資料庫。
#         本機已經下載過的直接複製上去；還沒有的下載後線上、本機兩邊都存。
# 抽 PDF 文字很吃 CPU，所以用多個「行程」同時跑（--workers，預設 6）。
# ======================================================================
import argparse
import os
import sys
import time
from concurrent.futures import ProcessPoolExecutor, as_completed
from datetime import datetime, timezone

from dotenv import load_dotenv
from sqlalchemy import create_engine
from sqlalchemy.exc import OperationalError
from sqlalchemy.orm import sessionmaker

from database import SessionLocal
from models import CurriculumFileEntity

from .drive import PREFETCH_MAX_BYTES, TEXT_VERSION, DriveError, download, extract_text
from .store import cached_ids, units

BACKEND_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def _work(job: tuple[str, str, str]) -> tuple[str, str, str, str | None, str | None]:
    """（子行程）下載＋抽文字。回傳 (drive_id, kind, name, text, 錯誤訊息)。"""
    drive_id, kind, name = job
    try:
        return drive_id, kind, name, extract_text(download(drive_id, max_bytes=PREFETCH_MAX_BYTES)), None
    except DriveError as e:
        return drive_id, kind, name, None, f"失敗：{e}"
    except Exception as e:   # 單一檔案壞掉（PDF 格式怪）不影響其他檔案
        return drive_id, kind, name, None, f"失敗：{type(e).__name__} {e}"


def _save(session_factory, rows: list[CurriculumFileEntity]) -> None:
    for attempt in range(6):
        try:
            with session_factory() as db:
                for r in rows:
                    db.merge(CurriculumFileEntity(drive_id=r.drive_id, kind=r.kind, name=r.name, text=r.text,
                                                  chars=r.chars, fetched_at=r.fetched_at, text_version=r.text_version))
                db.commit()
            return
        except OperationalError:   # SQLite 被別的程式鎖住、線上資料庫暫時斷線：等一下再試
            if attempt == 5:
                raise
            time.sleep(1 + attempt)


def _online_sessions():
    """線上資料庫（Supabase）。只建 curriculum_files 這張表，不動線上其他資料。"""
    load_dotenv(os.path.join(BACKEND_DIR, ".env"))
    url = (os.getenv("ONLINE_DATABASE_URL") or "").strip()
    if not url:
        sys.exit("找不到 ONLINE_DATABASE_URL：請在 backend-py/.env 加一行 ONLINE_DATABASE_URL=Supabase 的連線字串")
    engine = create_engine(url, pool_pre_ping=True)
    CurriculumFileEntity.__table__.create(bind=engine, checkfirst=True)
    print(f"線上資料庫：{engine.url.host}", flush=True)   # 只印主機名稱，不印密碼
    return sessionmaker(bind=engine)


def _copy_local(target, ids: list[str]) -> int:
    """本機已經下載過的，直接複製到線上（不用再下載、再抽文字）。"""
    copied = 0
    for i in range(0, len(ids), 25):
        with SessionLocal() as db:
            rows = db.query(CurriculumFileEntity).filter(CurriculumFileEntity.drive_id.in_(ids[i:i + 25])).all()
            db.expunge_all()
        if rows:
            _save(target, rows)
            copied += len(rows)
            print(f"複製本機已下載的檔案：{copied}/{len(ids)}", flush=True)
    return copied


def main():
    sys.stdout.reconfigure(encoding="utf-8")
    ap = argparse.ArgumentParser(description="把課本單元、出版社試卷先下載進資料庫")
    ap.add_argument("--subject", default=None)
    ap.add_argument("--grade", default=None, help="例如 國一、國二上")
    ap.add_argument("--no-exams", action="store_true")
    ap.add_argument("--online", action="store_true", help="存進 .env 的 ONLINE_DATABASE_URL（線上資料庫）")
    ap.add_argument("--workers", type=int, default=6)
    args = ap.parse_args()

    from mcp_servers.seed import init_db
    init_db()   # 本機資料庫（SQLite）：建表
    targets = [SessionLocal]
    if args.online:
        targets.insert(0, _online_sessions())

    jobs = []
    for u in units(args.subject, args.grade):
        jobs.append((u["textbook"]["id"], "textbook", u["textbook"]["name"]))
        if not args.no_exams:
            jobs += [(e["id"], "exam", e["name"]) for e in u["exams"]]
    jobs = list({j[0]: j for j in jobs}.values())
    ids = [j[0] for j in jobs]

    # 只算用目前規則抽的（drive.TEXT_VERSION）：舊版抽的重抽
    with targets[0]() as db:
        have = cached_ids(db, ids, current=True)
    with SessionLocal() as db:
        local = cached_ids(db, ids, current=True)
    if args.online:
        _copy_local(targets[0], [i for i in ids if i in local and i not in have])
        with targets[0]() as db:
            have = cached_ids(db, ids, current=True)
    todo = [j for j in jobs if j[0] not in have]
    print(f"共 {len(jobs)} 個檔案，已經有 {len(have)} 個，要下載 {len(todo)} 個", flush=True)

    started, failed = time.time(), 0
    with ProcessPoolExecutor(args.workers) as ex:
        futures = [ex.submit(_work, j) for j in todo]
        for i, f in enumerate(as_completed(futures), 1):
            drive_id, kind, name, text, err = f.result()
            if err:
                failed += 1
                print(f"[{i}/{len(todo)}] {name}：{err}", flush=True)
                continue
            row = CurriculumFileEntity(drive_id=drive_id, kind=kind, name=name[:500], text=text, chars=len(text),
                                       fetched_at=datetime.now(timezone.utc).replace(tzinfo=None), text_version=TEXT_VERSION)
            for t in targets:   # 線上、本機都存
                _save(t, [row])
            print(f"[{i}/{len(todo)}] {name}：{len(text):,} 字", flush=True)
    print(f"完成，花了 {int(time.time() - started)} 秒，失敗 {failed} 個", flush=True)


if __name__ == "__main__":
    main()
