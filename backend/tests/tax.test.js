"use strict";

const request = require("supertest");
const bcrypt = require("bcryptjs");
const app = require("../src/app");
const { pool } = require("../src/db/pool");
const { computeLineTax, roundMoney } = require("../src/services/tax");

const RESTAURANT = "a0000000-0000-0000-0000-000000000001";
let token;
let taxProfile;
const extraRestaurantIds = [];

beforeAll(async () => {
  await pool.query("SELECT 1");
  const login = await request(app)
    .post("/api/auth/login")
    .send({ phone: "0501111111", password: "Admin@1234" });
  if (login.status !== 200) throw new Error("login failed");
  token = login.body.access_token;
  const settings = await pool.query(
    "SELECT tax_mode, tax_rate FROM restaurants WHERE id = $1",
    [RESTAURANT]
  );
  taxProfile = { mode: settings.rows[0].tax_mode, rate: Number(settings.rows[0].tax_rate) };
});

afterAll(async () => {
  for (const id of extraRestaurantIds) {
    await pool.query("DELETE FROM order_items WHERE restaurant_id = $1", [id]);
    await pool.query("DELETE FROM orders WHERE restaurant_id = $1", [id]);
    await pool.query("DELETE FROM staff WHERE restaurant_id = $1", [id]);
    await pool.query("DELETE FROM restaurants WHERE id = $1", [id]);
  }
  await pool.end();
});

const auth = () => ({ Authorization: `Bearer ${token}` });

async function firstSellableItem(restaurantId = RESTAURANT) {
  const result = await pool.query(
    `SELECT id, price FROM menu_items
      WHERE restaurant_id = $1 AND is_active AND is_available AND price > 0
      ORDER BY price LIMIT 1`,
    [restaurantId]
  );
  return result.rows[0];
}

describe("VAT calculation", () => {
  it("backs VAT out of an inclusive price", () => {
    expect(computeLineTax({ gross: 115, taxRate: 0.15, taxMode: "inclusive" })).toEqual({
      net: 100,
      tax: 15,
      rate: 0.15,
    });
    expect(computeLineTax({ gross: 10, taxRate: 0.15, taxMode: "inclusive" })).toEqual({
      net: 8.7,
      tax: 1.3,
      rate: 0.15,
    });
  });

  it("adds VAT on top of an exclusive price", () => {
    expect(computeLineTax({ gross: 100, taxRate: 0.15, taxMode: "exclusive" })).toEqual({
      net: 100,
      tax: 15,
      rate: 0.15,
    });
  });

  it("uses the restaurant's rate, not a hardcoded 15%", () => {
    expect(computeLineTax({ gross: 105, taxRate: 0.05, taxMode: "inclusive" })).toEqual({
      net: 100,
      tax: 5,
      rate: 0.05,
    });
    expect(computeLineTax({ gross: 100, taxRate: 0, taxMode: "inclusive" })).toEqual({
      net: 100,
      tax: 0,
      rate: 0,
    });
  });

  it("rounds at the halala and keeps net + tax equal to the gross", () => {
    for (const gross of [0.05, 0.1, 9.99, 33.33]) {
      const line = computeLineTax({ gross, taxRate: 0.15, taxMode: "inclusive" });
      expect(roundMoney(line.net + line.tax)).toBe(gross);
    }
  });
});

describe("order lines snapshot VAT", () => {
  it("exposes the restaurant VAT settings to the till", async () => {
    const login = await request(app)
      .post("/api/auth/login")
      .send({ phone: "0501111111", password: "Admin@1234" });
    expect(login.status).toBe(200);
    expect(login.body.user.restaurant.tax_mode).toBe(taxProfile.mode);
    expect(Number(login.body.user.restaurant.tax_rate)).toBe(taxProfile.rate);

    const me = await request(app).get("/api/auth/me").set(auth());
    expect(me.status).toBe(200);
    expect(me.body.user.restaurant.tax_mode).toBe(taxProfile.mode);
    expect(me.body.user.branch_id).toBeDefined();
  });

  it("stores net and VAT from the restaurant settings, with the guest paying the menu price", async () => {
    const item = await firstSellableItem();
    expect(item).toBeDefined();

    const res = await request(app)
      .post("/api/orders")
      .set(auth())
      .send({ items: [{ menu_item_id: item.id, quantity: 1, unit_price: Number(item.price) }] });

    expect(res.status).toBe(201);
    const orderId = res.body.order.id;
    const price = Number(item.price);

    const expected = computeLineTax({
      gross: price,
      taxRate: taxProfile.rate,
      taxMode: taxProfile.mode,
    });
    expect(Number(res.body.order.grand_total)).toBe(roundMoney(price));
    expect(Number(res.body.order.subtotal)).toBe(expected.net);
    expect(Number(res.body.order.tax_amount)).toBe(expected.tax);

    const lines = await pool.query(
      "SELECT line_total, line_tax_amount, line_tax_rate FROM order_items WHERE order_id = $1",
      [orderId]
    );
    expect(lines.rows).toHaveLength(1);
    expect(Number(lines.rows[0].line_total)).toBe(expected.net);
    expect(Number(lines.rows[0].line_tax_amount)).toBe(expected.tax);
    expect(Number(lines.rows[0].line_tax_rate)).toBe(taxProfile.rate);
  });

  it("sums rounded line tax to the order total on a multi-line bill", async () => {
    const items = await pool.query(
      `SELECT id, price FROM menu_items
        WHERE restaurant_id = $1 AND is_active AND is_available AND price > 0
        ORDER BY price LIMIT 2`,
      [RESTAURANT]
    );
    if (items.rows.length < 2) return; // seed must have two sellable items

    const res = await request(app)
      .post("/api/orders")
      .set(auth())
      .send({
        items: [
          { menu_item_id: items.rows[0].id, quantity: 3, unit_price: Number(items.rows[0].price) },
          { menu_item_id: items.rows[1].id, quantity: 1, unit_price: Number(items.rows[1].price) },
        ],
      });
    expect(res.status).toBe(201);

    const totals = await pool.query(
      `SELECT
         COALESCE(SUM(oi.line_total), 0) AS net,
         COALESCE(SUM(oi.line_tax_amount), 0) AS tax,
         (SELECT SUM(oi2.line_total + oi2.line_tax_amount)
            FROM order_items oi2 WHERE oi2.order_id = $2) AS gross
         FROM order_items oi WHERE oi.order_id = $1`,
      [res.body.order.id, res.body.order.id]
    );
    const { net, tax, gross } = totals.rows[0];
    expect(roundMoney(Number(net) + Number(tax))).toBe(roundMoney(Number(gross)));
    expect(roundMoney(Number(gross))).toBe(Number(res.body.order.grand_total));
  });

  it("keeps VAT equal to the VAT inside a discounted total", async () => {
    const priced = await pool.query(
      `SELECT id, price FROM menu_items
        WHERE restaurant_id = $1 AND is_active AND is_available AND price > 1
        ORDER BY price DESC LIMIT 1`,
      [RESTAURANT]
    );
    const item = priced.rows[0];
    const price = Number(item.price);
    const discountAmount = Math.min(10, roundMoney(price - 1));
    const created = await request(app)
      .post("/api/orders")
      .set(auth())
      .send({ items: [{ menu_item_id: item.id, quantity: 1, unit_price: price }] });
    expect(created.status).toBe(201);
    const orderId = created.body.order.id;
    const before = await pool.query(
      "SELECT subtotal, tax_amount FROM orders WHERE id = $1",
      [orderId]
    );

    const applied = await request(app)
      .post(`/api/orders/${orderId}/discounts`)
      .set(auth())
      .send({ type: "fixed", amount: discountAmount, reason: "discount vat test" });
    expect(applied.status).toBe(200);
    expect(Number(applied.body.order.grand_total)).toBe(roundMoney(price - discountAmount));

    const discountedGross = roundMoney(price - discountAmount);
    const expected = computeLineTax({
      gross: discountedGross,
      taxRate: taxProfile.rate,
      taxMode: taxProfile.mode,
    });
    const row = await pool.query(
      "SELECT subtotal, tax_amount, grand_total, discount_total FROM orders WHERE id = $1",
      [orderId]
    );
    expect(Number(row.rows[0].discount_total)).toBe(discountAmount);
    expect(Number(row.rows[0].subtotal)).toBe(expected.net);
    expect(Number(row.rows[0].tax_amount)).toBe(expected.tax);
    expect(Number(row.rows[0].grand_total)).toBe(roundMoney(expected.net + expected.tax));

    // The invoice lines and the order must tell the same story.
    const sums = await pool.query(
      "SELECT COALESCE(SUM(line_total), 0) AS net, COALESCE(SUM(line_tax_amount), 0) AS tax FROM order_items WHERE order_id = $1",
      [orderId]
    );
    expect(roundMoney(Number(sums.rows[0].net) + Number(sums.rows[0].tax))).toBe(discountedGross);

    const removed = await request(app)
      .delete(`/api/orders/${orderId}/discounts/${applied.body.discount.id}`)
      .set(auth());
    expect(removed.status).toBe(200);
    const restored = await pool.query(
      "SELECT subtotal, tax_amount, grand_total FROM orders WHERE id = $1",
      [orderId]
    );
    expect(Number(restored.rows[0].subtotal)).toBe(Number(before.rows[0].subtotal));
    expect(Number(restored.rows[0].tax_amount)).toBe(Number(before.rows[0].tax_amount));
    expect(Number(restored.rows[0].grand_total)).toBe(roundMoney(price));
  });

  it("adds VAT on top for an exclusive restaurant", async () => {
    const phone = "05" + String(Date.now()).slice(-8);
    const restaurant = await pool.query(
      `INSERT INTO restaurants (name, phone, tax_mode, tax_rate)
       VALUES ('VAT Exclusive Test', $1, 'exclusive', 0.15) RETURNING id`,
      [phone]
    );
    const restaurantId = restaurant.rows[0].id;
    extraRestaurantIds.push(restaurantId);

    const category = await pool.query(
      "INSERT INTO categories (restaurant_id, name) VALUES ($1, 'Test') RETURNING id",
      [restaurantId]
    );
    const item = await pool.query(
      `INSERT INTO menu_items (restaurant_id, category_id, name, price)
       VALUES ($1, $2, 'Net Priced Item', 100) RETURNING id`,
      [restaurantId, category.rows[0].id]
    );
    const staff = await pool.query(
      `INSERT INTO staff (restaurant_id, name, phone, role, password_hash, monthly_salary, hired_at, is_active)
       VALUES ($1, 'VAT Cashier', $2, 'admin', $3, 3000, now(), TRUE) RETURNING id`,
      [restaurantId, phone, await bcrypt.hash("Tax@1234", 10)]
    );
    expect(staff.rows).toHaveLength(1);

    const login = await request(app)
      .post("/api/auth/login")
      .send({ phone, password: "Tax@1234" });
    expect(login.status).toBe(200);

    const res = await request(app)
      .post("/api/orders")
      .set({ Authorization: `Bearer ${login.body.access_token}` })
      .send({ items: [{ menu_item_id: item.rows[0].id, quantity: 2, unit_price: 100 }] });

    expect(res.status).toBe(201);
    expect(Number(res.body.order.subtotal)).toBe(200);
    expect(Number(res.body.order.tax_amount)).toBe(30);
    expect(Number(res.body.order.grand_total)).toBe(230);

    // 30 off 200 net: VAT is charged on the discounted net only.
    const applied = await request(app)
      .post(`/api/orders/${res.body.order.id}/discounts`)
      .set({ Authorization: `Bearer ${login.body.access_token}` })
      .send({ type: "fixed", amount: 30, reason: "exclusive discount" });
    expect(applied.status).toBe(200);
    expect(Number(applied.body.order.grand_total)).toBe(195.5);
    const row = await pool.query(
      "SELECT subtotal, tax_amount FROM orders WHERE id = $1",
      [res.body.order.id]
    );
    expect(Number(row.rows[0].subtotal)).toBe(170);
    expect(Number(row.rows[0].tax_amount)).toBe(25.5);
  });
});
