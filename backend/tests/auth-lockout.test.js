"use strict";

const request = require("supertest");
const app = require("../src/app");
const { adminPool } = require("./helpers/db");

const pool = adminPool;

let restaurantId;
let secondRestaurantId;
let phone;
let staffId;
let secondStaffId;
const realPassword = "Admin@1234";

beforeAll(async () => {
  const seed = await pool.query(
    "SELECT password_hash FROM staff WHERE phone = '0501111111'"
  );
  const hash = seed.rows[0].password_hash;

  // Create two restaurants with standard (RFC4122) UUIDs so restaurant_id
  // passes Zod's uuid() validation in the login schema.
  const mkRestaurant = async (name) => {
    const r = await pool.query(
      `INSERT INTO restaurants (name, timezone, currency, tax_mode, tax_rate,
         service_charge_rate, service_charge_taxable, delivery_fee_taxable,
         cash_difference_tolerance, offline_max_order_total, is_active, settings,
         loyalty_earn_rate, subscription_plan, subscription_status)
       VALUES ($1, 'Asia/Riyadh', 'SAR', 'inclusive', 0.15, 0, false, false,
               0, 100000, true, '{}'::jsonb, 1, 'trial', 'active')
       RETURNING id`,
      [name]
    );
    return r.rows[0].id;
  };
  restaurantId = await mkRestaurant("مطعم اختبار 1");
  secondRestaurantId = await mkRestaurant("مطعم اختبار 2");

  phone = "05" + String(Math.floor(Math.random() * 100000000)).padStart(8, "0");
  const s1 = await pool.query(
    `INSERT INTO staff (restaurant_id, name, phone, role, password_hash, monthly_salary, hired_at, is_active)
     VALUES ($1, 'lockout test', $2, 'cashier', $3, 5000, now(), TRUE) RETURNING id`,
    [restaurantId, phone, hash]
  );
  staffId = s1.rows[0].id;
  const s2 = await pool.query(
    `INSERT INTO staff (restaurant_id, name, phone, role, password_hash, monthly_salary, hired_at, is_active)
     VALUES ($1, 'lockout test 2', $2, 'cashier', $3, 5000, now(), TRUE) RETURNING id`,
    [secondRestaurantId, phone, hash]
  );
  secondStaffId = s2.rows[0].id;
});

afterAll(async () => {
  await pool.query("DELETE FROM staff WHERE id = ANY($1::uuid[])", [
    [staffId, secondStaffId],
  ]);
  await pool.query("DELETE FROM restaurants WHERE id = ANY($1::uuid[])", [
    [restaurantId, secondRestaurantId],
  ]);
  await pool.query("DELETE FROM login_attempts WHERE phone = $1", [phone]);
  await pool.end();
});

describe("login lockout", () => {
  it("locks the account after 5 failed attempts", async () => {
    for (let i = 0; i < 5; i++) {
      const r = await request(app).post("/api/auth/login").send({ phone, password: "wrong" });
      expect(r.status).toBe(401);
    }
    const r = await request(app).post("/api/auth/login").send({ phone, password: realPassword });
    expect(r.status).toBe(423);
    expect(r.body.error.code).toBe("locked_out");
  });
});

describe("trust proxy / client IP", () => {
  // One proxy in front of the app (app.set("trust proxy", 1)): the client
  // writes a fake address in X-Forwarded-For, the proxy appends the real one
  // after it. The recorded IP must be the real one the proxy appended, never
  // the first header entry the client controls.
  it("records the real address a single trusted proxy appends, not the client's fake first entry", async () => {
    const p = "05" + String(Math.floor(Math.random() * 100000000)).padStart(8, "0");
    const hashRow = await pool.query("SELECT password_hash FROM staff WHERE phone='0501111111'");
    await pool.query(
      `INSERT INTO staff (restaurant_id, name, phone, role, password_hash, monthly_salary, hired_at, is_active)
       VALUES ($1, 'xff test', $2, 'cashier', $3, 5000, now(), TRUE)`,
      [restaurantId, p, hashRow.rows[0].password_hash]
    );
    const staffRows = await pool.query("SELECT id FROM staff WHERE phone = $1", [p]);
    const sid = staffRows.rows[0].id;
    const fakeClient = "198.51.100.77";
    const realClient = "203.0.113.9";
    try {
      await request(app)
        .post("/api/auth/login")
        .set("X-Forwarded-For", `${fakeClient}, ${realClient}`)
        .send({ phone: p, password: "wrong" });
      const rows = await pool.query(
        "SELECT host(ip) AS ip FROM login_attempts WHERE phone = $1 ORDER BY created_at DESC LIMIT 1",
        [p]
      );
      expect(rows.rows.length).toBe(1);
      expect(rows.rows[0].ip).toBe(realClient);
      expect(rows.rows[0].ip).not.toBe(fakeClient);
    } finally {
      await pool.query("DELETE FROM staff WHERE id = $1", [sid]);
      await pool.query("DELETE FROM login_attempts WHERE phone = $1", [p]);
    }
  });
});

describe("lockout scope", () => {
  // A helper client: each request comes through the one trusted proxy with its
  // own X-Forwarded-For value, so every attempt can use a different IP.
  const loginFrom = (ip, body) =>
    request(app).post("/api/auth/login").set("X-Forwarded-For", ip).send(body);

  const mkStaff = async (rid, p, hash) => {
    const r = await pool.query(
      `INSERT INTO staff (restaurant_id, name, phone, role, password_hash, monthly_salary, hired_at, is_active)
       VALUES ($1, 'scope test', $2, 'cashier', $3, 5000, now(), TRUE) RETURNING id`,
      [rid, p, hash]
    );
    return r.rows[0].id;
  };

  let hash;
  const cleanupPhones = ["05" + String(Math.floor(Math.random() * 100000000)).padStart(8, "0"),
    "05" + String(Math.floor(Math.random() * 100000000)).padStart(8, "0")];
  const [onePhone, twoPhone] = cleanupPhones;
  const createdStaff = [];

  beforeAll(async () => {
    hash = (await pool.query("SELECT password_hash FROM staff WHERE phone = '0501111111'")).rows[0].password_hash;
    createdStaff.push(await mkStaff(restaurantId, onePhone, hash));
    createdStaff.push(await mkStaff(restaurantId, twoPhone, hash));
    createdStaff.push(await mkStaff(secondRestaurantId, twoPhone, hash));
  });

  afterAll(async () => {
    await pool.query("DELETE FROM staff WHERE id = ANY($1::uuid[])", [createdStaff]);
    await pool.query("DELETE FROM login_attempts WHERE phone = ANY($1::text[])", [cleanupPhones]);
  });

  it("locks the account of a one-restaurant phone after 5 failed attempts from different IPs", async () => {
    for (let i = 1; i <= 5; i++) {
      const r = await loginFrom(`198.51.100.${i}`, { phone: onePhone, password: "wrong" });
      expect(r.status).toBe(401);
    }
    const acct = await pool.query(
      "SELECT failed_login_attempts, locked_until FROM staff WHERE id = $1",
      [createdStaff[0]]
    );
    expect(acct.rows[0].failed_login_attempts).toBe(5);
    expect(acct.rows[0].locked_until).not.toBeNull();
    const r = await loginFrom("198.51.100.99", { phone: onePhone, password: realPassword });
    expect(r.status).toBe(423);
    expect(r.body.error.code).toBe("locked_out");
  });

  it("does not lock either account of a two-restaurant phone, and locks only phone + IP", async () => {
    // Failed attempts from different IPs must not lock the shared staff rows.
    for (let i = 1; i <= 5; i++) {
      const r = await loginFrom(`203.0.113.${i}`, { phone: twoPhone, password: "wrong" });
      expect(r.status).toBe(401);
    }
    const rows = await pool.query(
      "SELECT failed_login_attempts, locked_until FROM staff WHERE id = ANY($1::uuid[])",
      [createdStaff.slice(1)]
    );
    for (const row of rows.rows) {
      expect(row.failed_login_attempts).toBe(0);
      expect(row.locked_until).toBeNull();
    }

    // Five failed attempts from the same IP lock that phone + IP only.
    for (let i = 0; i < 5; i++) {
      const r = await loginFrom("192.0.2.50", { phone: twoPhone, password: "wrong" });
      expect(r.status).toBe(401);
    }
    const sameIp = await loginFrom("192.0.2.50", {
      phone: twoPhone,
      password: realPassword,
      restaurant_id: restaurantId,
    });
    expect(sameIp.status).toBe(423);
    expect(sameIp.body.error.code).toBe("locked_out");

    // Another IP can still log in: no account was locked.
    const otherIp = await loginFrom("192.0.2.51", {
      phone: twoPhone,
      password: realPassword,
      restaurant_id: restaurantId,
    });
    expect(otherIp.status).toBe(200);
  });
});

describe("restaurant selection", () => {
  beforeEach(async () => {
    await pool.query("UPDATE staff SET failed_login_attempts = 0, locked_until = NULL WHERE id = ANY($1::uuid[])", [[staffId, secondStaffId]]);
    await pool.query("DELETE FROM login_attempts WHERE phone = $1", [phone]);
  });

  it("returns restaurant_required when the phone exists in more than one restaurant", async () => {
    const r = await request(app).post("/api/auth/login").send({ phone, password: realPassword });
    expect(r.status).toBe(409);
    expect(r.body.error.code).toBe("restaurant_required");
    expect(Array.isArray(r.body.error.restaurants)).toBe(true);
    expect(r.body.error.restaurants.length).toBe(2);
  });

  it("logs in when restaurant_id is supplied", async () => {
    const r = await request(app)
      .post("/api/auth/login")
      .send({ phone, password: realPassword, restaurant_id: restaurantId });
    expect(r.status).toBe(200);
    expect(r.body.user.restaurant_id).toBe(restaurantId);
  });

  it("resets the failed-attempt window after a successful login", async () => {
    const ip = "198.51.100.201";
    const failing = (password) => {
      const body = { phone, password };
      if (password !== "wrong") body.restaurant_id = restaurantId;
      return request(app).post("/api/auth/login").set("X-Forwarded-For", ip).send(body);
    };
    for (let i = 0; i < 4; i++) {
      expect((await failing("wrong")).status).toBe(401);
    }
    expect((await failing(realPassword)).status).toBe(200);
    // One failure after the success is the first of a new window, not the fifth.
    expect((await failing("wrong")).status).toBe(401);
    expect((await failing(realPassword)).status).toBe(200);
  });
});
