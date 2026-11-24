// RMan Offline Queue Management
// Handles request queuing when user is offline, automatic sync when back online

class OfflineQueue {
  constructor() {
    this.queue = [];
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

  // Get all pending requests
  getPending() {
    return this.queue.filter((q) => q.status === "pending");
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

  // Async sync with server
  async sync() {
    const pending = this.getPending();
    if (pending.length === 0) return;

    for (const request of pending) {
      try {
        const fetchOptions = {
          method: request.method,
          headers: {
            "Content-Type": "application/json",
          },
        };

        if (request.body) {
          fetchOptions.body = JSON.stringify(request.body);
        }

        const response = await fetch(request.url, fetchOptions);
        if (response.ok) {
          this.markSent(request.id);
        }
      } catch (error) {
        console.error("Failed to sync request:", error);
        // Keep in queue for next online period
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