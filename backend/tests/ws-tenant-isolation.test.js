"use strict";

const http = require("node:http");
const WebSocket = require("ws");
const jwt = require("jsonwebtoken");
const app = require("../src/app");
const { attach, broadcastToRoom } = require("../src/ws/server");

const TENANT_A = "a0000000-0000-0000-0000-000000000001";
const TENANT_B = "a0000000-0000-0000-0000-0000000000b1";

let server;
let port;
let tokenA;
let tokenB;
const sockets = [];

function connect(token) {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(`ws://127.0.0.1:${port}/ws`, ["rman.v1", `bearer.${token}`]);
    sockets.push(socket);
    socket.once("open", () => resolve(socket));
    socket.once("error", reject);
  });
}

function waitForMessage(socket, ms = 100) {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(null), ms);
    socket.once("message", (data) => {
      clearTimeout(timer);
      try {
        resolve(JSON.parse(String(data)));
      } catch (err) {
        resolve(null);
      }
    });
  });
}

beforeAll(async () => {
  server = http.createServer(app);
  attach(server);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  port = server.address().port;

  tokenA = jwt.sign(
    { sub: "b0000000-0000-0000-0000-0000000000a1", role: "manager", restaurant_id: TENANT_A },
    process.env.JWT_SECRET,
    { expiresIn: "5m" }
  );
  tokenB = jwt.sign(
    { sub: "b0000000-0000-0000-0000-0000000000b2", role: "manager", restaurant_id: TENANT_B },
    process.env.JWT_SECRET,
    { expiresIn: "5m" }
  );
});

afterAll(async () => {
  for (const socket of sockets) {
    try {
      socket.close();
    } catch (err) {
      /* already closed */
    }
  }
  await new Promise((resolve) => server.close(resolve));
});

describe("websocket tenant room isolation", () => {
  it("keeps broadcasts inside each tenant room", async () => {
    const socketA = await connect(tokenA);
    const socketB = await connect(tokenB);
    await new Promise((resolve) => setTimeout(resolve, 50));

    let msgA = waitForMessage(socketA);
    let msgB = waitForMessage(socketB);
    broadcastToRoom(`restaurant:${TENANT_A}`, { type: "order:new", order_id: "o-a" });
    let [gotA, gotB] = await Promise.all([msgA, msgB]);
    expect(gotA).toMatchObject({ type: "order:new", order_id: "o-a" });
    expect(gotB).toBeNull();

    msgA = waitForMessage(socketA);
    msgB = waitForMessage(socketB);
    broadcastToRoom(`restaurant:${TENANT_B}`, { type: "order:new", order_id: "o-b" });
    [gotA, gotB] = await Promise.all([msgA, msgB]);
    expect(gotA).toBeNull();
    expect(gotB).toMatchObject({ type: "order:new", order_id: "o-b" });
  });

  it("stops delivering after a socket closes", async () => {
    const socketA = await connect(tokenA);
    socketA.close();
    await new Promise((resolve) => setTimeout(resolve, 50));

    const msgA = waitForMessage(socketA, 50);
    broadcastToRoom(`restaurant:${TENANT_A}`, { type: "order:new", order_id: "o-closed" });
    const gotA = await msgA;
    expect(gotA).toBeNull();
  });

  it("a fresh socket still receives its own tenant events", async () => {
    const socketA = await connect(tokenA);
    await new Promise((resolve) => setTimeout(resolve, 50));

    const msgA = waitForMessage(socketA);
    const msgB = waitForMessage(sockets[1]);
    broadcastToRoom(`restaurant:${TENANT_A}`, { type: "order:new", order_id: "o-fresh" });
    const [gotA, gotB] = await Promise.all([msgA, msgB]);
    expect(gotA).toMatchObject({ type: "order:new", order_id: "o-fresh" });
    expect(gotB).toBeNull();
  });
});
