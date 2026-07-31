/**
 * service-worker.js
 * -----------------------------------------------------------------------
 * 앱 화면(정적 파일)을 캐시해서 "휴대폰 앱처럼" 빠르게 열리도록 합니다.
 * 주의: 시세/잔고/주문 같은 실시간 데이터(/api/...)는 절대 캐시하지 않습니다.
 * (오래된 시세로 주문 판단을 하면 안 되기 때문입니다.)
 */
const CACHE_NAME = 'coinshield-v7-shell-v1';
const SHELL_FILES = [
  '/', '/index.html', '/style.css', '/app.js',
  '/manifest.json', '/icons/icon-192.png', '/icons/icon-512.png'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(SHELL_FILES)).then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) => Promise.all(
      keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k))
    )).then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  // API 요청(실시간 데이터)은 항상 네트워크로만 보냅니다. 캐시하지 않습니다.
  if (url.pathname.startsWith('/api/')) {
    event.respondWith(fetch(event.request).catch(() => new Response(
      JSON.stringify({ ok: false, reason: '오프라인 상태입니다. 서버에 연결할 수 없습니다.' }),
      { headers: { 'Content-Type': 'application/json' } }
    )));
    return;
  }
  // 화면 파일은 캐시 우선, 실패 시 네트워크로 보완합니다.
  event.respondWith(
    caches.match(event.request).then((cached) => cached || fetch(event.request))
  );
});
