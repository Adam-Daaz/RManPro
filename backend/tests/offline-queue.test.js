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
    expect(calls[0]).toEqual({ foo: 1 });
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
    expect(q2.getPending()[0].payload).toEqual({ foo: 4 });
  });
});
