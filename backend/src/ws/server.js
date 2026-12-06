"use strict";

const { WebSocketServer } = require("ws");
const jwt = require("jsonwebtoken");

const jwtSecret =
  process.env.JWT_SECRET || "rman-dev-jwt-secret-change-in-production";

let wss = null;
const rooms = new Map(); // room -> Set<WebSocket>

/**
 * Browsers cannot set headers on a WebSocket handshake, and a token in the
 * query string lands in proxy logs and browser history. Clients therefore send
 * the token as a subprotocol (`bearer.<jwt>`); the query parameter is still
 * accepted for older clients.
 */
function readToken(req) {
  const url = new URL(req.url || "/", "http://localhost");
  const offered = String(req.headers["sec-websocket-protocol"] || "")
    .split(",")
    .map((p) => p.trim())
    .filter(Boolean);

  const bearer = offered.find((p) => p.startsWith("bearer."));
  if (bearer) {
    try {
      return decodeURIComponent(bearer.slice("bearer.".length));
    } catch (err) {
      return bearer.slice("bearer.".length);
    }
  }
  return url.searchParams.get("token");
}

function attach(server) {
  wss = new WebSocketServer({
    server,
    path: "/ws",
    // Echo the version marker when the browser offers it; the token protocol
    // itself is not selected, it is only a carrier.
    handleProtocols: (protocols) => (protocols.has("rman.v1") ? "rman.v1" : false),
  });

  wss.on("connection", (socket, req) => {
    let user;
    try {
      user = jwt.verify(readToken(req), jwtSecret);
    } catch (err) {
      socket.close(4401, "unauthorized");
      return;
    }

    socket.rooms = new Set();
    socket.isAlive = true;

    const room = `restaurant:${user.restaurant_id}`;
    if (!rooms.has(room)) rooms.set(room, new Set());
    rooms.get(room).add(socket);
    socket.rooms.add(room);

    socket.on("pong", () => {
      socket.isAlive = true;
    });

    socket.on("close", () => {
      for (const r of socket.rooms) rooms.get(r)?.delete(socket);
      socket.rooms.clear();
    });
  });

  const heartbeat = setInterval(() => {
    wss.clients.forEach((s) => {
      if (s.isAlive === false) return s.terminate();
      s.isAlive = false;
      s.ping();
    });
  }, 30000);
  heartbeat.unref();

  wss.on("close", () => clearInterval(heartbeat));
}

function broadcastToRoom(room, payload) {
  const set = rooms.get(room);
  if (!set || set.size === 0) return;
  let data;
  try {
    data = JSON.stringify(payload);
  } catch (err) {
    return;
  }
  for (const s of set) {
    if (s.readyState === 1) {
      try {
        s.send(data);
      } catch (err) {
        /* ignore */
      }
    }
  }
}

module.exports = { attach, broadcastToRoom };
