// RMan Offline Queue Management
// Queues POS checkouts while offline and replays them on reconnect.

class OfflineQueue {
  constructor() {
    this.queue = [];
    this.checkoutProcessor = null;
    this.init();
  }

  init() {
    try {
      const stored = localStorage.getItem("rman-offline-queue");
      if (stored) this.queue = JSON.parse(stored);
    } catch (e) {
      console.error("Failed to load offline queue:", e);
      this.queue = [];
    }
    window.addEventListener("online", () => this.sync());
  }

  setCheckoutProcessor(fn) {
    this.checkoutProcessor = fn;
  }

  enqueueCheckout(payload) {
    this.queue.unshift({
      id: Date.now() + Math.random(),
      kind: "checkout",
      payload,
      timestamp: new Date().toISOString(),
      status: "pending",
    });
    this.save();
  }

  getPending() {
    return this.queue.filter((q) => q.status === "pending");
  }

  async sync() {
    if (typeof this.checkoutProcessor !== "function") return;
    const pending = this.getPending();
    if (!pending.length) return;

    for (const entry of pending) {
      try {
        await this.checkoutProcessor(entry.payload);
        this.queue = this.queue.filter((q) => q.id !== entry.id);
      } catch (err) {
        console.error("Failed to sync checkout:", err);
      }
    }
    this.save();
  }

  save() {
    try {
      localStorage.setItem("rman-offline-queue", JSON.stringify(this.queue));
    } catch (e) {
      console.error("Failed to save offline queue:", e);
    }
  }
}

if (typeof module !== "undefined" && module.exports) {
  module.exports = OfflineQueue;
} else {
  window.OfflineQueue = OfflineQueue;
}
