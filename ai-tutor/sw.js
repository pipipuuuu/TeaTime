// 星星助教 PWA 的 Service Worker
// - 畫面檔案先存在手機裡，沒網路也打得開（AI 對話還是需要網路）
// - 網頁本身用「先抓網路、失敗才用快取」，這樣改版後學生會拿到新版
// - 上課提醒的通知由 reminder.js 呼叫 showNotification 顯示

const CACHE = 'star-tutor-v1';
const SHELL = ['./', './index.html', './reminder.js', './manifest.webmanifest', './star-idle.png', './star-talk.png', './icon-192.png', './icon-512.png'];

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

  if (req.mode === 'navigate') {
    e.respondWith(
      fetch(req).then((res) => {
        const copy = res.clone();
        caches.open(CACHE).then((c) => c.put('./index.html', copy));
        return res;
      }).catch(() => caches.match('./index.html'))
    );
    return;
  }
  e.respondWith(caches.match(req).then((hit) => hit || fetch(req)));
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
