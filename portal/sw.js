const CACHE_NAME = "mg-portal-shell-v2-p26";
// Install revision: mobile sales cards.
const SHELL_URLS = [
  "/portal/",
  "/portal/manifest.webmanifest",
  "/portal/offline",
  "/assets/css/styles.css",
  "/assets/css/tokens.css",
  "/assets/css/base.css",
  "/assets/css/layout.css",
  "/assets/css/components.css",
  "/assets/css/portal.css",
  "/assets/js/format.js",
  "/assets/css/polish.css",
  "/assets/js/portal/api.js",
  "/assets/js/portal/app.js",
  "/assets/js/portal/modules.js",
  "/assets/js/portal/client-links.js",
  "/assets/js/portal/client-review.js",
  "/assets/js/portal/oversight.js",
  "/assets/js/portal/scheduling.js",
  "/assets/js/portal/post-event-report.js",
  "/assets/js/portal/event-mode.js",
  "/assets/js/portal/pos.js",
  "/assets/js/portal/offline-db.js",
  "/assets/js/portal/calendar-ui.js",
  "/assets/js/portal/framebust.js",
  "/assets/img/icon-192.png",
  "/assets/img/icon-512.png",
  "/assets/img/apple-touch-icon.png",
  "/assets/img/logo.webp"
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then((cache) => cache.addAll(SHELL_URLS))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  // Never cache API calls, auth endpoints, or cross-origin Worker requests.
  if (url.origin !== self.location.origin || url.pathname.startsWith("/api/")) {
    return;
  }
  if (req.mode === "navigate") {
    event.respondWith((async () => {
      const portalNav = url.pathname === "/portal" || url.pathname.startsWith("/portal/");
      try {
        const res = await fetch(req);
        if (res.ok && url.pathname.startsWith("/portal/")) {
          const copy = res.clone();
          caches.open(CACHE_NAME).then((c) => c.put(req, copy)).catch(() => {});
        }
        // Portal screens use hash routes. An unknown portal page that returns 404
        // shows the portal's offline page, whether or not the browser reports being online.
        if (portalNav && (res.status === 404 || res.status >= 500)) {
          const cached = await caches.match(req, { ignoreSearch: true });
          if (cached) return cached;
          return (await caches.match("/portal/offline")) || res;
        }
        return res;
      } catch {
        const cached = await caches.match(req, { ignoreSearch: true });
        if (cached && cached.ok) return cached;
        if (portalNav && url.pathname !== "/portal/" && url.pathname !== "/portal") {
          return (await caches.match("/portal/offline")) || caches.match("/portal/");
        }
        return (await caches.match("/portal/")) || caches.match("/portal/offline");
      }
    })());
    return;
  }
  event.respondWith(
    caches.match(req).then((cached) => {
      const network = fetch(req).then((res) => {
        if (res.ok && (url.pathname.startsWith("/portal/") || url.pathname.startsWith("/assets/"))) {
          const copy = res.clone();
          caches.open(CACHE_NAME).then((c) => c.put(req, copy)).catch(() => {});
        }
        return res;
      }).catch(() => cached);
      return cached || network;
    })
  );
});
