# ======================================================================
# 檔案：backend-py/curriculum/prefetch.py
# 這是什麼：一次把課本目錄裡所有單元的課本、試卷先下載、轉成文字存進資料庫。
#          不跑也可以：老師第一次選到某個單元時會自動下載（只是第一次要多等幾秒）。
# 怎麼跑（在 backend-py 資料夾）：
#     python -m curriculum.prefetch                 全部
#     python -m curriculum.prefetch --subject 數學   只抓數學
#     python -m curriculum.prefetch --no-exams      只抓課本
#   線上（Render + Supabase）要先下載好：在自己電腦設好 DATABASE_URL 指到 Supabase 再跑一次。
# ======================================================================
import argparse
import sys
import time
from concurrent.futures import ThreadPoolExecutor, as_completed

from sqlalchemy.exc import OperationalError

from mcp_servers.common import db_session
from mcp_servers.seed import init_db

from .drive import DriveError
from .store import cached_ids, file_text, units


def _fetch(drive_id: str, kind: str, name: str) -> tuple[str, str]:
    for attempt in range(4):
        try:
            with db_session() as db:
                return name, f"{len(file_text(db, drive_id, kind, name)):,} 字"
        except OperationalError:          # SQLite 同時寫入被鎖住：等一下再試
            time.sleep(1 + attempt)
        except DriveError as e:
            return name, f"失敗：{e}"
        except Exception as e:            # 單一檔案壞掉（PDF 格式怪）不影響其他檔案
            return name, f"失敗：{type(e).__name__} {e}"
    return name, "失敗：資料庫一直被鎖住"


def main():
    sys.stdout.reconfigure(encoding="utf-8")
    ap = argparse.ArgumentParser(description="把課本單元、出版社試卷先下載進資料庫")
    ap.add_argument("--subject", default=None)
    ap.add_argument("--grade", default=None, help="例如 國一、國二上")
    ap.add_argument("--no-exams", action="store_true")
    ap.add_argument("--workers", type=int, default=4)
    args = ap.parse_args()

    init_db()
    jobs = []
    for u in units(args.subject, args.grade):
        jobs.append((u["textbook"]["id"], "textbook", u["textbook"]["name"]))
        if not args.no_exams:
            jobs += [(e["id"], "exam", e["name"]) for e in u["exams"]]
    jobs = list({j[0]: j for j in jobs}.values())
    with db_session() as db:
        have = cached_ids(db, [j[0] for j in jobs])
    todo = [j for j in jobs if j[0] not in have]
    print(f"共 {len(jobs)} 個檔案，已經有 {len(have)} 個，要下載 {len(todo)} 個", flush=True)

    started, failed = time.time(), 0
    with ThreadPoolExecutor(args.workers) as ex:
        futures = [ex.submit(_fetch, *j) for j in todo]
        for i, f in enumerate(as_completed(futures), 1):
            name, result = f.result()
            failed += result.startswith("失敗")
            print(f"[{i}/{len(todo)}] {name}：{result}", flush=True)
    print(f"完成，花了 {int(time.time() - started)} 秒，失敗 {failed} 個", flush=True)


if __name__ == "__main__":
    main()
