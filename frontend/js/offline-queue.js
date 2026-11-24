// RMan Offline Queue Management
// Handles request queuing when user is offline, automatic sync when back online

function authHeaders(extra = {}) {
  const token = localStorage.getItem("access_token");
  return token ? { ...extra, Authorization: `Bearer ${token}` } : extra;
}

class OfflineQueue {
  constructor() {
    this.queue = [];
    this.checkoutProcessor = null;
    this.init();
  }

  init() {
    // Load any existing queue from localStorage
    const stored = localStorage.getItem("rman-offline-queue");
    if (stored) {
      this.queue = JSON.parse(stored);
    }
    // Set up online/offline event listeners
    this.setupEventListeners();
  }

  setupEventListeners() {
    window.addEventListener("online", () => this.sync());
    window.addEventListener("offline", () => this.queueRequests());
  }

  // Register a function used to replay queued checkouts.
  setCheckoutProcessor(fn) {
    this.checkoutProcessor = fn;
  }

  // Queue a full POS checkout (order + payment) for later replay.
  enqueueCheckout(payload) {
    const entry = {
      id: Date.now() + Math.random(),
      kind: "checkout",
      payload,
      timestamp: new Date().toISOString(),
      status: "pending",
    };
    this.queue.unshift(entry);
    this.save();
    return entry.id;
  }

  // Add a request to the queue
  enqueue(method, url, body = null) {
    const entry = {
      id: Date.now() + Math.random(),
      method,
      url,
      body: body || {},
      timestamp: new Date().toISOString(),
      status: "pending",
    };
    this.queue.unshift(entry);
    this.save();
    return entry.id;
  }

  // Mark a queued request as sent
  markSent(id) {
    const entry = this.queue.find((q) => q.id === id);
    if (entry) {
      entry.status = "sent";
      this.save();
    }
  }

  // Clear the queue (call after successful sync)
  clear() {
    this.queue = [];
    this.save();
  }

  // Save queue to localStorage
  save() {
    try {
      localStorage.setItem("rman-offline-queue", JSON.stringify(this.queue));
    } catch (e) {
      console.error("Failed to save offline queue:", e);
    }
  }

  // Get all pending requests (including checkouts)
  getPending() {
    return this.queue.filter((q) => q.status === "pending");
  }

  // Async sync with server
  async sync() {
    const pending = this.getPending();
    if (pending.length === 0) return;

    for (const entry of pending) {
      try {
        if (entry.kind === "checkout") {
          if (typeof this.checkoutProcessor === "function") {
            await this.checkoutProcessor(entry.payload);
            this.markSent(entry.id);
          }
          continue;
        }
        const fetchOptions = {
          method: entry.method,
          headers: authHeaders({ "Content-Type": "application/json" }),
        };
        if (entry.body) fetchOptions.body = JSON.stringify(entry.body);
        const response = await fetch(entry.url, fetchOptions);
        if (response.ok) this.markSent(entry.id);
      } catch (error) {
        console.error("Failed to sync entry:", error);
      }
    }
    this.save();
  }
}

// Export for use in other modules
if (typeof module !== "undefined" && module.exports) {
  module.exports = OfflineQueue;
} else {
  window.OfflineQueue = OfflineQueue;
}