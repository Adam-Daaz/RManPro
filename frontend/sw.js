const CACHE_NAME = "rman-v2";
const OFFLINE_QUEUE_KEY = "rman-offline-queue";

// Cache static assets for offline mode
const PRECACHE_URLS = [
  "/dashboard.html",
  "/pos.html",
  "/kds.html",
  "/login.html",
  "/api-docs.html",
  "/js/api.js",
  "/css/app.css",
  "/js/login.js",
  "/js/pos.js",
  "/js/kds.js",
  "/js/dashboard.js",
  "/js/admin.js",
  "/js/offline-queue.js",
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => {
      console.log("Service Worker: Precaching assets");
      return cache.addAll(PRECACHE_URLS);
    })
  );
  // Force the active worker to take control immediately
  self.clients.claim();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((keys) => {
      return Promise.all(
        keys.map((key) => {
          if (key !== CACHE_NAME) {
            return caches.delete(key);
          }
        })
      );
    })
  );
  // Take control of all pages immediately
  self.clients.claim();
});

// Handle fetch events - serve from cache, fallback to network
self.addEventListener("fetch", (event) => {
  // Skip GET requests that have a body (POST, PUT, etc.)
  if (event.request.method !== "GET") {
    event.respondWith(fetch(event.request));
    return;
  }

  event.respondWith(
    caches.match(event.request).then((cachedResponse) => {
      if (cachedResponse) {
        return cachedResponse;
      }
      return fetch(event.request).then((networkResponse) => {
        // Don't cache API routes that change frequently
        if (event.request.url.includes("/api/")) {
          return networkResponse;
        }
        // Clone the response and cache it
        const responseToCache = networkResponse.clone();
        caches.open(CACHE_NAME).then((cache) => {
          cache.put(event.request, responseToCache);
        });
        return networkResponse;
      });
    })
  );
});

// Handle message events from pages
self.addEventListener("message", (event) => {
  if (event.data && event.data.type === "clear-offline-queue") {
    // Clear the offline queue when page synchronizes
    clearQueue();
  }
});

// Offline queue management
let offlineQueue = [];

// Load queue from indexedDB or localStorage on start
function initQueue() {
  const stored = localStorage.getItem(OFFLINE_QUEUE_KEY);
  if (stored) {
    offlineQueue = JSON.parse(stored);
  }
  return offlineQueue;
}

// Add a request to the offline queue
function addToQueue(request, response) {
  const entry = {
    id: Date.now() + Math.random(),
    request: request.url,
    method: request.method,
    timestamp: new Date().toISOString(),
  };
  offlineQueue.unshift(entry);
  saveQueue();
  return entry.id;
}

// Save queue to localStorage
function saveQueue() {
  try {
    localStorage.setItem(OFFLINE_QUEUE_KEY, JSON.stringify(offlineQueue));
  } catch (e) {
    console.error("Failed to save offline queue:", e);
  }
}

// Clear the queue (call when page syncs)
function clearQueue() {
  offlineQueue = [];
  saveQueue();
}

// Expose API to pages via postMessage
self.addEventListener("message", (event) => {
  if (event.data && event.data.type === "sync-offline-queue") {
    // Send queued requests to server
    syncOfflineQueue(event.ports[0]);
  }
});

// Background sync for offline queue
self.addEventListener("sync", (event) => {
  if (event.tag === "offline-queue-sync") {
    event.waitUntil(syncOfflineQueue());
  }
});

async function syncOfflineQueue(channel) {
  if (offlineQueue.length === 0) return;

  const queue = [...offlineQueue];
  offlineQueue = [];
  saveQueue();

  for (const entry of queue) {
    try {
      const response = await fetch(entry.request, {
        method: entry.method || "GET",
        headers: {
          "Content-Type": "application/json",
        },
      });
      // Optionally handle response
    } catch (err) {
      console.error("Failed to sync offline queue entry:", err);
      // Re-add to queue for later retry
      offlineQueue.unshift(entry);
      saveQueue();
    }
  }
}

// Export for debugging (remove in production)
self.RMAN = { offlineQueue, addToQueue, clearQueue, saveQueue };