const CACHE_NAME = 'zeeploy-cache-v3';
const OFFLINE_URL = '/offline.html';
const ASSETS_TO_CACHE = [
    OFFLINE_URL,
    '/manifest.json'
];

self.addEventListener('install', (event) => {
    event.waitUntil(
        caches.open(CACHE_NAME).then((cache) => {
            return cache.addAll(ASSETS_TO_CACHE);
        })
    );
    self.skipWaiting();
});

self.addEventListener('activate', (event) => {
    event.waitUntil(
        caches.keys().then((cacheNames) => {
            return Promise.all(
                cacheNames.map((cacheName) => {
                    if (cacheName !== CACHE_NAME) {
                        return caches.delete(cacheName);
                    }
                })
            );
        })
    );
    self.clients.claim();
});

self.addEventListener('fetch', (event) => {
    const url = new URL(event.request.url);

    // Only handle same-origin requests — skip ALL external/cross-origin fetches
    // This prevents CSP violations when the SW tries to fetch external resources
    if (url.origin !== self.location.origin) {
        return; // Let the browser handle it natively
    }

    // Skip API calls — they should never be cached
    if (url.pathname.startsWith('/api/')) {
        return; // Let the browser handle it natively
    }

    // Skip WebSocket upgrade requests
    if (event.request.headers.get('upgrade') === 'websocket') {
        return;
    }

    // For navigation requests, try network first, fall back to offline page
    if (event.request.mode === 'navigate') {
        event.respondWith(
            fetch(event.request).catch(() => {
                return caches.match(OFFLINE_URL);
            })
        );
        return;
    }

    // For same-origin static assets, use cache-first strategy
    event.respondWith(
        caches.match(event.request).then((response) => {
            return response || fetch(event.request).catch(() => {
                return new Response('', { status: 408, statusText: 'Offline' });
            });
        })
    );
});
