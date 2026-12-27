"use strict";

/**
 * WebSocket fanout between server instances.
 *
 * WS_FANOUT=local (default) delivers to sockets in this process only.
 * WS_FANOUT=pg also sends a PostgreSQL NOTIFY on one channel; every instance
 * listens on its own dedicated connection and delivers to its local sockets.
 * The local delivery always happens first, so a broken listener never blocks
 * messages on the instance that published them.
 *
 * Message shape on the channel:
 *   { "type": "room_event", "room": "restaurant:<uuid>", "event": {...} }
 *   { "type": "close_tenant", "tenant_id": "<uuid>", "code": 4403, "reason": "..." }
 *
 * The listener is a single pg Client (LISTEN only), separate from the request
 * pools. It reconnects on error or end.
 */

const crypto = require("node:crypto");
const pg = require("pg");
const config = require("../config");

const CHANNEL = "rman_ws_fanout";
const MAX_PAYLOAD_BYTES = 7500; // Postgres NOTIFY limit is about 8000 bytes
const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const ROOM_RE = new RegExp(`^restaurant:${UUID}$`, "i");
const UUID_RE = new RegExp(`^${UUID}$`, "i");

let localPublish = () => {};
let localClose = () => {};

function setLocalTransport({ publish, closeTenant }) {
  if (typeof publish === "function") localPublish = publish;
  if (typeof closeTenant === "function") localClose = closeTenant;
}

function defaultClientFactory() {
  return new pg.Client({
    connectionString: config.systemDatabaseUrl,
    application_name: "rman-ws-listener",
  });
}

function createFanout({
  getMode = () => (process.env.WS_FANOUT === "pg" ? "pg" : "local"),
  handlers = null,
  clientFactory = defaultClientFactory,
  channel = CHANNEL,
} = {}) {
  const transport = handlers || {
    publish: (room, payload) => localPublish(room, payload),
    closeTenant: (tenantId, code, reason) => localClose(tenantId, code, reason),
  };

  // Every instance gets an id so its own NOTIFY (which Postgres also sends
  // back to the listening session) is not delivered twice locally.
  const instanceId = crypto.randomUUID();
  let client = null;
  let started = false;
  let connecting = false;
  let reconnectTimer = null;

  const isPg = () => getMode() === "pg";
  const reconnectMs = () => Number(process.env.WS_FANOUT_RECONNECT_MS) || 1000;

  function scheduleReconnect() {
    if (!started || reconnectTimer) return;
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      connectListener().catch(() => {});
    }, reconnectMs());
    if (typeof reconnectTimer.unref === "function") reconnectTimer.unref();
  }

  function dropClient(c) {
    if (client === c) client = null;
    try {
      if (c && typeof c.end === "function") c.end().catch(() => {});
    } catch (err) {
      /* ignore */
    }
  }

  async function connectListener() {
    if (!started || !isPg() || client || connecting) return;
    connecting = true;
    let c = null;
    try {
      c = clientFactory();
      await c.connect();
      await c.query(`LISTEN ${channel}`);
      c.on("notification", (msg) => {
        if (msg && msg.channel === channel) handleMessage(msg.payload);
      });
      c.on("error", (err) => {
        console.error(`ws fanout listen: ${err.message}`);
        dropClient(c);
        scheduleReconnect();
      });
      c.on("end", () => {
        dropClient(c);
        if (started) scheduleReconnect();
      });
      client = c;
    } catch (err) {
      console.error(`ws fanout listen: ${err.message}`);
      if (c) dropClient(c);
      scheduleReconnect();
    } finally {
      connecting = false;
    }
  }

  async function start() {
    if (started) return;
    started = true;
    if (!isPg()) return;
    await connectListener();
  }

  function stop() {
    started = false;
    if (reconnectTimer) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
    if (client) {
      const c = client;
      client = null;
      try {
        if (typeof c.end === "function") c.end().catch(() => {});
      } catch (err) {
        /* ignore */
      }
    }
  }

  function notify(message) {
    if (!client || typeof client.query !== "function") return;
    client.query("SELECT pg_notify($1, $2)", [channel, message]).catch((err) => {
      console.error(`ws fanout notify: ${err.message}`);
    });
  }

  function handleMessage(payload) {
    let msg;
    try {
      msg = JSON.parse(String(payload));
    } catch (err) {
      return;
    }
    if (!msg || typeof msg !== "object") return;
    if (msg.origin === instanceId) return;
    if (msg.type === "room_event") {
      if (typeof msg.room !== "string" || !ROOM_RE.test(msg.room)) return;
      transport.publish(msg.room, msg.event);
      return;
    }
    if (msg.type === "close_tenant") {
      if (typeof msg.tenant_id !== "string" || !UUID_RE.test(msg.tenant_id)) return;
      const code = Number.isInteger(msg.code) ? msg.code : 4403;
      const reason = typeof msg.reason === "string" ? msg.reason : "tenant_archived";
      transport.closeTenant(msg.tenant_id, code, reason);
    }
  }

  function publish(room, payload) {
    // Local delivery is always done first and never throws.
    try {
      transport.publish(room, payload);
    } catch (err) {
      /* ignore local socket errors */
    }
    if (!isPg() || typeof room !== "string" || !ROOM_RE.test(room)) return;
    let message;
    try {
      message = JSON.stringify({ type: "room_event", room, event: payload, origin: instanceId });
    } catch (err) {
      return;
    }
    if (Buffer.byteLength(message) > MAX_PAYLOAD_BYTES) {
      console.warn(`ws fanout: payload too large for pg notify (${Buffer.byteLength(message)} bytes), local delivery only`);
      return;
    }
    notify(message);
  }

  function closeTenant(tenantId, code = 4403, reason = "tenant_archived") {
    try {
      transport.closeTenant(tenantId, code, reason);
    } catch (err) {
      /* ignore local socket errors */
    }
    if (!isPg() || typeof tenantId !== "string" || !UUID_RE.test(tenantId)) return;
    const message = JSON.stringify({
      type: "close_tenant",
      tenant_id: tenantId,
      code,
      reason,
      origin: instanceId,
    });
    notify(message);
  }

  return { start, stop, publish, closeTenant, isConnected: () => Boolean(client) };
}

const fanout = createFanout();

module.exports = {
  fanout,
  createFanout,
  setLocalTransport,
  CHANNEL,
  ROOM_RE,
  UUID_RE,
  MAX_PAYLOAD_BYTES,
};
