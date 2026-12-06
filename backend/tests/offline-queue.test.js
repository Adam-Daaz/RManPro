"use strict";

function makeStorage() {
  const store = {};
  return {
    getItem: (k) => (Object.prototype.hasOwnProperty.call(store, k) ? store[k] : null),
    setItem: (k, v) => { store[k] = String(v); },
    removeItem: (k) => { delete store[k]; },
    clear: () => { for (const k in store) delete store[k]; },
  };
}

beforeEach(() => {
  global.localStorage = makeStorage();
  global.window = { addEventListener() {} };
});

const OfflineQueue = require("../../frontend/js/offline-queue.js");

describe("OfflineQueue sync", () => {
  it("replays pending checkouts and removes them on success", async () => {
    const q = new OfflineQueue();
    const calls = [];
    q.setCheckoutProcessor(async (payload) => { calls.push(payload); });
    q.enqueueCheckout({ foo: 1 });
    expect(q.getPending()).toHaveLength(1);

    await q.sync();
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ foo: 1 });
    expect(typeof calls[0].clientUuid).toBe("string");
    expect(q.getPending()).toHaveLength(0);
  });

  it("keeps the entry when the processor throws", async () => {
    const q = new OfflineQueue();
    q.setCheckoutProcessor(async () => { throw new Error("boom"); });
    q.enqueueCheckout({ foo: 2 });
    await q.sync();
    expect(q.getPending()).toHaveLength(1);
  });

  it("does not replay when no processor is set", async () => {
    const q = new OfflineQueue();
    q.enqueueCheckout({ foo: 3 });
    await q.sync();
    expect(q.getPending()).toHaveLength(1);
  });

  it("persists and restores the queue from localStorage", () => {
    const q1 = new OfflineQueue();
    q1.enqueueCheckout({ foo: 4 });
    const q2 = new OfflineQueue();
    expect(q2.getPending()).toHaveLength(1);
    expect(q2.getPending()[0].payload.clientUuid).toBe(q2.getPending()[0].client_uuid);
    expect(q2.getPending()[0].payload.foo).toBe(4);
  });

  it("keeps one entry when the same checkout is queued again", () => {
    const q = new OfflineQueue();
    q.enqueueCheckout({ clientUuid: "sale-1", grandTotal: 10 });
    q.enqueueCheckout({ clientUuid: "sale-1", grandTotal: 10 });
    q.enqueueCheckout({ clientUuid: "sale-1", grandTotal: 12 });
    expect(q.getPending()).toHaveLength(1);
    expect(q.getPending()[0].client_uuid).toBe("sale-1");
    expect(q.getPending()[0].payload.grandTotal).toBe(12);
  });

  it("replays once even when two online events fire together", async () => {
    const q = new OfflineQueue();
    let calls = 0;
    q.setCheckoutProcessor(async () => {
      calls++;
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
    q.enqueueCheckout({ clientUuid: "sale-2" });

    await Promise.all([q.sync(), q.sync()]);
    expect(calls).toBe(1);
    expect(q.getPending()).toHaveLength(0);
  });

  it("backs off after a network failure instead of retrying at once", async () => {
    const q = new OfflineQueue();
    let calls = 0;
    q.setCheckoutProcessor(async () => {
      calls++;
      throw new Error("network down");
    });
    q.enqueueCheckout({ clientUuid: "sale-3" });

    await q.sync();
    const entry = q.getPending()[0];
    expect(entry.attempts).toBe(1);
    expect(entry.next_attempt_at).toBeGreaterThan(Date.now());

    await q.sync();
    expect(calls).toBe(1);
  });

  it("parks a rejected checkout as failed instead of blocking the queue", async () => {
    const q = new OfflineQueue();
    let calls = 0;
    q.setCheckoutProcessor(async () => {
      calls++;
      const err = new Error("order failed: 400");
      err.status = 400;
      throw err;
    });
    q.enqueueCheckout({ clientUuid: "sale-4" });

    await q.sync();
    expect(q.getPending()).toHaveLength(0);
    expect(q.getFailed()).toHaveLength(1);
    expect(q.getFailed()[0].last_error).toMatch(/400/);

    await q.sync();
    expect(calls).toBe(1);
  });

  it("keeps retrying after 401 once the backoff has passed", async () => {
    const q = new OfflineQueue();
    let calls = 0;
    q.setCheckoutProcessor(async () => {
      calls++;
      if (calls === 1) {
        const err = new Error("unauthenticated");
        err.status = 401;
        throw err;
      }
    });
    q.enqueueCheckout({ clientUuid: "sale-5" });

    await q.sync();
    expect(q.getPending()[0].status).toBe("pending");

    q.getPending()[0].next_attempt_at = 0;
    await q.sync();
    expect(calls).toBe(2);
    expect(q.getPending()).toHaveLength(0);
  });

  it("reports a full queue instead of dropping a sale silently", () => {
    const q = new OfflineQueue({ maxEntries: 2 });
    expect(q.enqueueCheckout({ clientUuid: "a" }).ok).toBe(true);
    expect(q.enqueueCheckout({ clientUuid: "b" }).ok).toBe(true);

    const rejected = q.enqueueCheckout({ clientUuid: "c" });
    expect(rejected.ok).toBe(false);
    expect(rejected.reason).toBe("queue_full");
    expect(q.getPending()).toHaveLength(2);
  });

  it("makes room in a full queue by dropping a permanently failed entry", async () => {
    const q = new OfflineQueue({ maxEntries: 1 });
    q.setCheckoutProcessor(async () => {
      const err = new Error("bad payload");
      err.status = 422;
      throw err;
    });
    q.enqueueCheckout({ clientUuid: "dead" });
    await q.sync();
    expect(q.getFailed()).toHaveLength(1);

    expect(q.enqueueCheckout({ clientUuid: "fresh" }).ok).toBe(true);
    expect(q.getPending().map((e) => e.client_uuid)).toEqual(["fresh"]);
    expect(q.getFailed()).toHaveLength(0);
  });
});
