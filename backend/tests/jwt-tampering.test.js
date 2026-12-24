"use strict";

const jwt = require("jsonwebtoken");
const request = require("supertest");
const app = require("../src/app");
const { adminPool } = require("./helpers/db");

const auth = (token) => ({ Authorization: `Bearer ${token}` });

let staffId;
let restaurantId;

beforeAll(async () => {
  const { rows } = await adminPool.query(
    "SELECT id, restaurant_id FROM staff WHERE is_active = TRUE ORDER BY created_at LIMIT 1"
  );
  if (!rows.length) throw new Error("no active staff");
  staffId = rows[0].id;
  restaurantId = rows[0].restaurant_id;
});

afterAll(async () => {
  await adminPool.end();
});

describe("JWT tampering protection", () => {
  it("accepts a properly signed token", async () => {
    const token = jwt.sign(
      { sub: staffId, role: "admin", restaurant_id: restaurantId },
      process.env.JWT_SECRET,
      { expiresIn: "5m" }
    );
    const res = await request(app).get("/api/auth/me").set(auth(token));
    expect(res.status).toBe(200);
  });

  it("rejects a token whose payload was changed without re-signing", async () => {
    const token = jwt.sign(
      { sub: staffId, role: "admin", restaurant_id: restaurantId },
      process.env.JWT_SECRET,
      { expiresIn: "5m" }
    );
    const parts = token.split(".");
    // Flip one character in the payload, keep the original signature.
    const payload = Buffer.from(parts[1], "base64url");
    payload[0] ^= 1;
    parts[1] = payload.toString("base64url");
    const tampered = parts.join(".");

    const res = await request(app).get("/api/auth/me").set(auth(tampered));
    expect(res.status).toBe(401);
  });

  it("rejects a token signed with the wrong secret", async () => {
    const token = jwt.sign(
      { sub: staffId, role: "admin", restaurant_id: restaurantId },
      "wrong-secret",
      { expiresIn: "5m" }
    );
    const res = await request(app).get("/api/auth/me").set(auth(token));
    expect(res.status).toBe(401);
  });

  it("rejects an expired token", async () => {
    const token = jwt.sign(
      { sub: staffId, role: "admin", restaurant_id: restaurantId },
      process.env.JWT_SECRET,
      { expiresIn: "0s" }
    );
    // Ensure expiry has passed.
    await new Promise((r) => setTimeout(r, 1100));
    const res = await request(app).get("/api/auth/me").set(auth(token));
    expect(res.status).toBe(401);
  });
});
