// ======================================================================
// 檔案：ai-tutor/sw.js（public/ai-tutor/sw.js 是複本）
// 這是什麼：PWA 的 Service Worker：把畫面檔案存在手機裡，沒網路也打得開；上課提醒的通知。
// ======================================================================
// 星星助教 PWA 的 Service Worker
// - 畫面檔案先存在手機裡，沒網路也打得開（AI 對話還是需要網路）
// - 所有檔案都「先抓網路、失敗才用快取」，這樣改版後學生重新整理就是新版（上課畫筆等功能老師、學生要同一版）
// - 上課提醒的通知由 home.js 呼叫 showNotification 顯示

const CACHE = 'star-tutor-v34';
const SHELL = ['./', './index.html', './home.js', './theme.css', './manifest.webmanifest', './star-idle.png', './star-talk.png', './icon-192.png', './icon-512.png'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  const url = new URL(req.url);
  // 只處理自己網域的 GET；AI（Worker / Claude API）和 config.js 一律走網路
  if (req.method !== 'GET' || url.origin !== self.location.origin || url.pathname.endsWith('/config.js')) return;

  const key = req.mode === 'navigate' ? './index.html' : req;
  e.respondWith(
    fetch(req).then((res) => {
      if (res.ok) { const copy = res.clone(); caches.open(CACHE).then((c) => c.put(key, copy)); }
      return res;
    }).catch(() => caches.match(key))
  );
});

// 點通知時打開（或切回）APP
self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  e.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((list) => {
      const win = list.find((c) => 'focus' in c);
      return win ? win.focus() : self.clients.openWindow('./index.html');
    })
  );
});
