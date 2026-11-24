"use strict";

const { WebSocketServer } = require("ws");
const jwt = require("jsonwebtoken");

const jwtSecret =
  process.env.JWT_SECRET || "rman-dev-jwt-secret-change-in-production";

let wss = null;
const rooms = new Map(); // room -> Set<WebSocket>

function roomForRestaurant(restaurantId) {
  return `restaurant:${restaurantId}`;
}

function attach(server) {
  wss = new WebSocketServer({ server, path: "/ws" });

  wss.on("connection", (socket, req) => {
    const url = new URL(req.url || "/", "http://localhost");
    const token = url.searchParams.get("token");
    let user;
    try {
      user = jwt.verify(token, jwtSecret, { ignoreExpiration: false });
    } catch (err) {
      socket.close(4401, "unauthorized");
      return;
    }

    socket.user = user;
    socket.rooms = new Set();
    socket.isAlive = true;

    // Auto-subscribe to this user's restaurant room.
    const room = roomForRestaurant(user.restaurant_id);
    if (!rooms.has(room)) rooms.set(room, new Set());
    rooms.get(room).add(socket);
    socket.rooms.add(room);

    socket.on("pong", () => {
      socket.isAlive = true;
    });

    socket.on("message", (raw) => {
      // Client-driven subscribe/unsubscribe is optional; room is auto-assigned.
      let msg;
      try {
        msg = JSON.parse(raw);
      } catch (err) {
        return;
      }
      if (msg && msg.type === "subscribe" && typeof msg.room === "string") {
        if (msg.room !== room) return; // only own restaurant room
        if (!rooms.has(msg.room)) rooms.set(msg.room, new Set());
        rooms.get(msg.room).add(socket);
        socket.rooms.add(msg.room);
      } else if (msg && msg.type === "unsubscribe" && typeof msg.room === "string") {
        rooms.get(msg.room)?.delete(socket);
        socket.rooms.delete(msg.room);
      }
    });

    socket.on("close", () => {
      for (const r of socket.rooms) {
        rooms.get(r)?.delete(socket);
      }
      socket.rooms.clear();
    });

    socket.on("error", () => {
      /* ignore per-socket errors */
    });
  });

  const heartbeat = setInterval(() => {
    if (!wss) return;
    wss.clients.forEach((s) => {
      if (s.isAlive === false) {
        s.terminate();
        return;
      }
      s.isAlive = false;
      try {
        s.ping();
      } catch (err) {
        /* ignore */
      }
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

module.exports = { attach, broadcastToRoom, roomForRestaurant };
