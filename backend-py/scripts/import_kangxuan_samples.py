# ======================================================================
# 檔案：backend-py/scripts/import_kangxuan_samples.py
# 這是什麼：測試用。幫每位「用 Google 登入過的老師」（teachers.email 有值）隨機放 5 科 × 3 份康軒教材到教材庫。
#   - 教材來源：康軒公開分享的 Google 雲端資料夾（任何知道連結的人都能下載），不用任何金鑰或授權。
#   - 檔名一律以「康軒測試｜」開頭，之後可以用 --remove 一次刪乾淨。
#   - 只當內部測試教材用；康軒教材的著作權屬於康軒。
#
# 用法（在 backend-py 資料夾）：
#   python scripts/import_kangxuan_samples.py --dry-run   只列出會幫誰加哪些教材，不下載、不寫資料庫
#   python scripts/import_kangxuan_samples.py             真的匯入
#   python scripts/import_kangxuan_samples.py --remove    刪掉所有「康軒測試｜」教材
#   python scripts/import_kangxuan_samples.py --attach-pdf  之前只存文字的，補上原始 PDF（要先設定 SUPABASE_*）
# 要匯入線上資料庫：先在終端機設定 DATABASE_URL（Supabase 的連線字串）；
# 想連原始 PDF 一起存（上課可以一頁頁顯示）再設定 SUPABASE_URL、SUPABASE_SERVICE_KEY。
# ======================================================================
import argparse
import os
import random
import sys
import tempfile
from pathlib import Path

import requests
from dotenv import load_dotenv

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))
load_dotenv(ROOT / ".env")  # 不覆蓋：終端機設定的 DATABASE_URL 優先

# Supabase 給的連線字串有時是 postgres://，SQLAlchemy 要 postgresql://
_url = os.getenv("DATABASE_URL", "")
if _url.startswith("postgres://"):
    os.environ["DATABASE_URL"] = "postgresql://" + _url[len("postgres://"):]

from database import SessionLocal, DATABASE_URL  # noqa: E402
from models import MaterialEntity, TeacherEntity  # noqa: E402
from services import file_store  # noqa: E402
from services.scan_service import ScanService  # noqa: E402

PREFIX = "康軒測試｜"
PER_SUBJECT = 3
MAX_BYTES = 20 * 1024 * 1024  # 和教材庫上傳上限一樣

# 科目 → [(Drive 檔案 ID, 顯示名稱, 年級)]；都是 20MB 以下的 PDF
MANIFEST = {
    "數學": [
        ("1gsMvWSFd4BrDYhVfIk2pQxErneSaNFGE", "數學1上 課本 1-1 負數與數線", "國一"),
        ("1Glvy1DdcQZ91H2DP0fZycCIczdIK19e_", "數學1上 課本 1-2 整數的加減", "國一"),
        ("1R5dI6i1fx8c6TXeH_o_kD60w2T6tvqx2", "數學1上 課本 1-3 整數的整除與四則運算", "國一"),
        ("1H5osY10iJ5cAb6kNOoCXGgKPrYqDNb1E", "數學1上 課本 1-4 指數記法與科學記號", "國一"),
        ("1QZZ1MaUlTZICFNQ_xJXalh3ncxYit0gt", "數學1上 課本 2-1 因數與倍數", "國一"),
        ("1VdAYj1-aeRjFLB0o5LyBwG0Y7LY10lV2", "數學1上 課本 2-2 最大公因數與最小公倍數", "國一"),
        ("1o5wM8PABurzLTNL6-UtgGkPEFUYCtivt", "數學1上 課本 2-3 分數的四則運算", "國一"),
        ("1UPHRsfCbCnykbswN3IBGap6IVbfoZDla", "數學1上 課本 2-4 指數律", "國一"),
        ("1pYZGytS0hQ-_7lrV5OeruaD7ZcQaWs7L", "數學1上 課本 3-1 代數式的化簡", "國一"),
        ("1YgwP-ZZxg9Xenc_GChbYrVshlPNG2bqw", "數學1上 課本 3-2 一元一次方程式", "國一"),
        ("1idMOw4shYxS-5BMVNZpmpX9484CjXtzn", "數學1上 課本 3-3 應用問題", "國一"),
        ("10RA4Od4k4zajHY3NVSNVCH1kKRUlru9m", "數學2上 課本 1-1 乘法公式", "國二"),
        ("1mH4H4ZoBkvVE-4NGlnMqhLmIpntq2VCF", "數學2上 課本 1-2 多項式與其加減運算", "國二"),
        ("1-6-oEreKOIDAlUpoUaQ4KEaCZFIuGZzl", "數學2上 課本 1-3 多項式的乘除運算", "國二"),
        ("1dwqn4LICWFLqozZFum2XDocymXdQU3jn", "數學2上 課本 2-1 平方根與近似值", "國二"),
        ("1LcRIQ1DL4WRfmDMAfDqGrz7Vksgn7Zkr", "數學2上 課本 2-2 根式的運算", "國二"),
        ("1SdZYCwR5hbCxonn6MsByXjaAWvC_mtzc", "數學2上 課本 2-3 畢氏定理", "國二"),
        ("1wPfRByBrHRB1agJ3iPHEi4ByMz8omL5H", "數學2上 課本 3-1 提公因式與乘法公式做因式分解", "國二"),
        ("1GJN_VOBYRY7Wy4b2dyyTR3frc7piVdbc", "數學2上 課本 3-2 十字交乘法做因式分解", "國二"),
        ("1DuSIcAme7DWPSd6YgOYalFjS8KZMz7n9", "數學2上 課本 4-1 因式分解解一元二次方程式", "國二"),
        ("1g4ebQhE9UOhoHdq-XKR15zrf830kf_1v", "數學2上 課本 4-2 配方法與公式解", "國二"),
        ("1nZROJszmgh7kxt_87DbHyJdNu4T55RyA", "數學2上 課本 4-3 應用問題", "國二"),
        ("1cki9CYQod1-M5b_n3ytytMFibpD1GDsB", "數學2上 課本 5-1 資料整理與統計圖表", "國二"),
    ],
    "國文": [
        ("1F1s_jNWthszurPG8YdDP-BPqy6QWWuYE", "國文1上 課本 L02 生之歌選", "國一"),
        ("1HB9rOkGXBZ_yoSGZci3_mnFa0-3VvWBu", "國文1上 課本 L03 吃冰的滋味", "國一"),
        ("1MIKvTIUZpPohj1gD5caY3QWFgplEIwSs", "國文1上 課本 L04 差不多先生傳", "國一"),
        ("10Ygzck_BX4zXtJt2y-3BPIm_b9QcrA_l", "國文1上 課本 L05 論語選", "國一"),
        ("1vKtynbfLP5g7flY2KO5QPTLhsT_lq_LJ", "國文1上 課本 L07 兒時記趣", "國一"),
        ("123PggHHqtl8jh4j23ihK9NjD8Yhoq3Hc", "國文1上 課本 L09 下雨天，真好", "國一"),
        ("1lLcFZ2n_cD7y7r-0wynxt0uMRwmsaIKY", "國文1上 課本 L10 鬧元宵", "國一"),
        ("1sFKvdcB8_X6niovET_ZGE6GW0aN_Hf2Z", "國文1上 課本 自學1 善用時間的方法", "國一"),
        ("1DHYDJXRcwQIQ16n8rGG_FFAaG7QEyo9y", "國文1上 課本 自學2 拄柺杖的小男孩", "國一"),
        ("1M_9XrBKEA1cQHs9IZOJYLYuDjPikucxG", "國文1上 課本 自學3 曹操掉下去了", "國一"),
        ("1FgoW_lz-FEDKDmYrBz-Dx42fMpRMWYa_", "國文1上 課本 語文常識一 標點符號使用法", "國一"),
        ("1KkmVAciBtIosWzaNK8MAiT1Wy51z-efy", "國文1上 課本 語文常識二 閱讀策略與資料檢索", "國一"),
    ],
    "英文": [
        ("13PwgGjXgtxb3-qNi045wZulBRuBGRAMJ", "英語1上 課本 Get Ready", "國一"),
        ("1oXb4HwlmFsfke-Ei53LWqrtTpjzaycCe", "英語1上 課本 Lesson 1", "國一"),
        ("1a91DoMKAK-J6kUe7lZ5R0eOtFe_1My0K", "英語1上 課本 Lesson 2", "國一"),
        ("1eYf8eaPXzX-0H_HHxetyF6QZW_otfMZ2", "英語1上 課本 Review 1", "國一"),
        ("141gdLULrv9Yh2OPn0DJXPurj_i_1dNrM", "英語1上 課本 Lesson 3", "國一"),
        ("1P0I_JrGqG7rY75-HtNq5GpD4r6L-y71q", "英語1上 課本 Lesson 4", "國一"),
        ("1bq837X80GTUbyL-q00o1Id75RigY3XXG", "英語1上 課本 Review 2", "國一"),
        ("1D4G4Whnt5AJWPOHVZ3wLicXXnDraEA_k", "英語1上 課本 Lesson 5", "國一"),
        ("15GoMdO_kmBtS49dV57lze1IFv-BFHSuK", "英語1上 課本 Review 3", "國一"),
        ("13Xm-Uy70vtQbJvV79ozI736xKsjrCzKh", "英語1上 課本 各課字詞表", "國一"),
    ],
    "自然": [
        ("1A3fFbgi8SVJLh-z5v4QNBBhx0IBOrw7b", "自然1上 課本 科學方法", "國一"),
        ("156Td0cMvgaE7Xfj0NC1IMpWsKKYFi2i_", "自然1上 課本 科學工具箱", "國一"),
        ("1sWBKPHHiSWp8cwzG4cBqyE9NCYMfPy2L", "自然1上 課本 雙語自然通", "國一"),
        ("1v0VeXhPN91jDvf7B-5grU1J7Q53puSY4", "自然1上 習作 第1章 生命的特性", "國一"),
        ("13WSvohX6SH16fBoGsUk6RD1MJgyZY0zX", "自然1上 習作 第2章 養分", "國一"),
        ("1TPfHKBQwFTkGgGj8hr-r8UouUd27krxZ", "自然1上 習作 第3章 生物的運輸與防禦", "國一"),
        ("1014ty6EVFHLyP6Fw4R0CqZ4c3Ur_uZN_", "自然1上 習作 第4章 生物的協調作用", "國一"),
        ("1qLWDmdQxEMuodUh2syzFkx48778vIK5U", "自然1上 習作 第5章 生物的恆定性", "國一"),
        ("15TuEVivmasZ6scdKMauSrxj83qnXLZRZ", "自然1上 習作 跨科主題 世界的各種大小樣貌", "國一"),
    ],
    "社會": [
        ("19E_R2GQpuCZYGE9-M3GnoyAsIZxwnWaH", "地理1上 課本 第4課 臺灣的海域", "國一"),
        ("1n4zRj2uZBKgmYLgKSD58Tx4XNpKIJWR2", "地理1上 課本 第2課 位置對臺灣的影響", "國一"),
        ("1i4D0Dows01LhyoaDSl1Mwj9IRcziGkGj", "地理1上 課本 跨科活動", "國一"),
        ("1XaggDmbNuRHUcanK6BNQhIuQ-CTd55Sr", "地理1上 課本 課後閱讀", "國一"),
        ("1qtsU1DfeunAHvkN0EVDdBNbHz1nmOT_b", "地理1上 課本 學習圖解", "國一"),
        ("195tE0fefUX_ZndRpnGyjoCvaxd5tNbv4", "地理1上 習作 全冊", "國一"),
    ],
}

_scan = ScanService()
_cache: dict[str, tuple[bytes, str] | None] = {}


def _download(file_id: str, cache_dir: Path) -> bytes | None:
    """下載公開分享的檔案（同一份只下載一次，存在暫存資料夾）。"""
    path = cache_dir / f"{file_id}.pdf"
    if path.exists():
        return path.read_bytes()
    r = requests.get("https://drive.usercontent.google.com/download",
                     params={"id": file_id, "export": "download", "confirm": "t"}, timeout=180)
    if r.status_code != 200 or not r.content.startswith(b"%PDF"):
        print(f"    ✗ 下載失敗（HTTP {r.status_code}，{r.headers.get('content-type')}）")
        return None
    if len(r.content) > MAX_BYTES:
        print(f"    ✗ 檔案超過 20MB，略過")
        return None
    path.write_bytes(r.content)
    return r.content


def _get(file_id: str, title: str, cache_dir: Path) -> tuple[bytes, str] | None:
    """回傳 (原始 PDF, 轉出來的文字)；失敗或幾乎沒有文字（掃描圖片）回 None。"""
    if file_id not in _cache:
        print(f"  下載並轉文字：{title}")
        raw = _download(file_id, cache_dir)
        text = ""
        if raw:
            try:
                text = _scan.analyze_document(raw, f"{file_id}.pdf", full=True)
            except Exception as e:
                print(f"    ✗ 轉文字失敗：{e}")
        if raw and len(text.strip()) < 200:
            print(f"    ✗ 幾乎沒有文字（{len(text.strip())} 字），略過")
        _cache[file_id] = (raw, text) if raw and len(text.strip()) >= 200 else None
    return _cache[file_id]


def _teachers(db):
    return db.query(TeacherEntity).filter(TeacherEntity.email.isnot(None), TeacherEntity.email != "").all()


def _db_label() -> str:
    return "本機 SQLite" if DATABASE_URL.startswith("sqlite") else "線上 PostgreSQL（DATABASE_URL）"


def remove() -> None:
    db = SessionLocal()
    try:
        rows = db.query(MaterialEntity).filter(MaterialEntity.filename.like(f"{PREFIX}%")).all()
        for m in rows:
            if m.file_name:
                try:
                    file_store.delete(m.file_name)
                except Exception as e:
                    print(f"  原始檔刪除失敗（{m.file_name}）：{e}")
            db.delete(m)
        db.commit()
        print(f"已刪除 {len(rows)} 份「{PREFIX}」教材（{_db_label()}）")
    finally:
        db.close()


def attach_pdf(cache_dir: Path) -> None:
    """幫已經匯入、但沒有原始 PDF 的「康軒測試｜」教材補上 PDF（上課才能一頁頁顯示原本的版面）。"""
    if not file_store.using_storage() and not DATABASE_URL.startswith("sqlite"):
        print("沒有設定 SUPABASE_URL / SUPABASE_SERVICE_KEY：PDF 只會存在這台電腦，網站讀不到，已停止。")
        sys.exit(1)
    by_name = {f"{PREFIX}{title}.pdf": (fid, title) for pool in MANIFEST.values() for fid, title, _ in pool}
    db = SessionLocal()
    try:
        rows = db.query(MaterialEntity).filter(MaterialEntity.filename.like(f"{PREFIX}%"),
                                               MaterialEntity.file_name.is_(None)).all()
        print(f"資料庫：{_db_label()}；要補 PDF 的教材：{len(rows)} 份")
        done = 0
        for m in rows:
            hit = by_name.get(m.filename)
            if not hit:
                print(f"  ? 清單裡找不到：{m.filename}")
                continue
            fid, title = hit
            raw = _download(fid, cache_dir)
            if not raw:
                continue
            name = f"{m.id.hex}.pdf"
            try:
                file_store.save(name, raw, "application/pdf")
            except Exception as e:
                print(f"  ✗ {title}：{e}")
                continue
            m.file_name = name
            m.mime_type = "application/pdf"
            db.commit()
            done += 1
            print(f"  ✓ {title}")
        print(f"\n完成：補上 {done} / {len(rows)} 份原始 PDF。")
    finally:
        db.close()


def run(dry_run: bool, seed: int | None, cache_dir: Path) -> None:
    rng = random.Random(seed)
    # 原始 PDF：有設 Supabase Storage 就存那裡；本機 SQLite 存本機 uploads；
    # 連線上資料庫但沒設 Supabase Storage 時不存（存在這台電腦，網站讀不到）
    keep_original = file_store.using_storage() or DATABASE_URL.startswith("sqlite")
    print(f"資料庫：{_db_label()}；原始 PDF：{'會一起存' if keep_original else '不存（只存文字）'}")

    db = SessionLocal()
    try:
        teachers = _teachers(db)
        if not teachers:
            print("找不到用 Google 登入過的老師（teachers.email 都是空的），沒有東西要做。")
            return
        total = 0
        for t in teachers:
            have = {f for (f,) in db.query(MaterialEntity.filename).filter(MaterialEntity.teacher_id == t.id)}
            print(f"\n老師 {t.name}（{t.id}）")
            for subject, pool in MANIFEST.items():
                picks = pool[:]
                rng.shuffle(picks)
                added = 0
                for file_id, title, grade in picks:
                    if added >= PER_SUBJECT:
                        break
                    filename = f"{PREFIX}{title}.pdf"
                    if filename in have:
                        continue
                    if dry_run:
                        print(f"  [{subject}/{grade}] {title}")
                        added += 1
                        continue
                    got = _get(file_id, title, cache_dir)
                    if not got:
                        continue
                    raw, text = got
                    m = MaterialEntity(teacher_id=t.id, filename=filename, subject=subject, grade=grade,
                                       content=text, file_size=len(raw), source="upload",
                                       mime_type="application/pdf")
                    db.add(m)
                    db.flush()  # 拿到 m.id 才能決定原始檔檔名
                    if keep_original:
                        name = f"{m.id.hex}.pdf"
                        try:
                            file_store.save(name, raw, "application/pdf")
                            m.file_name = name
                        except Exception as e:
                            print(f"    原始檔存檔失敗（教材文字仍可用）：{e}")
                    db.commit()
                    have.add(filename)
                    added += 1
                    total += 1
                    print(f"  ✓ [{subject}/{grade}] {title}（{len(text)} 字）")
                if added < PER_SUBJECT:
                    print(f"  ⚠ {subject} 只加了 {added} 份（可用的檔案不夠或已經都有了）")
        if dry_run:
            print(f"\n（--dry-run：沒有下載，也沒有寫入資料庫。共 {len(teachers)} 位老師）")
        else:
            print(f"\n完成：幫 {len(teachers)} 位老師共加了 {total} 份教材。")
    finally:
        db.close()


if __name__ == "__main__":
    ap = argparse.ArgumentParser(description="幫 Google 登入的老師隨機加入康軒測試教材")
    ap.add_argument("--dry-run", action="store_true", help="只列出計畫，不下載、不寫資料庫")
    ap.add_argument("--remove", action="store_true", help="刪除所有「康軒測試｜」教材")
    ap.add_argument("--attach-pdf", action="store_true", help="幫已匯入但沒有原始 PDF 的教材補上 PDF")
    ap.add_argument("--seed", type=int, default=None, help="固定亂數（測試用）")
    ap.add_argument("--cache-dir", default=str(Path(tempfile.gettempdir()) / "teatime_kangxuan_cache"),
                    help="下載的 PDF 暫存在哪（預設系統暫存資料夾）")
    args = ap.parse_args()
    cache = Path(args.cache_dir)
    cache.mkdir(parents=True, exist_ok=True)
    if args.remove:
        remove()
    elif args.attach_pdf:
        attach_pdf(cache)
    else:
        run(args.dry_run, args.seed, cache)
