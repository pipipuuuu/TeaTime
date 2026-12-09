// ======================================================================
// 檔案：teatime-frontend/worker/index.js
// 這是什麼：Cloudflare Worker。網站檔案（dist/）由 Cloudflare 直接給；/api/* 原封不動轉給後端（Google Cloud Run）：
//   MCP（/api/mcp/...）、登入、教材、AI 助理、LINE webhook（簽名在 header，body 不能動）都一樣轉。
//   後端網址在環境變數 BACKEND_URL（wrangler.jsonc／GitHub Actions 設定）。
// ======================================================================
export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (!url.pathname.startsWith('/api/')) return env.ASSETS.fetch(request);

    const backend = (env.BACKEND_URL || '').replace(/\/$/, '');
    if (!backend) {
      return Response.json({ detail: '還沒設定後端網址（BACKEND_URL），請看 DEPLOY.md' }, { status: 503 });
    }

    const target = new URL(url.pathname + url.search, backend);
    const headers = new Headers(request.headers);
    headers.delete('host'); // 用後端自己的網域
    headers.set('X-Forwarded-Host', url.host);
    headers.set('X-Forwarded-Proto', 'https');
    const ip = request.headers.get('CF-Connecting-IP');
    if (ip) headers.set('X-Forwarded-For', ip);

    try {
      return await fetch(target, {
        method: request.method,
        headers,
        body: ['GET', 'HEAD'].includes(request.method) ? undefined : request.body,
        redirect: 'manual',
      });
    } catch (e) {
      // 後端沒在跑或正在換版本：請使用者再試一次；負責部署的人打開 /api/health 看哪裡壞掉
      return Response.json({ detail: `後端連不上，請過 30 秒再試一次（${e.message}）` }, { status: 502 });
    }
  },
};
