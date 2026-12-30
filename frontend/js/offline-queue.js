"use strict";

function getStorage() {
  if (typeof localStorage !== "undefined") return localStorage;
  if (typeof global !== "undefined" && global.localStorage) return global.localStorage;
  if (typeof window !== "undefined" && window.localStorage) return window.localStorage;
  const store = {};
  return {
    getItem: (k) => (Object.prototype.hasOwnProperty.call(store, k) ? store[k] : null),
    setItem: (k, v) => { store[k] = String(v); },
    removeItem: (k) => { delete store[k]; },
  };
}

function makeUuid() {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") return crypto.randomUUID();
  return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === "x" ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

class OfflineQueue {
  constructor(options = {}) {
    this.maxEntries = options.maxEntries || 100;
    this.storageKey = options.storageKey || "rman-offline-queue";
    this.restaurantId = (options && options.restaurantId) || null;
    this.failedKey = this.storageKey + ":failed";
    this.checkoutProcessor = null;
    this.batchProcessor = null;
    this.syncing = false;
    this.backoffMs = options.backoffMs || 5000;
    this.maxBackoffMs = options.maxBackoffMs || 60000;
    this.pending = [];
    this.failed = [];
    this.load();
  }

  load() {
    const storage = getStorage();
    try {
      const raw = storage.getItem(this.storageKey);
      this.pending = raw ? JSON.parse(raw) : [];
      if (!Array.isArray(this.pending)) this.pending = [];
    } catch (e) {
      this.pending = [];
    }
    try {
      const raw = storage.getItem(this.failedKey);
      this.failed = raw ? JSON.parse(raw) : [];
      if (!Array.isArray(this.failed)) this.failed = [];
    } catch (e) {
      this.failed = [];
    }
  }

  save() {
    const storage = getStorage();
    try {
      storage.setItem(this.storageKey, JSON.stringify(this.pending));
      storage.setItem(this.failedKey, JSON.stringify(this.failed));
    } catch (e) {
      /* ignore */
    }
  }

  setCheckoutProcessor(fn) {
    this.checkoutProcessor = fn;
  }

  setBatchProcessor(fn) {
    this.batchProcessor = fn;
  }

  newClientUuid() {
    return makeUuid();
  }

  enqueueCheckout(payload) {
    const input = payload || {};
    const clientUuid = input.clientUuid || input.client_uuid || makeUuid();
    const restaurantId = input.restaurant_id || input.restaurantId || this.restaurantId || null;
    const entryPayload = { ...input, clientUuid, client_uuid: clientUuid, restaurant_id: restaurantId };

    const existing = this.pending.find((e) => e.client_uuid === clientUuid);
    if (existing) {
      existing.payload = entryPayload;
      this.save();
      return { ok: true };
    }

    if (this.pending.length + this.failed.length >= this.maxEntries) {
      // Make room by dropping a permanently failed entry if one is queued.
      if (this.failed.length > 0) {
        this.failed.shift();
      } else {
        return { ok: false, reason: "queue_full" };
      }
    }

    const entry = {
      id: clientUuid,
      client_uuid: clientUuid,
      restaurant_id: restaurantId,
      timestamp: new Date().toISOString(),
      payload: entryPayload,
      attempts: 0,
      next_attempt_at: 0,
      status: "pending",
    };
    this.pending.push(entry);
    this.save();
    return { ok: true };
  }

  getPending() {
    return this.pending;
  }

  getFailed() {
    return this.failed;
  }

  retryFailed(id) {
    const index = this.failed.findIndex((e) => e.id === id);
    if (index < 0) return false;
    const [entry] = this.failed.splice(index, 1);
    entry.status = "pending";
    entry.next_attempt_at = 0;
    entry.attempts = 0;
    this.pending.push(entry);
    this.save();
    return true;
  }

  retryAll() {
    for (const entry of this.pending) {
      entry.next_attempt_at = 0;
      entry.status = "pending";
    }
    this.save();
    return this.pending.length;
  }

  removeFailed(id) {
    this.failed = this.failed.filter((e) => e.id !== id);
    this.save();
  }

  async sync() {
    if (this.syncing) return { synced: 0, failed: 0 };
    this.syncing = true;
    try {
      const now = Date.now();
      // A legacy entry with no restaurant tag can never be uploaded safely, so
      // it must not sit in pending forever and take room in the 100 cap. Park
      // it as failed so the cashier sees it and can delete it on purpose.
      if (this.restaurantId) {
        const legacy = this.pending.filter((e) => !e.restaurant_id);
        if (legacy.length > 0) {
          this.pending = this.pending.filter((e) => e.restaurant_id);
          for (const e of legacy) {
            this.failed.push({ ...e, status: "failed", last_error: "no restaurant tag: cannot upload safely" });
          }
          this.save();
        }
      }
      // Never upload another restaurant's sale.
      const due = this.pending.filter((e) => (e.next_attempt_at || 0) <= now &&
        (!this.restaurantId || (e.restaurant_id && e.restaurant_id === this.restaurantId)));
      if (due.length === 0) return { synced: 0, failed: 0 };

      if (this.batchProcessor) {
        try {
          const results = await this.batchProcessor(due);
          const map = new Map((results || []).map((r) => [r.client_uuid, r]));
          let synced = 0;
          let failed = 0;
          for (const entry of due) {
            const r = map.get(entry.client_uuid);
            if (r && r.ok) {
              this.pending = this.pending.filter((e) => e.client_uuid !== entry.client_uuid);
              synced += 1;
            } else if (r && r.permanent) {
              this.pending = this.pending.filter((e) => e.client_uuid !== entry.client_uuid);
              this.failed.push({ ...entry, last_error: r.error || "rejected" });
              failed += 1;
            } else {
              entry.attempts = (entry.attempts || 0) + 1;
              const delay = Math.min(this.maxBackoffMs, this.backoffMs * Math.pow(2, Math.max(0, entry.attempts - 1)));
              entry.next_attempt_at = Date.now() + delay;
              entry.status = "pending";
            }
          }
          this.save();
          return { synced, failed };
        } catch (err) {
          for (const entry of due) {
            entry.attempts = (entry.attempts || 0) + 1;
            const delay = Math.min(this.maxBackoffMs, this.backoffMs * Math.pow(2, Math.max(0, entry.attempts - 1)));
            entry.next_attempt_at = Date.now() + delay;
          }
          this.save();
          return { synced: 0, failed: 0 };
        }
      }

      if (this.checkoutProcessor) {
        let synced = 0;
        let failed = 0;
        for (const entry of due) {
          try {
            await this.checkoutProcessor(entry.payload);
            this.pending = this.pending.filter((e) => e.client_uuid !== entry.client_uuid);
            synced += 1;
          } catch (err) {
            entry.attempts = (entry.attempts || 0) + 1;
            const status = err && err.status;
            if (status && status >= 400 && status < 500 && status !== 401) {
              this.pending = this.pending.filter((e) => e.client_uuid !== entry.client_uuid);
              this.failed.push({ ...entry, last_error: (err && err.message) || "failed" });
              failed += 1;
            } else {
              const delay = Math.min(this.maxBackoffMs, this.backoffMs * Math.pow(2, Math.max(0, entry.attempts - 1)));
              entry.next_attempt_at = Date.now() + delay;
              entry.status = "pending";
            }
          }
        }
        this.save();
        return { synced, failed };
      }

      return { synced: 0, failed: 0 };
    } finally {
      this.syncing = false;
    }
  }
}

if (typeof window !== "undefined") {
  window.OfflineQueue = OfflineQueue;
}
if (typeof module !== "undefined" && module.exports) {
  module.exports = OfflineQueue;
}
