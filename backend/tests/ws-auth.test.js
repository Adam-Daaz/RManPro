"use strict";

/**
 * WebSocket contract: the JWT rides as a subprotocol (not in the URL), the
 * legacy query parameter still works, bad tokens are closed with 4401, and a
 * delivery broadcast reaches every socket of the restaurant room.
 */

const http = require("node:http");
const WebSocket = require("ws");
const jwt = require("jsonwebtoken");
const app = require("../src/app");
const { attach, broadcastToRoom } = require("../src/ws/server");

const RESTAURANT = "a0000000-0000-0000-0000-000000000001";
const OTHER_RESTAURANT = "a0000000-0000-0000-0000-0000000000b1";

let server;
let port;
let token;

const sockets = [];

function baseUrl() {
  return `ws://127.0.0.1:${port}/ws`;
}

function connect(url, protocols) {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(url, protocols);
    sockets.push(socket);
    socket.once("open", () => resolve(socket));
    socket.once("error", reject);
  });
}

function closeCode(url, protocols) {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(url, protocols);
    sockets.push(socket);
    socket.once("close", (code) => resolve(code));
    socket.once("error", reject);
  });
}

function nextMessage(socket) {
  return new Promise((resolve) => socket.once("message", (data) => resolve(JSON.parse(String(data)))));
}

beforeAll(async () => {
  server = http.createServer(app);
  attach(server);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  port = server.address().port;

  token = jwt.sign(
    { sub: "b0000000-0000-0000-0000-000000000005", role: "driver", restaurant_id: RESTAURANT },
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

describe("websocket authentication", () => {
  it("accepts the token as a subprotocol", async () => {
    const socket = await connect(baseUrl(), ["rman.v1", `bearer.${token}`]);
    expect(socket.protocol).toBe("rman.v1");

    const message = nextMessage(socket);
    broadcastToRoom(`restaurant:${RESTAURANT}`, {
      type: "delivery.updated",
      action: "status",
      order_id: "o-1",
      status: "delivered",
    });
    await expect(message).resolves.toMatchObject({ type: "delivery.updated", status: "delivered" });
  });

  it("still accepts the legacy query parameter", async () => {
    const socket = await connect(`${baseUrl()}?token=${encodeURIComponent(token)}`);
    expect(socket.readyState).toBe(WebSocket.OPEN);
  });

  it("closes a bad token with 4401", async () => {
    await expect(closeCode(baseUrl(), ["rman.v1", "bearer.not-a-jwt"])).resolves.toBe(4401);
  });

  it("closes a missing token with 4401", async () => {
    await expect(closeCode(baseUrl())).resolves.toBe(4401);
  });

  it("does not deliver another restaurant's broadcast", async () => {
    const socket = await connect(baseUrl(), ["rman.v1", `bearer.${token}`]);
    await new Promise((resolve) => setTimeout(resolve, 50));

    let received = null;
    socket.once("message", (data) => {
      received = JSON.parse(String(data));
    });
    broadcastToRoom(`restaurant:${OTHER_RESTAURANT}`, { type: "delivery.updated", order_id: "o-2" });
    await new Promise((resolve) => setTimeout(resolve, 100));

    expect(received).toBeNull();
  });
});
