# ======================================================================
# 檔案：backend-py/Dockerfile
# 這是什麼：把後端（FastAPI + 5 個 MCP server + AI 助理）包成容器，放到 Google Cloud Run（也能放 Render 這類主機）。
#   本機開發不用它（照舊 start.bat）。步驟在 repo 根目錄的 DEPLOY.md。
#   資料庫用環境變數 DATABASE_URL（Supabase 的 Postgres）；沒設就會用容器裡的 SQLite，重開就不見。
# ======================================================================
FROM python:3.13-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PYTHONIOENCODING=utf-8

# 出題編輯器匯出 PDF 用 typst；中文字型用 Noto CJK（明體、黑體）和文鼎 UKai／UMing（楷書、明體，考卷常用）
#   routers/typst.py 會用 --font-path 把 /usr/share/fonts 告訴 typst（容器沒有 fontconfig，typst 自己找不到）
ARG TYPST_VERSION=0.13.1
RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates curl xz-utils fonts-noto-cjk fonts-arphic-ukai fonts-arphic-uming \
 && curl -fsSL "https://github.com/typst/typst/releases/download/v${TYPST_VERSION}/typst-x86_64-unknown-linux-musl.tar.xz" \
    | tar -xJ -C /tmp \
 && mv /tmp/typst-x86_64-unknown-linux-musl/typst /usr/local/bin/typst \
 && rm -rf /tmp/typst-* /var/lib/apt/lists/*

WORKDIR /app
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt
COPY . .

# Cloud Run／Render 會給 PORT；前面有 Cloudflare Worker 轉送，所以相信它帶的 X-Forwarded-*
# exec：讓 uvicorn 直接收到停機訊號（Cloud Run 換版本時會好好收尾，不會被硬砍）
CMD ["sh", "-c", "exec uvicorn main:app --host 0.0.0.0 --port ${PORT:-8000} --proxy-headers --forwarded-allow-ips='*'"]
