"use strict";

/**
 * Phase 5 item 5: WebSocket fanout across server instances.
 *
 * - local mode keeps the old single-process behaviour;
 * - pg mode sends room events over LISTEN/NOTIFY so a second instance delivers
 *   to its own local sockets;
 * - close_tenant reaches every instance with code 4403;
 * - malformed or non-restaurant rooms are ignored;
 * - a failed listener does not block local delivery.
 */

const { Client } = require("pg");
const { createFanout, ROOM_RE, MAX_PAYLOAD_BYTES } = require("../src/ws/fanout");
const config = require("../src/config");

const TENANT_A = "a0000000-0000-0000-0000-0000000000a5";
const TENANT_B = "a0000000-0000-0000-0000-0000000000b5";

function waitFor(check, timeoutMs = 3000) {
  const started = Date.now();
  return new Promise((resolve, reject) => {
    const tick = () => {
      if (check()) return resolve();
      if (Date.now() - started > timeoutMs) return reject(new Error("timeout"));
      setTimeout(tick, 20);
    };
    tick();
  });
}

function makeHandler(bucket) {
  return {
    publish: (room, payload) => bucket.messages.push({ room, payload }),
    closeTenant: (tenantId, code, reason) => bucket.closes.push({ tenantId, code, reason }),
  };
}

describe("websocket fanout", () => {
  it("local mode publishes and closes through the local transport", async () => {
    const bucket = { messages: [], closes: [] };
    const f = createFanout({ getMode: () => "local", handlers: makeHandler(bucket) });
    await f.start();
    f.publish(`restaurant:${TENANT_A}`, { type: "order:new", id: "1" });
    f.closeTenant(TENANT_A);
    expect(bucket.messages).toHaveLength(1);
    expect(bucket.closes).toEqual([{ tenantId: TENANT_A, code: 4403, reason: "tenant_archived" }]);
    expect(f.isConnected()).toBe(false);
    f.stop();
  });

  it("pg mode delivers events and tenant closes to another instance", async () => {
    const channel = `rman_ws_fanout_test_${Date.now()}`;
    const connectionString = config.systemDatabaseUrl;
    const clientFactory = () =>
      new Client({ connectionString, application_name: "rman-ws-test" });

    const a = { messages: [], closes: [] };
    const b = { messages: [], closes: [] };
    const fa = createFanout({
      getMode: () => "pg",
      handlers: makeHandler(a),
      clientFactory,
      channel,
    });
    const fb = createFanout({
      getMode: () => "pg",
      handlers: makeHandler(b),
      clientFactory,
      channel,
    });
    await fa.start();
    await fb.start();
    expect(fa.isConnected()).toBe(true);
    expect(fb.isConnected()).toBe(true);
    try {
      fa.publish(`restaurant:${TENANT_A}`, { type: "order:new", order_id: "o-1" });
      expect(a.messages).toHaveLength(1); // local delivery is immediate
      await waitFor(() => b.messages.length === 1);
      expect(b.messages[0]).toEqual({
        room: `restaurant:${TENANT_A}`,
        payload: { type: "order:new", order_id: "o-1" },
      });

      // Other tenant's sockets on B must not receive A's event.
      expect(b.messages.some((m) => m.room === `restaurant:${TENANT_B}`)).toBe(false);

      fb.closeTenant(TENANT_A);
      expect(b.closes).toHaveLength(1);
      await waitFor(() => a.closes.length === 1);
      expect(a.closes[0]).toEqual({ tenantId: TENANT_A, code: 4403, reason: "tenant_archived" });

      // Invalid rooms and tenant ids are ignored by the receiver.
      const raw = new Client({ connectionString, application_name: "rman-ws-test-raw" });
      await raw.connect();
      try {
        await raw.query("SELECT pg_notify($1, $2)", [channel, JSON.stringify({ type: "room_event", room: "evil", event: {} })]);
        await raw.query("SELECT pg_notify($1, $2)", [channel, JSON.stringify({ type: "close_tenant", tenant_id: "not-a-uuid" })]);
      } finally {
        await raw.end();
      }
      await new Promise((resolve) => setTimeout(resolve, 250));
      expect(a.messages).toHaveLength(1);
      expect(b.messages).toHaveLength(1);
      expect(a.closes).toHaveLength(1);
      expect(b.closes).toHaveLength(1);

      // Oversized payloads stay local and do not break the caller.
      const big = { text: "x".repeat(MAX_PAYLOAD_BYTES + 100) };
      fa.publish(`restaurant:${TENANT_B}`, big);
      expect(a.messages).toHaveLength(2);
      await new Promise((resolve) => setTimeout(resolve, 150));
      expect(b.messages).toHaveLength(1);
      expect(ROOM_RE.test("restaurant:not-a-uuid")).toBe(false);
    } finally {
      fa.stop();
      fb.stop();
    }
  });

  it("keeps local delivery working when the listener cannot connect", async () => {
    const bucket = { messages: [], closes: [] };
    const f = createFanout({
      getMode: () => "pg",
      handlers: makeHandler(bucket),
      clientFactory: () => ({
        connect: async () => {
          throw new Error("db down");
        },
        on: () => {},
        query: async () => {},
        end: async () => {},
      }),
    });
    await f.start();
    expect(f.isConnected()).toBe(false);
    expect(() => f.publish(`restaurant:${TENANT_A}`, { type: "order:new" })).not.toThrow();
    expect(() => f.closeTenant(TENANT_A)).not.toThrow();
    expect(bucket.messages).toHaveLength(1);
    expect(bucket.closes).toHaveLength(1);
    f.stop();
  });
});
