// RMan Offline Queue Management
// Queues POS checkouts while offline and replays them on reconnect.
//
// The queue is a sales ledger, so it has to be conservative:
//   * one entry per checkout, keyed by a client UUID the POS mints once — a
//     retried/re-enqueued checkout updates its entry instead of adding a twin;
//   * a single replay at a time, so two "online" events cannot send twice;
//   * exponential backoff for network/5xx errors, so a down server is not
//     hammered and the entry is not lost;
//   * 4xx answers are permanent (except 401/408/429): the entry is parked as
//     `failed` with its reason instead of blocking the queue forever;
//   * a hard cap, because localStorage is small and an unbounded queue fails
//     exactly when the restaurant needs it most.

const STORAGE_KEY = "rman-offline-queue";
const MAX_ENTRIES = 200;
// What one replay request may carry: the server's own batch cap.
const MAX_BATCH = 20;
const BASE_BACKOFF_MS = 5000;
const MAX_BACKOFF_MS = 5 * 60 * 1000;

function newClientUuid() {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  // crypto.randomUUID is only available in secure contexts (HTTPS/localhost).
  // On a plain HTTP origin we still need a reasonably unique id, so build a
  // RFC 4122 v4 UUID from getRandomValues, which is available everywhere.
  if (typeof crypto !== "undefined" && typeof crypto.getRandomValues === "function") {
    const bytes = new Uint8Array(16);
    crypto.getRandomValues(bytes);
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0"));
    return (
      hex.slice(0, 4).join("") +
      "-" +
      hex.slice(4, 6).join("") +
      "-" +
      hex.slice(6, 8).join("") +
      "-" +
      hex.slice(8, 10).join("") +
      "-" +
      hex.slice(10, 16).join("")
    );
  }
  return "cq-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 10);
}

class OfflineQueue {
  /** Mint a client-side id safely, even on a plain HTTP origin. */
  static newClientUuid() {
    return newClientUuid();
  }

  newClientUuid() {
    return newClientUuid();
  }

  constructor(options = {}) {
    this.queue = [];
    this.checkoutProcessor = null;
    this.batchProcessor = null;
    this.syncing = false;
    this.maxEntries = Number(options.maxEntries) > 0 ? Number(options.maxEntries) : MAX_ENTRIES;
    this.init();
  }

  init() {
    try {
      const stored = localStorage.getItem(STORAGE_KEY);
      if (stored) this.queue = this.normalise(JSON.parse(stored));
    } catch (e) {
      console.error("Failed to load offline queue:", e);
      this.queue = [];
    }
    if (typeof window !== "undefined" && window.addEventListener) {
      window.addEventListener("online", () => this.sync());
    }
  }

  /** Entries written by older builds have no client uuid or attempt data. */
  normalise(entries) {
    if (!Array.isArray(entries)) return [];
    return entries
      .filter((entry) => entry && entry.payload)
      .map((entry) => {
        const clientUuid = entry.client_uuid || String(entry.id || newClientUuid());
        return {
          id: clientUuid,
          client_uuid: clientUuid,
          kind: entry.kind || "checkout",
          payload: { ...entry.payload, clientUuid: entry.payload.clientUuid || clientUuid },
          timestamp: entry.timestamp || new Date().toISOString(),
          status: entry.status === "failed" ? "failed" : "pending",
          attempts: Number(entry.attempts || 0),
          next_attempt_at: Number(entry.next_attempt_at || 0),
          last_error: entry.last_error || null,
        };
      });
  }

  setCheckoutProcessor(fn) {
    this.checkoutProcessor = fn;
  }

  /** Replay the whole due queue in one request (the server answers per entry). */
  setBatchProcessor(fn) {
    this.batchProcessor = fn;
  }

  /**
   * Queue (or refresh) one checkout.
   * @returns {{ok: boolean, client_uuid: string, reason?: string}}
   */
  enqueueCheckout(payload = {}) {
    const clientUuid = payload.clientUuid || newClientUuid();
    const entry = {
      id: clientUuid,
      client_uuid: clientUuid,
      kind: "checkout",
      payload: { ...payload, clientUuid },
      timestamp: new Date().toISOString(),
      status: "pending",
      attempts: 0,
      next_attempt_at: 0,
      last_error: null,
    };

    const existing = this.queue.findIndex((q) => q.id === clientUuid);
    if (existing >= 0) {
      // Same checkout again: keep its progress, refresh the payload.
      const previous = this.queue[existing];
      this.queue[existing] = {
        ...entry,
        attempts: Number(previous.attempts || 0),
        next_attempt_at: Number(previous.next_attempt_at || 0),
      };
    } else {
      if (this.queue.length >= this.maxEntries) {
        const dead = this.queue.findIndex((q) => q.status === "failed");
        if (dead >= 0) {
          this.queue.splice(dead, 1);
        } else {
          return { ok: false, client_uuid: clientUuid, reason: "queue_full" };
        }
      }
      this.queue.unshift(entry);
    }

    this.save();
    return { ok: true, client_uuid: clientUuid };
  }

  getPending() {
    return this.queue.filter((q) => q.status === "pending");
  }

  getFailed() {
    return this.queue.filter((q) => q.status === "failed");
  }

  /** Replay every pending entry that is due (once; concurrent calls are ignored). */
  async sync() {
    if (typeof this.batchProcessor === "function") return this.syncBatch();
    if (typeof this.checkoutProcessor !== "function") {
      return { attempted: 0, synced: 0, failed: 0 };
    }
    if (this.syncing) return { skipped: true };

    this.syncing = true;
    const now = Date.now();
    let synced = 0;
    let failed = 0;

    try {
      const due = this.getPending().filter((q) => Number(q.next_attempt_at || 0) <= now);

      for (const entry of due) {
        try {
          await this.checkoutProcessor(entry.payload);
          this.queue = this.queue.filter((q) => q.id !== entry.id);
          synced++;
        } catch (err) {
          const stored = this.queue.find((q) => q.id === entry.id);
          if (stored) this.recordFailure(stored, err);
          if (stored && stored.status === "failed") failed++;
        }
        this.save();
      }

      return { attempted: due.length, synced, failed, remaining: this.getPending().length };
    } finally {
      this.syncing = false;
      this.save();
    }
  }

  /**
   * One request for every due entry.
   *
   * The server replies per sale, so a single rejected one is parked without
   * holding back the rest of the queue; only a failed request as a whole backs
   * the whole chunk off.
   */
  async syncBatch() {
    if (this.syncing) return { skipped: true };

    this.syncing = true;
    let synced = 0;
    let failed = 0;

    try {
      const now = Date.now();
      const due = this.getPending()
        .filter((q) => Number(q.next_attempt_at || 0) <= now)
        .slice(0, MAX_BATCH);

      if (due.length === 0) {
        return { attempted: 0, synced: 0, failed: 0, remaining: this.getPending().length };
      }

      let outcomes;
      try {
        outcomes = await this.batchProcessor(due);
      } catch (err) {
        for (const entry of due) {
          const stored = this.queue.find((q) => q.id === entry.id);
          if (!stored) continue;
          this.recordFailure(stored, err);
          if (stored.status === "failed") failed++;
        }
        this.save();
        return { attempted: due.length, synced: 0, failed, remaining: this.getPending().length };
      }

      for (const outcome of outcomes || []) {
        const stored = this.queue.find((q) => q.id === outcome.client_uuid);
        if (!stored) continue;
        if (outcome.ok) {
          this.queue = this.queue.filter((q) => q.id !== stored.id);
          synced++;
          continue;
        }
        const err = new Error(outcome.error || "sync failed");
        // A permanent rejection is the server refusing the sale itself; anything
        // else (payment fetch failed, network blip) is worth another attempt.
        err.status = Number(outcome.status) || (outcome.permanent ? 400 : 0);
        this.recordFailure(stored, err);
        if (stored.status === "failed") failed++;
      }

      return {
        attempted: due.length,
        synced,
        failed,
        remaining: this.getPending().length,
      };
    } finally {
      this.syncing = false;
      this.save();
    }
  }

  recordFailure(entry, err) {
    const status = Number(err && (err.status || err.statusCode)) || 0;
    // 401 (expired session), 408 and 429 are worth another try; any other 4xx
    // means the server rejected the data itself and will keep rejecting it.
    const permanent =
      status >= 400 && status < 500 && status !== 401 && status !== 408 && status !== 429;

    entry.attempts = Number(entry.attempts || 0) + 1;
    entry.last_error = String((err && err.message) || err);

    if (permanent) {
      entry.status = "failed";
      entry.next_attempt_at = 0;
      return;
    }

    const delay = Math.min(
      MAX_BACKOFF_MS,
      BASE_BACKOFF_MS * 2 ** Math.min(entry.attempts - 1, 10)
    );
    entry.next_attempt_at = Date.now() + delay;
  }

  save() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(this.queue));
    } catch (e) {
      console.error("Failed to save offline queue:", e);
    }
  }
}

OfflineQueue.MAX_ENTRIES = MAX_ENTRIES;

if (typeof module !== "undefined" && module.exports) {
  module.exports = OfflineQueue;
} else {
  window.OfflineQueue = OfflineQueue;
}
