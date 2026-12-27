"use strict";

/**
 * Archived restaurants cannot keep or open WebSocket connections. Archiving
 * closes live sockets with 4403 and a fresh connection gets 4403 too. Restore
 * lets a new socket connect again.
 */

const http = require("node:http");
const WebSocket = require("ws");
const jwt = require("jsonwebtoken");
const request = require("supertest");
const app = require("../src/app");
const { attach } = require("../src/ws/server");
const { adminPool } = require("./helpers/db");
const {
  createOperatorToken,
  deletePlatformOperator,
} = require("./helpers/platform-operator");

let server;
let port;
let restaurantId;
let token;
let operator;
let operatorToken;
const sockets = [];
const auth = () => ({ Authorization: `Bearer ${operatorToken}` });

function closeCode(protocols) {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(`ws://127.0.0.1:${port}/ws`, protocols);
    sockets.push(socket);
    socket.once("close", (code) => resolve(code));
    socket.once("error", reject);
  });
}

function openSocket(protocols) {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(`ws://127.0.0.1:${port}/ws`, protocols);
    sockets.push(socket);
    socket.once("open", () => resolve(socket));
    socket.once("error", reject);
  });
}

beforeAll(async () => {
  const created = await createOperatorToken(app, { phone: "0500000083", name: "WS Archive Operator" });
  operator = created.operator;
  operatorToken = created.token;
  const { rows } = await adminPool.query(
    "INSERT INTO restaurants (name, phone) VALUES ('WS Archive Cafe', '0500000098') RETURNING id"
  );
  restaurantId = rows[0].id;
  token = jwt.sign(
    { sub: "b0000000-0000-0000-0000-000000000098", role: "manager", restaurant_id: restaurantId },
    process.env.JWT_SECRET,
    { expiresIn: "5m" }
  );

  server = http.createServer(app);
  attach(server);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  port = server.address().port;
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
  await adminPool.query("DELETE FROM audit_log WHERE restaurant_id = $1", [restaurantId]).catch(() => {});
  await adminPool.query("DELETE FROM restaurants WHERE id = $1", [restaurantId]).catch(() => {});
  await deletePlatformOperator(operator && operator.id);
  await adminPool.end();
});

describe("websocket archive lifecycle", () => {
  it("closes a live socket when its restaurant is archived", async () => {
    const socket = await openSocket(["rman.v1", `bearer.${token}`]);
    expect(socket.readyState).toBe(WebSocket.OPEN);

    const closed = new Promise((resolve) => socket.once("close", (code) => resolve(code)));
    await request(app)
      .post(`/api/tenants/${restaurantId}/archive`)
      .set(auth())
      .expect(200);

    await expect(closed).resolves.toBe(4403);
  });

  it("refuses a new socket while the restaurant is archived", async () => {
    await expect(closeCode(["rman.v1", `bearer.${token}`])).resolves.toBe(4403);
  });

  it("opens a new socket again after restore", async () => {
    await request(app)
      .post(`/api/tenants/${restaurantId}/restore`)
      .set(auth())
      .expect(200);

    const socket = await openSocket(["rman.v1", `bearer.${token}`]);
    expect(socket.readyState).toBe(WebSocket.OPEN);
  });
});
