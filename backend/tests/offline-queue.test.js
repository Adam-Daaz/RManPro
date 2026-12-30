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

  it("replays the whole due queue in one batch request", async () => {
    const q = new OfflineQueue();
    const batches = [];
    q.setBatchProcessor(async (entries) => {
      batches.push(entries.map((e) => e.client_uuid));
      return entries.map((e) => ({ client_uuid: e.client_uuid, ok: true }));
    });
    q.enqueueCheckout({ clientUuid: "b-1" });
    q.enqueueCheckout({ clientUuid: "b-2" });
    q.enqueueCheckout({ clientUuid: "b-3" });

    const result = await q.sync();
    expect(batches).toHaveLength(1);
    expect(batches[0].sort()).toEqual(["b-1", "b-2", "b-3"]);
    expect(result.synced).toBe(3);
    expect(q.getPending()).toHaveLength(0);
  });

  it("parks only the sale the batch rejected", async () => {
    const q = new OfflineQueue();
    q.setBatchProcessor(async (entries) =>
      entries.map((e) =>
        e.client_uuid === "bad"
          ? { client_uuid: e.client_uuid, ok: false, permanent: true, error: "no such item" }
          : { client_uuid: e.client_uuid, ok: true }
      )
    );
    q.enqueueCheckout({ clientUuid: "good" });
    q.enqueueCheckout({ clientUuid: "bad" });

    const result = await q.sync();
    expect(result.synced).toBe(1);
    expect(result.failed).toBe(1);
    // The accepted sale is gone, the rejected one is kept with its reason.
    expect(q.getPending()).toHaveLength(0);
    expect(q.getFailed()).toHaveLength(1);
    expect(q.getFailed()[0].client_uuid).toBe("bad");
    expect(q.getFailed()[0].last_error).toMatch(/no such item/);
  });

  it("backs the whole batch off when the request itself fails", async () => {
    const q = new OfflineQueue();
    let calls = 0;
    q.setBatchProcessor(async () => {
      calls++;
      throw new Error("network down");
    });
    q.enqueueCheckout({ clientUuid: "c-1" });
    q.enqueueCheckout({ clientUuid: "c-2" });

    const result = await q.sync();
    expect(calls).toBe(1);
    expect(result.failed).toBe(0);
    expect(q.getPending()).toHaveLength(2);
    for (const entry of q.getPending()) {
      expect(entry.next_attempt_at).toBeGreaterThan(Date.now());
    }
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

  it("moves a parked sale back to pending when retried", async () => {
    const q = new OfflineQueue();
    q.setCheckoutProcessor(async () => {
      const err = new Error("bad payload");
      err.status = 422;
      throw err;
    });
    q.enqueueCheckout({ clientUuid: "retry-1" });
    await q.sync();
    const parked = q.getFailed()[0];

    q.retryFailed(parked.id);
    expect(q.getFailed()).toHaveLength(0);
    expect(q.getPending()).toHaveLength(1);
    expect(q.getPending()[0].next_attempt_at).toBe(0);
  });

  it("removes a parked sale when the cashier deletes it", async () => {
    const q = new OfflineQueue();
    q.setCheckoutProcessor(async () => {
      const err = new Error("bad payload");
      err.status = 422;
      throw err;
    });
    q.enqueueCheckout({ clientUuid: "drop-1" });
    await q.sync();
    const parked = q.getFailed()[0];

    q.removeFailed(parked.id);
    expect(q.getFailed()).toHaveLength(0);
  });

  it("replays a batch-rejected sale after retry and drops it on remove", async () => {
    const q = new OfflineQueue();
    let reject = true;
    q.setBatchProcessor(async (entries) =>
      entries.map((e) =>
        reject
          ? { client_uuid: e.client_uuid, ok: false, permanent: true, error: "bad payload" }
          : { client_uuid: e.client_uuid, ok: true }
      )
    );
    q.enqueueCheckout({ clientUuid: "br-1" });
    q.enqueueCheckout({ clientUuid: "br-2" });
    await q.sync();
    expect(q.getFailed()).toHaveLength(2);

    reject = false;
    q.retryFailed("br-1");
    await q.sync();
    expect(q.getPending()).toHaveLength(0);
    expect(q.getFailed().map((e) => e.id)).toEqual(["br-2"]);

    q.removeFailed("br-2");
    expect(q.getFailed()).toHaveLength(0);
  });
});

describe("OfflineQueue restaurant switch", () => {
  it("keeps restaurant A's sale queued on restaurant B and never sends it to B", async () => {
    const idA = "a0000000-0000-0000-0000-000000000001";
    const idB = "b0000000-0000-0000-0000-000000000002";
    const qA = new OfflineQueue({ restaurantId: idA });
    qA.enqueueCheckout({ clientUuid: "a-sale-1", restaurantId: idA, grandTotal: 10 });
    expect(qA.getPending()).toHaveLength(1);
    expect(qA.getPending()[0].restaurant_id).toBe(idA);

    // The cashier now logs in to restaurant B on the same device.
    const sentToB = [];
    const qB = new OfflineQueue({ restaurantId: idB });
    qB.setBatchProcessor(async (entries) => {
      sentToB.push(...entries.map((e) => e.client_uuid));
      return entries.map((e) => ({ client_uuid: e.client_uuid, ok: true }));
    });
    expect(await qB.sync()).toEqual({ synced: 0, failed: 0 });
    expect(sentToB).toHaveLength(0);
    // Still there, still tagged with A: not deleted, not moved to failed.
    expect(qB.getPending()).toHaveLength(1);
    expect(qB.getFailed()).toHaveLength(0);
    expect(qB.getPending()[0].restaurant_id).toBe(idA);

    // Back on restaurant A: the sale goes up once and leaves the queue.
    const sentToA = [];
    const qA2 = new OfflineQueue({ restaurantId: idA });
    qA2.setBatchProcessor(async (entries) => {
      sentToA.push(...entries.map((e) => e.client_uuid));
      return entries.map((e) => ({ client_uuid: e.client_uuid, ok: true }));
    });
    const resA = await qA2.sync();
    expect(resA.synced).toBe(1);
    expect(sentToA).toEqual(["a-sale-1"]);
    expect(qA2.getPending()).toHaveLength(0);
  });

  it("parks a legacy entry with no restaurant tag as failed so it frees the queue", async () => {
    global.localStorage.setItem(
      "rman-offline-queue",
      JSON.stringify([
        {
          id: "legacy-1",
          client_uuid: "legacy-1",
          payload: { clientUuid: "legacy-1" },
          attempts: 0,
          next_attempt_at: 0,
          status: "pending",
        },
      ])
    );
    const q = new OfflineQueue({ restaurantId: "b0000000-0000-0000-0000-000000000002", maxEntries: 1 });
    let calls = 0;
    q.setCheckoutProcessor(async () => { calls++; });
    expect(await q.sync()).toEqual({ synced: 0, failed: 0 });
    expect(calls).toBe(0);
    expect(q.getPending()).toHaveLength(0);
    expect(q.getFailed()).toHaveLength(1);
    expect(q.getFailed()[0].client_uuid).toBe("legacy-1");
    expect(q.getFailed()[0].last_error).toMatch(/restaurant/);
    // The cashier can remove it on purpose, and a new sale is accepted.
    q.removeFailed("legacy-1");
    expect(q.enqueueCheckout({ clientUuid: "new-sale" }).ok).toBe(true);
  });
});

describe("OfflineQueue permanent rejection", () => {
  it("moves a refused cancel to the failed list and keeps replaying the rest", async () => {
    const q = new OfflineQueue();
    q.enqueueCheckout({ clientUuid: "cancel-1", status: "cancelled" });
    q.enqueueCheckout({ clientUuid: "status-2", status: "ready" });
    q.setCheckoutProcessor(async (payload) => {
      if (payload.clientUuid === "cancel-1") {
        const err = new Error("disposition required");
        err.status = 400;
        throw err;
      }
    });

    const result = await q.sync();
    expect(result).toEqual({ synced: 1, failed: 1 });
    expect(q.getPending()).toHaveLength(0);
    expect(q.getFailed().map((e) => e.client_uuid)).toEqual(["cancel-1"]);
    expect(q.getFailed()[0].last_error).toBe("disposition required");
  });
});
