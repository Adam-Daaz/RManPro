"use strict";

const { WebSocketServer } = require("ws");
const jwt = require("jsonwebtoken");

const jwtSecret =
  process.env.JWT_SECRET || "rman-dev-jwt-secret-change-in-production";

let wss = null;
const rooms = new Map(); // room -> Set<WebSocket>

function attach(server) {
  wss = new WebSocketServer({ server, path: "/ws" });

  wss.on("connection", (socket, req) => {
    const url = new URL(req.url || "/", "http://localhost");
    let user;
    try {
      user = jwt.verify(url.searchParams.get("token"), jwtSecret);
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
