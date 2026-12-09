# ======================================================================
# 檔案：deploy/deploy_backend.py
# 這是什麼：一鍵把後端部署到 Google Cloud Run，並把 deploy/cloudrun.env 裡「全部」的設定和金鑰一起帶上去。
#   金鑰只有 deploy/cloudrun.env 這一份（不進 GitHub），不用到網頁後台一格一格填，也不會兩邊不一樣。
#   部署完會自動打開線上的健康檢查頁（/api/health），哪一項壞掉一眼就看到。
#
# 用法（在 TeaTime 資料夾執行；用後端的虛擬環境或任何 Python 3.10+ 都可以，只用到標準函式庫）：
#   python deploy/deploy_backend.py               重新打包程式＋更新設定（約 3–6 分鐘）
#   python deploy/deploy_backend.py --env-only    只更新設定和金鑰，不重新打包程式（幾十秒）
#   python deploy/deploy_backend.py --check       不部署，只看線上的健康檢查結果
#   python deploy/deploy_backend.py --tutor-worker  另外把 Gemini 金鑰同步到星星助教的 Cloudflare Worker
#
# 需要：Google Cloud CLI（gcloud），而且已經 gcloud auth login。第一次會自動開啟需要的 Google Cloud 服務。
# 步驟說明：DEPLOY.md
# ======================================================================
import argparse
import json
import os
import secrets
import shutil
import subprocess
import sys
import tempfile
import time
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
ENV_FILE = ROOT / "deploy" / "cloudrun.env"
EXAMPLE = ROOT / "deploy" / "cloudrun.env.example"

REQUIRED = ["DEPLOY_GCP_PROJECT", "DATABASE_URL"]
SERVICES = ["run.googleapis.com", "cloudbuild.googleapis.com", "artifactregistry.googleapis.com"]

# Cloud Run 的規格。max-instances=1：線上上課的連線訊號（routers/rtc.py）存在記憶體，只能有一個程序
RUN_FLAGS = ["--allow-unauthenticated", "--memory", "1Gi", "--cpu", "1", "--timeout", "3600",
             "--min-instances", "0", "--max-instances", "1", "--concurrency", "80", "--cpu-boost"]


def say(msg: str) -> None:
    print(msg, flush=True)


def die(msg: str) -> None:
    say(f"\n❌ {msg}")
    sys.exit(1)


def read_env() -> dict:
    if not ENV_FILE.exists():
        die(f"找不到 {ENV_FILE.relative_to(ROOT)}。\n   把 {EXAMPLE.relative_to(ROOT)} 複製一份改名成 cloudrun.env，填好再執行。")
    values = {}
    for n, line in enumerate(ENV_FILE.read_text(encoding="utf-8-sig").splitlines(), 1):
        line = line.strip()
        if not line or line.startswith("#"):
            continue
        if "=" not in line:
            die(f"cloudrun.env 第 {n} 行看不懂（要寫成 KEY=值）：{line[:40]}")
        k, v = line.split("=", 1)
        v = v.strip()
        if len(v) >= 2 and v[0] == v[-1] and v[0] in "\"'":   # 有人會加引號：去掉
            v = v[1:-1]
        values[k.strip()] = v
    return values


def ensure_session_secret(env: dict) -> None:
    """沒有登入金鑰就產生一串並寫回 cloudrun.env（之後每次部署都用同一串，大家不用一直重新登入）"""
    if env.get("TEATIME_SESSION_SECRET"):
        return
    env["TEATIME_SESSION_SECRET"] = secrets.token_urlsafe(48)
    text = ENV_FILE.read_text(encoding="utf-8-sig")
    lines = [l for l in text.splitlines() if not l.strip().startswith("TEATIME_SESSION_SECRET=")]
    lines.append(f"TEATIME_SESSION_SECRET={env['TEATIME_SESSION_SECRET']}")
    ENV_FILE.write_text("\n".join(lines) + "\n", encoding="utf-8")
    say("   已產生 TEATIME_SESSION_SECRET 並寫回 cloudrun.env")


def find_gcloud() -> str:
    exe = shutil.which("gcloud") or shutil.which("gcloud.cmd")
    if not exe:
        for base in (os.getenv("LOCALAPPDATA"), os.getenv("ProgramFiles"), os.getenv("ProgramFiles(x86)")):
            p = Path(base or "") / "Google" / "Cloud SDK" / "google-cloud-sdk" / "bin" / "gcloud.cmd"
            if base and p.exists():
                return str(p)
        die("找不到 gcloud。先安裝 Google Cloud CLI（winget install Google.CloudSDK），重開終端機，再 gcloud auth login")
    return exe


def run(cmd: list, capture: bool = False, check: bool = True) -> str:
    """跑指令。不把指令內容印出來（裡面可能有設定檔路徑），只印出結果"""
    r = subprocess.run(cmd, text=True, encoding="utf-8", errors="replace",
                       stdout=subprocess.PIPE if capture else None, stderr=None)
    if check and r.returncode != 0:
        die(f"指令失敗（{Path(cmd[0]).name} {' '.join(cmd[1:3])}…），上面是 Google 給的錯誤訊息")
    return (r.stdout or "").strip()


def git_commit() -> str:
    try:
        sha = subprocess.run(["git", "rev-parse", "HEAD"], cwd=ROOT, capture_output=True, text=True).stdout.strip()
        dirty = subprocess.run(["git", "status", "--porcelain", "backend-py"], cwd=ROOT,
                               capture_output=True, text=True).stdout.strip()
        return sha + ("-本機有未commit的修改" if dirty else "")
    except Exception:
        return ""


def write_env_yaml(env: dict) -> str:
    """gcloud 的 --env-vars-file 要 YAML；每個值用 JSON 字串寫（JSON 字串本身就是合法的 YAML），
    特殊字元（: # , 引號）都不會出問題。檔案放暫存資料夾，部署完馬上刪掉"""
    app_env = {k: v for k, v in env.items() if not k.startswith("DEPLOY_") and v != ""}
    app_env["COMMIT_SHA"] = git_commit()
    fd, path = tempfile.mkstemp(prefix="teatime-env-", suffix=".yaml")
    with os.fdopen(fd, "w", encoding="utf-8") as f:
        for k, v in app_env.items():
            f.write(f"{k}: {json.dumps(v, ensure_ascii=False)}\n")
    return path


def service_url(gcloud: str, env: dict) -> str:
    return run([gcloud, "run", "services", "describe", env["DEPLOY_SERVICE"], "--region", env["DEPLOY_REGION"],
                "--project", env["DEPLOY_GCP_PROJECT"], "--format", "value(status.url)"], capture=True, check=False)


def show_health(url: str) -> bool:
    """讀線上的 /api/health，一行一項印出來；全部沒有 ❌ 就回傳 True"""
    say(f"\n🔎 線上健康檢查：{url}/api/health")
    data = None
    for attempt in range(6):   # 剛部署完第一次叫醒要幾秒
        try:
            req = urllib.request.Request(f"{url}/api/health?json=1", headers={"User-Agent": "TeaTime-deploy/1.0"})
            with urllib.request.urlopen(req, timeout=60) as r:
                data = json.loads(r.read().decode("utf-8"))
            break
        except Exception as e:
            say(f"   還連不上（{type(e).__name__}），5 秒後再試…")
            time.sleep(5)
    if not data:
        say("   ❌ 後端沒有回應：到 Google Cloud Console → Cloud Run → teatime-api → 記錄（Logs）看錯誤")
        return False
    icon = {"ok": "✅", "warn": "⚠️ ", "fail": "❌"}
    for i in data["items"]:
        say(f"   {icon[i['status']]} {i['name']}：{i['detail']}")
        if i.get("fix"):
            say(f"        怎麼修：{i['fix']}")
    return data["status"] != "fail"


def sync_tutor_worker(env: dict) -> None:
    """把 Gemini 金鑰同步到星星助教的 Cloudflare Worker（GEMINI_API_KEY 第一把、GEMINI_KEYS 全部）"""
    name = env.get("DEPLOY_TUTOR_WORKER", "")
    if not name:
        die("cloudrun.env 沒有填 DEPLOY_TUTOR_WORKER（星星助教 Worker 的名稱，例如 tutor）")
    keys = [k.strip() for k in env.get("GEMINI_API_KEY", "").replace("\n", ",").split(",") if k.strip()]
    if not keys:
        die("cloudrun.env 沒有 GEMINI_API_KEY，沒有東西可以同步")
    npx = shutil.which("npx") or shutil.which("npx.cmd")
    if not npx:
        die("找不到 npx（要先安裝 Node.js）")
    fd, path = tempfile.mkstemp(prefix="teatime-worker-", suffix=".json")
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            json.dump({"GEMINI_API_KEY": keys[0], "GEMINI_KEYS": ",".join(keys)}, f)
        say(f"\n🔑 同步 {len(keys)} 把 Gemini 金鑰到 Cloudflare Worker「{name}」…")
        run([npx, "--yes", "wrangler@4", "secret", "bulk", path, "--name", name])
    finally:
        os.remove(path)


def main() -> None:
    if hasattr(sys.stdout, "reconfigure"):   # Windows 終端機預設 cp950，印不出 emoji
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    ap = argparse.ArgumentParser(description="把 TeaTime 後端部署到 Google Cloud Run")
    ap.add_argument("--env-only", action="store_true", help="只更新設定和金鑰，不重新打包程式")
    ap.add_argument("--check", action="store_true", help="不部署，只看線上健康檢查")
    ap.add_argument("--tutor-worker", action="store_true", help="另外把 Gemini 金鑰同步到星星助教的 Cloudflare Worker")
    args = ap.parse_args()

    env = read_env()
    env.setdefault("DEPLOY_REGION", "asia-east1")
    env.setdefault("DEPLOY_SERVICE", "teatime-api")
    env["DEPLOY_REGION"] = env["DEPLOY_REGION"] or "asia-east1"
    env["DEPLOY_SERVICE"] = env["DEPLOY_SERVICE"] or "teatime-api"
    gcloud = find_gcloud()

    if args.check:
        url = service_url(gcloud, env)
        if not url:
            die("Cloud Run 上還沒有這個服務，先部署一次")
        sys.exit(0 if show_health(url) else 1)

    missing = [k for k in REQUIRED if not env.get(k)]
    if missing:
        die(f"cloudrun.env 還沒填：{'、'.join(missing)}")
    if not env.get("APP_CORS_ALLOWED_ORIGINS"):
        say("⚠️  APP_CORS_ALLOWED_ORIGINS 沒填：前端網址確定後要補上再跑一次 --env-only")
    ensure_session_secret(env)

    if args.tutor_worker:
        sync_tutor_worker(env)

    project, region, service = env["DEPLOY_GCP_PROJECT"], env["DEPLOY_REGION"], env["DEPLOY_SERVICE"]
    where = ["--region", region, "--project", project]
    env_file = write_env_yaml(env)
    try:
        if args.env_only:
            say(f"\n⚙️  更新 {service} 的設定（{region}）…")
            run([gcloud, "run", "services", "update", service, *where, "--env-vars-file", env_file, "--quiet"])
        else:
            say(f"\n☁️  開啟需要的 Google Cloud 服務（已經開過的會直接跳過）…")
            run([gcloud, "services", "enable", *SERVICES, "--project", project])
            say(f"\n📦 打包 backend-py 並部署到 Cloud Run：{service}（{region}），大約 3–6 分鐘…")
            run([gcloud, "run", "deploy", service, "--source", str(ROOT / "backend-py"), *where,
                 "--env-vars-file", env_file, *RUN_FLAGS, "--quiet"])
    finally:
        os.remove(env_file)   # 裡面有金鑰，不要留在暫存資料夾

    url = service_url(gcloud, env)
    say(f"\n🎉 後端網址：{url}")
    ok = show_health(url) if url else False
    say("\n下一步（只有第一次要做）：GitHub repo → Settings → Secrets and variables → Actions → Variables，"
        f"\n   把 BACKEND_URL 改成 {url}，再到 Actions 執行一次 Deploy frontend。")
    sys.exit(0 if ok else 1)


if __name__ == "__main__":
    main()
