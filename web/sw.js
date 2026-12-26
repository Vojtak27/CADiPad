// Uloží aplikaci pro práci bez internetu. Výkresy ani písma tudy nejdou.
const CACHE = 'cadipad-__VERSION__';
const FILES = ['./', 'index.html', 'style.css', 'app.js', 'tools.js', 'pdf.js', 'view.js', 'store.js', 'filters.js', 'overlay.js', 'dxf.js', 'sjtsk.js', 'worker.js', 'pkg/cadipad_core.js', 'pkg/cadipad_core_bg.wasm', 'manifest.webmanifest', 'icon-180.png', 'icon-192.png', 'icon-512.png'];
addEventListener('install', e => e.waitUntil(caches.open(CACHE).then(c => c.addAll(FILES.map(f => new Request(f, { cache: 'reload' })))).then(() => skipWaiting())));
addEventListener('activate', e => e.waitUntil(caches.keys().then(k => Promise.all(k.filter(n => n.startsWith('cadipad-') && n !== CACHE).map(n => caches.delete(n)))).then(() => clients.claim())));
addEventListener('fetch', e => { if (e.request.method === 'GET' && new URL(e.request.url).origin === location.origin) e.respondWith(caches.open(CACHE).then(c => c.match(e.request, { ignoreSearch: true })).then(r => r || fetch(e.request))); });
