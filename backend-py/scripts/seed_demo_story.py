# ======================================================================
# 檔案：backend-py/scripts/seed_demo_story.py
# 這是什麼：在終端機手動把訪客「王老師」的示範資料重設成劇本的樣子（內容在 services/demo_story.py）。
#   平常不用跑：訪客王老師登入時會自動重設（距上次超過 10 分鐘），「個人檔案」也有「重設示範資料」按鈕。
#   這支是給「網站打不開、想直接改資料庫」或在本機測試時用的。
#
# 用法（在 backend-py 資料夾）：
#   python scripts/seed_demo_story.py            重設本機資料庫（backend-py/.env 的設定）
#   python scripts/seed_demo_story.py --prod     重設線上資料庫（讀 deploy/cloudrun.env 的 DATABASE_URL）
#   python scripts/seed_demo_story.py --wipe     只清掉王老師的示範資料，不重建
# ======================================================================
import argparse
import os
import sys
from pathlib import Path

from dotenv import dotenv_values, load_dotenv

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

ap = argparse.ArgumentParser(description="重設王老師的 demo 資料")
ap.add_argument("--prod", action="store_true", help="改線上資料庫（deploy/cloudrun.env 的 DATABASE_URL）")
ap.add_argument("--wipe", action="store_true", help="只清掉，不重建")
args = ap.parse_args()

if args.prod:
    env_file = ROOT.parent / "deploy" / "cloudrun.env"
    url = (dotenv_values(env_file).get("DATABASE_URL") or "").strip()
    if not url:
        sys.exit(f"找不到線上資料庫設定：{env_file} 裡沒有 DATABASE_URL。請找負責部署的人拿這個檔案。")
    os.environ["DATABASE_URL"] = url
load_dotenv(ROOT / ".env")  # 不覆蓋上面設好的 DATABASE_URL
_url = os.getenv("DATABASE_URL", "")
if _url.startswith("postgres://"):
    os.environ["DATABASE_URL"] = "postgresql://" + _url[len("postgres://"):]

from database import SessionLocal, DATABASE_URL  # noqa: E402
from mcp_servers.seed import init_db  # noqa: E402
from services import demo_story  # noqa: E402

if __name__ == "__main__":
    print(f"目標：{'線上' if args.prod else '本機'}資料庫（{DATABASE_URL.split('@')[-1].split('?')[0]}）")
    init_db()  # 確保資料表、欄位都在
    db = SessionLocal()
    try:
        if args.wipe:
            print("清掉：", {k: v for k, v in demo_story.wipe(db).items() if v})
            db.commit()
        else:
            print("重設完成：", demo_story.reset(db))
    finally:
        db.close()
