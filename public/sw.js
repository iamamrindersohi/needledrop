// NeedleDrop service worker: opens the app instantly from a saved copy and refreshes it in the
// background. Audio is NOT handled here (app.js keeps songs in Cache Storage and plays blob: URLs).
const SHELL_CACHE = 'needledrop-shell-v1';
const KEEP_CACHES = new Set([SHELL_CACHE, 'needledrop-audio-v1']);
const scopeBase = new URL('./', self.registration.scope).pathname;
const ICONS = ['apple-touch-icon.png', 'icon-192.png', 'icon-512.png', 'manifest.webmanifest'].map(f => scopeBase + f);
const VERSIONED = new Set(['app.js', 'style.css', 'queue.js'].map(f => scopeBase + f));

self.addEventListener('install', event => {
  // Chrome/Edge 123+ (Static Routing API): songs, covers, the song list and sign-in go straight to the
  // network without waking this worker first. A sleeping worker can add a noticeable delay on phones.
  if (scopeBase === '/' && typeof event.addRoutes === 'function' && typeof URLPattern === 'function') {
    event.waitUntil(event.addRoutes(['/api/*', '/listen/*', '/__login'].map(pathname => ({
      condition: {urlPattern: new URLPattern({pathname})},
      source: 'network'
    }))).catch(() => {}));
  }
  event.waitUntil(
    caches.open(SHELL_CACHE).then(cache => cache.addAll(ICONS)).catch(() => {}).then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(k => (k.startsWith('needledrop-') || k.startsWith('turntable-')) && !KEEP_CACHES.has(k)).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

async function notify(message) {
  for (const client of await self.clients.matchAll({type: 'window'})) client.postMessage(message);
}

// Stale-while-revalidate for the page: show the saved copy now, fetch the fresh one for next time.
async function servePage(event) {
  const cache = await caches.open(SHELL_CACHE);
  const cached = await cache.match(scopeBase);
  const fresh = fetch(event.request).then(async response => {
    const html = (response.headers.get('content-type') || '').includes('text/html');
    if (response.type === 'opaqueredirect' || response.redirected || !response.ok || !html) {
      // Signed out (redirect to login) or an error: never keep or show a stale copy for that.
      if (response.type === 'opaqueredirect' || response.redirected || response.status === 401 || response.status === 403) {
        await cache.delete(scopeBase);
        if (cached) notify({type: 'auth'});
      }
      return response;
    }
    const build = r => r.headers.get('x-build') || r.headers.get('etag');
    const changed = cached && build(cached) !== build(response);
    await cache.put(scopeBase, response.clone());
    if (changed) notify({type: 'shell-updated'});
    return response;
  });
  if (cached) {
    event.waitUntil(fresh.catch(() => {}));
    return cached;
  }
  return fresh;
}

// Hashed app files never change under the same ?v=, so serve them from the cache first.
async function serveVersioned(request, url) {
  const cache = await caches.open(SHELL_CACHE);
  const hit = await cache.match(request);
  if (hit) return hit;
  const response = await fetch(request);
  if (response.ok && !response.redirected) {
    await cache.put(request, response.clone());
    // Drop older builds of the same file.
    for (const key of await cache.keys()) {
      const old = new URL(key.url);
      if (old.pathname === url.pathname && old.search !== url.search) cache.delete(key);
    }
  }
  return response;
}

self.addEventListener('fetch', event => {
  const {request} = event;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  if (request.mode === 'navigate' && (url.pathname === scopeBase || url.pathname === scopeBase + 'index.html') && !url.search) {
    event.respondWith(servePage(event));
    return;
  }
  if (VERSIONED.has(url.pathname) && url.searchParams.has('v')) {
    event.respondWith(serveVersioned(request, url).catch(() => fetch(request)));
    return;
  }
  if (ICONS.includes(url.pathname)) {
    event.respondWith(
      caches.open(SHELL_CACHE).then(async cache => (await cache.match(request)) || fetch(request))
    );
  }
  // Everything else (API, audio, login, share links) goes straight to the network.
});
