"use strict";

/**
 * Regressions for the review fixes:
 *   - modifier endpoints are authenticated and tenant-scoped;
 *   - a payment cannot exceed the remaining order balance;
 *   - splits cannot allocate more than the bill, nor be paid above their amount;
 *   - report endpoints honour from/to instead of returning all time.
 */

const request = require("supertest");
const app = require("../src/app");
const { adminPool } = require("./helpers/db");
const pool = adminPool; // fixture queries use the owner role; the app uses rman_app

const RESTAURANT_A = "a0000000-0000-0000-0000-000000000001";
const RESTAURANT_B = "a0000000-0000-0000-0000-0000000000b1";
const ADMIN_B_ID = "b0000000-0000-0000-0000-0000000000b1";
const ADMIN_HASH = "$2b$10$z07s7V8PUuBwal5UzEU2BuFu/Ddsw1f6Q0JGth1bknch7NpNnxSpy";

let tokenA;
let tokenB;
let tableId;
let menuItemId;
let modifierGroupId;
let modifierOptionId;

const auth = (token) => ({ Authorization: `Bearer ${token}` });

async function login(phone, password = "Admin@1234") {
  const res = await request(app).post("/api/auth/login").send({ phone, password });
  if (res.status !== 200) throw new Error(`login failed for ${phone}: ${res.status}`);
  return res.body.access_token;
}

async function createOrder() {
  const res = await request(app)
    .post("/api/orders")
    .set(auth(tokenA))
    .send({ table_id: tableId, items: [{ menu_item_id: menuItemId, quantity: 1, unit_price: 10 }] });
  return res.body.order.id;
}

beforeAll(async () => {
  await pool.query("SELECT 1");
  await pool.query(
    `INSERT INTO restaurants (id, name, legal_name, vat_number, cr_number, phone, address,
                              timezone, tax_mode, tax_rate, service_charge_rate, is_active)
     VALUES ($1, 'مطعم الاختبار', 'مطعم الاختبار', '3000000000000b1', '1010000001',
             '0110000001', 'الرياض', 'Asia/Riyadh', 'inclusive', 0.15, 0, TRUE)
     ON CONFLICT (id) DO NOTHING`,
    [RESTAURANT_B]
  );
  await pool.query(
    `INSERT INTO staff (id, restaurant_id, name, phone, role, password_hash, monthly_salary, hired_at)
     VALUES ($1, $2, 'مدير المطعم الثاني', '0509999999', 'admin', $3, 9000, '2025-01-01')
     ON CONFLICT (id) DO NOTHING`,
    [ADMIN_B_ID, RESTAURANT_B, ADMIN_HASH]
  );

  tokenA = await login("0501111111");
  tokenB = await login("0509999999");

  // Pick seeded rows only: other suites leave extra tables/items behind.
  const table = await pool.query(
    "SELECT id FROM tables WHERE restaurant_id = $1 AND id::text LIKE 'e0000000-%' ORDER BY table_number LIMIT 1",
    [RESTAURANT_A]
  );
  tableId = table.rows[0].id;
  const item = await pool.query(
    "SELECT id FROM menu_items WHERE restaurant_id = $1 AND id::text LIKE 'c0000000-%' ORDER BY sort_order LIMIT 1",
    [RESTAURANT_A]
  );
  menuItemId = item.rows[0].id;
});

afterAll(async () => {
  await pool.end();
});

describe("modifier tenant isolation", () => {
  it("rejects an anonymous read of modifier groups", async () => {
    const res = await request(app).get("/api/menu/modifier-groups");
    expect(res.status).toBe(401);
  });

  it("never lists another restaurant's modifier groups", async () => {
    const created = await request(app)
      .post("/api/menu/modifier-groups")
      .set(auth(tokenA))
      .send({ name: "Review group " + Date.now() });
    expect(created.status).toBe(201);
    modifierGroupId = created.body.group.id;

    const asB = await request(app).get("/api/menu/modifier-groups").set(auth(tokenB));
    expect(asB.status).toBe(200);
    expect(asB.body.groups.some((g) => g.id === modifierGroupId)).toBe(false);
  });

  it("refuses to add or edit an option in another restaurant's group", async () => {
    const added = await request(app)
      .post(`/api/menu/modifier-groups/${modifierGroupId}/modifiers`)
      .set(auth(tokenA))
      .send({ name: "Large", price_delta: 2 });
    expect(added.status).toBe(201);
    modifierOptionId = added.body.modifier.id;

    const foreignAdd = await request(app)
      .post(`/api/menu/modifier-groups/${modifierGroupId}/modifiers`)
      .set(auth(tokenB))
      .send({ name: "Hijack", price_delta: 0 });
    expect(foreignAdd.status).toBe(404);

    const foreignEdit = await request(app)
      .patch(`/api/menu/modifiers/${modifierOptionId}`)
      .set(auth(tokenB))
      .send({ price_delta: 0 });
    expect(foreignEdit.status).toBe(404);
  });
});

describe("payment limits", () => {
  it("rejects a payment above the remaining balance", async () => {
    const orderId = await createOrder();
    const res = await request(app)
      .post(`/api/orders/${orderId}/payments`)
      .set(auth(tokenA))
      .send({ amount: 999, payment_method: "cash" });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("overpayment");
  });
});

describe("split limits", () => {
  it("rejects splits that allocate more than the order total", async () => {
    const orderId = await createOrder();
    const first = await request(app)
      .post(`/api/orders/${orderId}/splits`)
      .set(auth(tokenA))
      .send({ label: "A", type: "amount", amount_or_item_ids: { amounts: [10] } });
    expect(first.status).toBe(200);

    // Each split fits the bill on its own; together they do not.
    const tooMuch = await request(app)
      .post(`/api/orders/${orderId}/splits`)
      .set(auth(tokenA))
      .send({ label: "B", type: "amount", amount_or_item_ids: { amounts: [10] } });
    expect(tooMuch.status).toBe(400);
    expect(tooMuch.body.error.code).toBe("split_exceeds_order");
  });

  it("rejects paying a split for more than it is worth", async () => {
    const orderId = await createOrder();
    const split = await request(app)
      .post(`/api/orders/${orderId}/splits`)
      .set(auth(tokenA))
      .send({ label: "C", type: "amount", amount_or_item_ids: { amounts: [5] } });
    const splitId = split.body.split.id;

    const res = await request(app)
      .post(`/api/orders/${orderId}/splits/${splitId}/pay`)
      .set(auth(tokenA))
      .send({ amount: 50, payment_method: "cash" });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("overpayment");
  });
});

describe("report ranges", () => {
  it("honours from/to on top items instead of returning all time", async () => {
    const res = await request(app)
      .get("/api/reports/top-items?from=2000-01-01&to=2000-01-02")
      .set(auth(tokenA));
    expect(res.status).toBe(200);
    expect(res.body.from).toBe("2000-01-01");
    expect(res.body.to).toBe("2000-01-02");
    expect(res.body.items).toEqual([]);
  });
});

describe("item modifier-group links", () => {
  it("links groups to an item and reads them back", async () => {
    const put = await request(app)
      .put(`/api/menu/items/${menuItemId}/modifier-groups`)
      .set(auth(tokenA))
      .send({ group_ids: [modifierGroupId] });
    expect(put.status).toBe(200);
    expect(put.body.group_ids).toEqual([modifierGroupId]);

    const get = await request(app)
      .get(`/api/menu/items/${menuItemId}/modifier-groups`)
      .set(auth(tokenA));
    expect(get.status).toBe(200);
    expect(get.body.groups.map((g) => g.id)).toEqual([modifierGroupId]);
  });

  it("rejects a group from another restaurant", async () => {
    const res = await request(app)
      .put(`/api/menu/items/${menuItemId}/modifier-groups`)
      .set(auth(tokenB))
      .send({ group_ids: [modifierGroupId] });
    expect(res.status).toBe(404);
  });

  it("requires an array of group ids", async () => {
    const res = await request(app)
      .put(`/api/menu/items/${menuItemId}/modifier-groups`)
      .set(auth(tokenA))
      .send({ group_ids: "nope" });
    expect(res.status).toBe(400);
  });
});

describe("ZATCA status endpoint", () => {
  it("reports the environment without leaking the secret", async () => {
    const res = await request(app)
      .get("/api/invoices/zatca/status")
      .set(auth(tokenA));
    expect(res.status).toBe(200);
    expect(res.body).toHaveProperty("environment");
    expect(res.body).toHaveProperty("configured");
    expect(res.body).toHaveProperty("live_ready");
    expect(JSON.stringify(res.body)).not.toContain(process.env.ZATCA_SECRET || "__unset__");
  });

  it("rejects a cashier", async () => {
    const cashier = await login("0503333333", "123456");
    const res = await request(app)
      .get("/api/invoices/zatca/status")
      .set(auth(cashier));
    expect(res.status).toBe(403);
  });

  it("does not run OTP onboarding while the mode is not live", async () => {
    const res = await request(app)
      .post("/api/invoices/zatca/onboard")
      .set(auth(tokenA))
      .send({ otp: "123456", csr: "-----BEGIN CERTIFICATE REQUEST-----" });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe("zatca_not_live");
  });

  it("stores a CSID by hand and reports it as configured", async () => {
    const stored = await request(app)
      .post("/api/invoices/zatca/onboard")
      .set(auth(tokenA))
      .send({ csid: "ui-test-csid" });
    expect(stored.status).toBe(200);

    const status = await request(app)
      .get("/api/invoices/zatca/status")
      .set(auth(tokenA));
    expect(status.status).toBe(200);
    expect(status.body.configured).toBe(true);

    const other = await request(app)
      .get("/api/invoices/zatca/status")
      .set(auth(tokenB));
    expect(other.body.configured).toBe(false);
  });
});
