// Offline support: precache every file of this build, serve from cache first.
// The build replaces VERSION and FILES; a new version replaces the old cache.
const VERSION = "saa-876c00410b1a";
const FILES = ["./", "apple-touch-icon.png", "data.js", "exam.html", "fonts/atkinson-next-italic.woff2", "fonts/atkinson-next.woff2", "icon-192.png", "icon-512.png", "icon-maskable-512.png", "icon.svg", "manifest.webmanifest"];

self.addEventListener("install", event => {
  event.waitUntil(caches.open(VERSION).then(cache => cache.addAll(FILES)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", event => {
  event.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(k => k !== VERSION).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", event => {
  const req = event.request;
  if (req.method !== "GET" || new URL(req.url).origin !== self.location.origin) return;
  const isPage = req.mode === "navigate";
  event.respondWith(
    caches.open(VERSION).then(async cache => {
      // Pages are cached by file, whatever hash or query the URL carries.
      const page = new URL(req.url).pathname.endsWith("exam.html") ? "exam.html" : "./";
      const hit = await cache.match(isPage ? page : req, { ignoreSearch: true });
      if (hit) return hit;
      try {
        const res = await fetch(req);
        if (res.ok) cache.put(req, res.clone());
        return res;
      } catch {
        return (await cache.match("./")) || Response.error();
      }
    })
  );
});
