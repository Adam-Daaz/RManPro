"use strict";
// The cache name carries the app version from the registration URL
// (/sw.js?v=<version>). A new deploy opens a new cache; activate deletes the
// old ones, so the till never keeps working on last week's JavaScript.
const VERSION_PARAM = new URL(self.location.href).searchParams.get("v");
const VERSION = VERSION_PARAM || "dev";
const CACHE_PREFIX = "rman-pos-";
const CACHE = CACHE_PREFIX + VERSION;
const SHELL = [
  "/pos.html",
  "/css/app.css",
  "/js/pos.js",
  "/js/i18n.js",
  "/js/nav.js",
  "/js/offline-queue.js",
  "/js/sync-client.js",
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(CACHE)
      .then((cache) => cache.addAll(SHELL))
      .catch(() => {})
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((key) => key.startsWith(CACHE_PREFIX) && key !== CACHE)
            .map((key) => caches.delete(key))
        )
      )
      .then(() => (self.clients && self.clients.claim ? self.clients.claim() : undefined))
  );
});

self.addEventListener("message", (event) => {
  if (event.data && event.data.type === "SKIP_WAITING") self.skipWaiting();
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  // API answers depend on stock, prices and the session: always ask the server.
  if (url.pathname.startsWith("/api/")) return;

  const isPage =
    request.mode === "navigate" || url.pathname === "/" || url.pathname.endsWith(".html");
  if (isPage) {
    // Network first: a new deploy shows at once. The cache keeps POS open offline.
    event.respondWith(
      fetch(request)
        .then((response) => {
          if (response && response.ok) {
            const copy = response.clone();
            caches
              .open(CACHE)
              .then((cache) => cache.put(request, copy))
              .catch(() => {});
          }
          return response;
        })
        .catch(() =>
          caches.match(request).then((cached) => cached || caches.match("/pos.html"))
        )
    );
    return;
  }

  // Static files are versioned by URL, so cache first and fill on a miss.
  event.respondWith(
    caches.match(request).then((cached) => {
      if (cached) return cached;
      return fetch(request).then((response) => {
        if (response && response.ok) {
          const copy = response.clone();
          caches
            .open(CACHE)
            .then((cache) => cache.put(request, copy))
            .catch(() => {});
        }
        return response;
      });
    })
  );
});
