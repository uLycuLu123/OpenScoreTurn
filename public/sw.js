const CACHE_NAME = "openscoreturn-shell-v3";
const SCOPE_URL = new URL(self.registration.scope);
const HOME_URL = SCOPE_URL.toString();
const scopedAsset = (filename) => new URL(filename, SCOPE_URL).toString();
const CORE_ASSETS = [
  scopedAsset("manifest.webmanifest"),
  scopedAsset("icon-192.png"),
  scopedAsset("icon-512.png"),
  scopedAsset("apple-touch-icon.png"),
  scopedAsset("pdf.worker.min.mjs"),
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then(async (cache) => {
      await cache.addAll(CORE_ASSETS);
      const response = await fetch(HOME_URL);
      const html = await response.clone().text();
      await cache.put(HOME_URL, response);
      const assets = [...html.matchAll(/(?:src|href)=["']([^"']+)["']/g)]
        .map((match) => new URL(match[1], SCOPE_URL))
        .filter(
          (url) =>
            url.origin === SCOPE_URL.origin &&
            url.pathname.startsWith(SCOPE_URL.pathname) &&
            (url.pathname.includes("/_next/static/") || url.pathname.includes("/assets/")),
        )
        .map((url) => url.toString());
      await cache.addAll([...new Set(assets)]);
    }),
  );
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((key) => key !== CACHE_NAME).map((key) => caches.delete(key)))),
  );
  self.clients.claim();
});

self.addEventListener("fetch", (event) => {
  if (event.request.method !== "GET" || new URL(event.request.url).origin !== self.location.origin) return;

  if (event.request.mode === "navigate") {
    event.respondWith(
      fetch(event.request)
        .then((response) => {
          const copy = response.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(HOME_URL, copy));
          return response;
        })
        .catch(() => caches.match(HOME_URL)),
    );
    return;
  }

  event.respondWith(
    caches.match(event.request).then((cached) => {
      const refreshed = fetch(event.request).then((response) => {
        if (response.ok) caches.open(CACHE_NAME).then((cache) => cache.put(event.request, response.clone()));
        return response;
      });
      return cached ?? refreshed;
    }),
  );
});
