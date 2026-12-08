/*
 * Veronica service worker. Its only jobs are to make the app installable
 * and to let the app screen open when the connection is poor.
 *
 * Updates always reach people:
 * - Pages and files are fetched from the network FIRST. A saved copy is used
 *   only when the network is unavailable, so a new deployment shows up on the
 *   next load. Nobody gets stuck on an old version.
 * - This file is served with "Cache-Control: no-cache", so browsers check
 *   for a new service worker on every visit, and a new one takes over at once.
 * - Business data (/api/...) is NEVER cached. It always comes from the server.
 * - If there is no connection and no saved app screen yet, a small "You're
 *   offline" page is shown instead of the browser's error page.
 * - When a new worker takes over an open page, the page shows "A new version of
 *   Veronica is ready" with a Reload button. It never reloads by itself.
 *
 * Emergency switch: if this worker ever misbehaves, replace this file with one
 * that calls self.registration.unregister() and deploy.
 */
const CACHE = 'veronica-shell-v3';

// No business data, no client names: just a friendly message. Self-contained, so it needs no network.
const OFFLINE_PAGE = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="theme-color" content="#1f5f5b"><title>Veronica: offline</title>
<style>body{margin:0;font:18px/1.5 system-ui,sans-serif;background:#faf7f2;color:#2a2622;display:grid;min-height:100vh;place-items:center}
main{max-width:28rem;padding:24px}h1{color:#1f5f5b;font-size:1.6rem;margin:0 0 8px}
a{display:inline-block;margin-top:12px;padding:12px 20px;border-radius:10px;background:#1f5f5b;color:#fff;text-decoration:none;font-weight:700}</style>
</head><body><main><h1>You're offline</h1>
<p>Veronica needs an internet connection to show your schedule. Check your Wi-Fi or mobile data, then try again.</p>
<a href="/">Try Again</a></main></body></html>`;

function offlinePage() {
  return new Response(OFFLINE_PAGE, {
    status: 503,
    headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' },
  });
}

self.addEventListener('install', (event) => {
  event.waitUntil(self.skipWaiting());
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((key) => key !== CACHE).map((key) => caches.delete(key))))
      .then(() => self.clients.claim()),
  );
});

/** Keep only the files the newest page uses, so old versions don't pile up. */
async function keepOnlyCurrentAssets(html) {
  const current = new Set(Array.from(html.matchAll(/\/assets\/[^"'\s)]+/g), (match) => match[0]));
  if (!current.size) return;
  const cache = await caches.open(CACHE);
  for (const request of await cache.keys()) {
    const { pathname } = new URL(request.url);
    // Fonts are referenced from the stylesheet, not the page, so keep them.
    if (pathname.startsWith('/assets/') && !current.has(pathname) && !/\.(woff2?|ttf)$/.test(pathname)) {
      await cache.delete(request);
    }
  }
}

self.addEventListener('fetch', (event) => {
  const request = event.request;
  const url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== self.location.origin || url.pathname.startsWith('/api/')) return;

  const isPage = request.mode === 'navigate';
  const key = isPage ? '/' : request;

  event.respondWith(
    fetch(request)
      .then((response) => {
        if (response.ok && response.type === 'basic') {
          const copy = response.clone();
          event.waitUntil(
            caches.open(CACHE).then(async (cache) => {
              await cache.put(key, copy.clone());
              if (isPage) await keepOnlyCurrentAssets(await copy.text());
            }),
          );
        }
        return response;
      })
      .catch(() => caches.match(key).then((cached) => cached || (isPage ? offlinePage() : Response.error()))),
  );
});
