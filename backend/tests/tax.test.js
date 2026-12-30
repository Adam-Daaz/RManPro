"use strict";

const request = require("supertest");
const bcrypt = require("bcryptjs");
const app = require("../src/app");
const { adminPool } = require("./helpers/db");
const pool = adminPool; // fixture queries use the owner role; the app uses rman_app
const { computeLineTax, computeFeeTax, roundMoney, allocateGross } = require("../src/services/tax");
const { buildInvoiceXml } = require("../src/services/zatca");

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
    await pool.query("DELETE FROM invoice_submissions WHERE restaurant_id = $1", [id]);
    await pool.query("DELETE FROM order_items WHERE restaurant_id = $1", [id]);
    await pool.query("DELETE FROM orders WHERE restaurant_id = $1", [id]);
    await pool.query("DELETE FROM staff WHERE restaurant_id = $1", [id]);
    await pool.query("DELETE FROM restaurants WHERE id = $1", [id]);
  }
  await pool.end();
});

const auth = () => ({ Authorization: `Bearer ${token}` });

// A throwaway restaurant with its own tax configuration and a 100 SAR item.
async function createTaxFixture({
  taxMode = "exclusive",
  taxRate = 0.15,
  serviceRate = 0,
  deliveryTaxable = true,
  serviceTaxable = true,
} = {}) {
  const phone = "05" + String(10000000 + Math.floor(Math.random() * 89999999));
  const restaurant = await pool.query(
    `INSERT INTO restaurants
       (name, phone, tax_mode, tax_rate, service_charge_rate,
        delivery_fee_taxable, service_charge_taxable)
     VALUES ('Tax Fixture', $1, $2, $3, $4, $5, $6) RETURNING id`,
    [phone, taxMode, taxRate, serviceRate, deliveryTaxable, serviceTaxable]
  );
  const restaurantId = restaurant.rows[0].id;
  extraRestaurantIds.push(restaurantId);

  const category = await pool.query(
    "INSERT INTO categories (restaurant_id, name) VALUES ($1, 'Tax') RETURNING id",
    [restaurantId]
  );
  const item = await pool.query(
    `INSERT INTO menu_items (restaurant_id, category_id, name, price)
     VALUES ($1, $2, 'Taxed Item', 100) RETURNING id`,
    [restaurantId, category.rows[0].id]
  );
  await pool.query(
    `INSERT INTO staff (restaurant_id, name, phone, role, password_hash, monthly_salary, hired_at, is_active)
     VALUES ($1, 'Tax Admin', $2, 'admin', $3, 3000, now(), TRUE)`,
    [restaurantId, phone, await bcrypt.hash("Tax@1234", 10)]
  );
  const login = await request(app).post("/api/auth/login").send({ phone, password: "Tax@1234" });
  if (login.status !== 200) throw new Error("fixture login failed");

  return { restaurantId, itemId: item.rows[0].id, token: login.body.access_token };
}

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

describe("discount allocation", () => {
  it("splits proportionally and keeps the last share exact", () => {
    const { target, shares } = allocateGross([65, 5], 10);
    expect(target).toBe(60);
    expect(shares).toEqual([55.71, 4.29]);
    expect(roundMoney(shares[0] + shares[1])).toBe(60);

    expect(allocateGross([10], 10)).toMatchObject({ target: 0, shares: [0] });
    expect(allocateGross([10], 50)).toMatchObject({ target: 0, shares: [0] });
    expect(allocateGross([], 5)).toMatchObject({ target: 0, shares: [] });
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

  it("applies a second percent code to the pre-discount bill", async () => {
    const priced = await pool.query(
      `SELECT id, price FROM menu_items
        WHERE restaurant_id = $1 AND is_active AND is_available AND price > 1
        ORDER BY price DESC LIMIT 1`,
      [RESTAURANT]
    );
    const item = priced.rows[0];
    const price = Number(item.price);
    const created = await request(app)
      .post("/api/orders")
      .set(auth())
      .send({ items: [{ menu_item_id: item.id, quantity: 1, unit_price: price }] });
    expect(created.status).toBe(201);
    const orderId = created.body.order.id;

    const code = await request(app)
      .post("/api/discounts")
      .set(auth())
      .send({ name: `VAT 10% ${Date.now()}`, type: "percent", value: 10 });
    expect(code.status).toBe(201);
    const discountId = code.body.discount.id;
    const expectedOff = Math.round(price * 10) / 100;

    const first = await request(app)
      .post(`/api/orders/${orderId}/discounts`)
      .set(auth())
      .send({ discount_id: discountId });
    expect(first.status).toBe(200);
    expect(Number(first.body.order.total_discount)).toBe(expectedOff);

    const second = await request(app)
      .post(`/api/orders/${orderId}/discounts`)
      .set(auth())
      .send({ discount_id: discountId });
    expect(second.status).toBe(200);
    // 10% of the bill, not 10% of the already-discounted bill.
    expect(Number(second.body.order.total_discount)).toBe(roundMoney(expectedOff * 2));
    expect(Number(second.body.order.grand_total)).toBe(roundMoney(price - expectedOff * 2));
    const row = await pool.query(
      "SELECT tax_amount, subtotal FROM orders WHERE id = $1",
      [orderId]
    );
    const expected = computeLineTax({
      gross: roundMoney(price - expectedOff * 2),
      taxRate: taxProfile.rate,
      taxMode: taxProfile.mode,
    });
    expect(Number(row.rows[0].subtotal)).toBe(expected.net);
    expect(Number(row.rows[0].tax_amount)).toBe(expected.tax);
  });

  it("charges an item split the gross amount, VAT included", async () => {
    const item = await firstSellableItem();
    const price = Number(item.price);
    const created = await request(app)
      .post("/api/orders")
      .set(auth())
      .send({ items: [{ menu_item_id: item.id, quantity: 1, unit_price: price }] });
    const orderId = created.body.order.id;
    const line = await pool.query(
      "SELECT id FROM order_items WHERE order_id = $1 LIMIT 1",
      [orderId]
    );

    const split = await request(app)
      .post(`/api/orders/${orderId}/splits`)
      .set(auth())
      .send({ label: "one item", type: "item", amount_or_item_ids: { item_ids: [line.rows[0].id] } });

    expect(split.status).toBe(200);
    expect(Number(split.body.split.amount_due)).toBe(roundMoney(price));
  });

  it("includes VAT on a delivery fee for an inclusive restaurant", async () => {
    const item = await firstSellableItem();
    const price = Number(item.price);
    const created = await request(app)
      .post("/api/orders")
      .set(auth())
      .send({
        order_type: "delivery",
        delivery_fee: 10,
        delivery_address: "Riyadh, test street 1",
        items: [{ menu_item_id: item.id, quantity: 1, unit_price: price }],
      });
    expect(created.status).toBe(201);

    const lineTax = computeLineTax({ gross: price, taxRate: taxProfile.rate, taxMode: taxProfile.mode }).tax;
    expect(Number(created.body.order.grand_total)).toBe(roundMoney(price + 10));
    const row = await pool.query(
      "SELECT subtotal, tax_amount, delivery_fee FROM orders WHERE id = $1",
      [created.body.order.id]
    );
    expect(Number(row.rows[0].delivery_fee)).toBe(10);
    expect(Number(row.rows[0].tax_amount)).toBe(roundMoney(lineTax + 1.3));
  });

  it("adds VAT on a delivery fee for an exclusive restaurant", async () => {
    const fixture = await createTaxFixture();
    const created = await request(app)
      .post("/api/orders")
      .set({ Authorization: `Bearer ${fixture.token}` })
      .send({
        order_type: "delivery",
        delivery_fee: 10,
        delivery_address: "Riyadh, test street 1",
        items: [{ menu_item_id: fixture.itemId, quantity: 2, unit_price: 100 }],
      });
    expect(created.status).toBe(201);

    const row = await pool.query(
      "SELECT subtotal, tax_amount, grand_total FROM orders WHERE id = $1",
      [created.body.order.id]
    );
    expect(Number(row.rows[0].subtotal)).toBe(200);
    expect(Number(row.rows[0].tax_amount)).toBe(31.5);
    expect(Number(row.rows[0].grand_total)).toBe(241.5);
  });

  it("adds VAT on a delivery fee only when it is taxable", async () => {
    const fixture = await createTaxFixture({ deliveryTaxable: false });
    const created = await request(app)
      .post("/api/orders")
      .set({ Authorization: `Bearer ${fixture.token}` })
      .send({
        order_type: "delivery",
        delivery_fee: 10,
        delivery_address: "Riyadh, test street 1",
        items: [{ menu_item_id: fixture.itemId, quantity: 1, unit_price: 100 }],
      });
    expect(created.status).toBe(201);

    const row = await pool.query(
      "SELECT tax_amount, grand_total FROM orders WHERE id = $1",
      [created.body.order.id]
    );
    expect(Number(row.rows[0].tax_amount)).toBe(15);
    expect(Number(row.rows[0].grand_total)).toBe(125);
  });

  it("applies the service charge rate and taxes it", async () => {
    const fixture = await createTaxFixture({ serviceRate: 0.1, deliveryTaxable: false });
    const created = await request(app)
      .post("/api/orders")
      .set({ Authorization: `Bearer ${fixture.token}` })
      .send({ items: [{ menu_item_id: fixture.itemId, quantity: 2, unit_price: 100 }] });
    expect(created.status).toBe(201);

    const row = await pool.query(
      "SELECT subtotal, service_charge, tax_amount, grand_total FROM orders WHERE id = $1",
      [created.body.order.id]
    );
    expect(Number(row.rows[0].subtotal)).toBe(200);
    expect(Number(row.rows[0].service_charge)).toBe(20);
    expect(Number(row.rows[0].tax_amount)).toBe(33);
    expect(Number(row.rows[0].grand_total)).toBe(253);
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

describe("fee VAT and invoice lines", () => {
  it("splits a fee the same way recalc_order_total does", () => {
    expect(computeFeeTax({ amount: 10, taxRate: 0.15, taxMode: "inclusive" })).toEqual({
      gross: 10,
      net: 8.7,
      tax: 1.3,
      rate: 0.15,
    });
    expect(computeFeeTax({ amount: 10, taxRate: 0.15, taxMode: "exclusive" })).toEqual({
      gross: 10,
      net: 10,
      tax: 1.5,
      rate: 0.15,
    });
    expect(computeFeeTax({ amount: 10, taxRate: 0.15, taxMode: "exclusive", taxable: false })).toEqual({
      gross: 10,
      net: 10,
      tax: 0,
      rate: 0,
    });
  });

  it("issues delivery and service fees as invoice lines whose VAT matches the totals", async () => {
    const fixture = await createTaxFixture({ serviceRate: 0.1 });
    const created = await request(app)
      .post("/api/orders")
      .set({ Authorization: `Bearer ${fixture.token}` })
      .send({
        order_type: "delivery",
        delivery_fee: 10,
        delivery_address: "Riyadh, test street 1",
        items: [{ menu_item_id: fixture.itemId, quantity: 2, unit_price: 100 }],
      });
    expect(created.status).toBe(201);

    const issued = await request(app)
      .post(`/api/orders/${created.body.order.id}/invoice/issue`)
      .set({ Authorization: `Bearer ${fixture.token}` })
      .send({});
    expect(issued.status).toBe(201);
    const invoice = issued.body.invoice;

    // One line for the two items (qty 2) plus one line for each fee.
    expect(invoice.items).toHaveLength(3);
    const xml = buildInvoiceXml(invoice);
    const lines = [...xml.matchAll(/<cac:InvoiceLine>([\s\S]*?)<\/cac:InvoiceLine>/g)].map(
      (match) => match[1]
    );
    const tag = (chunk, name) => {
      const match = chunk.match(new RegExp(`<cbc:${name}[^>]*>([^<]*)<`));
      return match ? Number(match[1]) : null;
    };

    expect(lines).toHaveLength(3);
    const lineNet = roundMoney(lines.reduce((sum, line) => sum + tag(line, "LineExtensionAmount"), 0));
    const lineTax = roundMoney(lines.reduce((sum, line) => sum + tag(line, "TaxAmount"), 0));
    // 200 net items + 10 delivery + 20 service (10% of the 200 net).
    expect(lineNet).toBe(230);
    // 30 VAT on the items + 1.50 on delivery + 3.00 on the service charge.
    expect(lineTax).toBe(34.5);

    expect(tag(xml, "TaxAmount")).toBe(34.5);
    expect(tag(xml, "LineExtensionAmount")).toBe(230);
    expect(tag(xml, "TaxExclusiveAmount")).toBe(230);
    expect(tag(xml, "TaxInclusiveAmount")).toBe(264.5);
    expect(tag(xml, "PayableAmount")).toBe(264.5);
    expect(invoice.totals.grand_total).toBe(264.5);
    expect(invoice.totals.tax_amount).toBe(34.5);

    // ZATCA requires a VAT category and tax scheme on every line, fees included.
    for (const line of lines) {
      expect(line).toMatch(
        /<cac:ClassifiedTaxCategory><cbc:ID>S<\/cbc:ID><cbc:Percent>15\.00<\/cbc:Percent><cac:TaxScheme><cbc:ID>VAT<\/cbc:ID><\/cac:TaxScheme><\/cac:ClassifiedTaxCategory>/
      );
      expect(line).toMatch(/<cbc:RoundingAmount[^>]*>[^<]*<\/cbc:RoundingAmount>/);
    }
    // Invoice-level TaxTotal breaks the VAT down by category.
    expect(xml).toMatch(
      /<cac:TaxSubtotal><cbc:TaxableAmount[^>]*>230\.00<\/cbc:TaxableAmount><cbc:TaxAmount[^>]*>34\.50<\/cbc:TaxAmount><cac:TaxCategory><cbc:ID>S<\/cbc:ID><cbc:Percent>15\.00<\/cbc:Percent><cac:TaxScheme><cbc:ID>VAT<\/cbc:ID><\/cac:TaxScheme><\/cac:TaxCategory><\/cac:TaxSubtotal>/
    );
  });

  it("marks an untaxed fee line as out of scope", async () => {
    const fixture = await createTaxFixture({ serviceRate: 0.1, deliveryTaxable: false });
    const created = await request(app)
      .post("/api/orders")
      .set({ Authorization: `Bearer ${fixture.token}` })
      .send({
        order_type: "delivery",
        delivery_fee: 10,
        delivery_address: "Riyadh, test street 1",
        items: [{ menu_item_id: fixture.itemId, quantity: 1, unit_price: 100 }],
      });
    expect(created.status).toBe(201);

    const issued = await request(app)
      .post(`/api/orders/${created.body.order.id}/invoice/issue`)
      .set({ Authorization: `Bearer ${fixture.token}` })
      .send({});
    expect(issued.status).toBe(201);

    const xml = buildInvoiceXml(issued.body.invoice);
    const deliveryLine = [...xml.matchAll(/<cac:InvoiceLine>([\s\S]*?)<\/cac:InvoiceLine>/g)]
      .map((match) => match[1])
      .find((line) => line.includes("delivery-fee"));
    expect(deliveryLine).toMatch(
      /<cbc:ID>O<\/cbc:ID><cbc:Percent>0\.00<\/cbc:Percent><cac:TaxScheme><cbc:ID>VAT<\/cbc:ID>/
    );
    // The invoice-level breakdown puts the untaxed fee in the O category.
    expect(xml).toMatch(
      /<cac:TaxSubtotal><cbc:TaxableAmount[^>]*>10\.00<\/cbc:TaxableAmount><cbc:TaxAmount[^>]*>0\.00<\/cbc:TaxAmount><cac:TaxCategory><cbc:ID>O<\/cbc:ID><cbc:Percent>0\.00<\/cbc:Percent>/
    );
  });

  it("reverses the fees, with their VAT, on a credit note", async () => {
    const fixture = await createTaxFixture({ serviceRate: 0.1 });
    const created = await request(app)
      .post("/api/orders")
      .set({ Authorization: `Bearer ${fixture.token}` })
      .send({
        order_type: "delivery",
        delivery_fee: 10,
        delivery_address: "Riyadh, test street 1",
        items: [{ menu_item_id: fixture.itemId, quantity: 2, unit_price: 100 }],
      });
    expect(created.status).toBe(201);
    const orderId = created.body.order.id;

    const issued = await request(app)
      .post(`/api/orders/${orderId}/invoice/issue`)
      .set({ Authorization: `Bearer ${fixture.token}` })
      .send({});
    expect(issued.status).toBe(201);

    const note = await request(app)
      .post(`/api/orders/${orderId}/credit-note`)
      .set({ Authorization: `Bearer ${fixture.token}` })
      .send({});
    expect(note.status).toBe(201);
    const invoice = note.body.invoice;

    expect(invoice.document_type).toBe("credit_note");
    expect(invoice.totals.service_charge).toBe(20);
    expect(invoice.totals.tax_amount).toBe(34.5);
    expect(invoice.totals.grand_total).toBe(264.5);
    const fees = invoice.items.filter((line) => line.is_fee);
    expect(fees.map((line) => line.line_tax_amount)).toEqual([1.5, 3]);
  });
});

describe("VAT with a discount, exact to the halala", () => {
  const makeDiscounted = async (fixture) => {
    const created = await request(app)
      .post("/api/orders")
      .set({ Authorization: `Bearer ${fixture.token}` })
      .send({ items: [{ menu_item_id: fixture.itemId, quantity: 1, unit_price: 100 }] });
    expect(created.status).toBe(201);
    const orderId = created.body.order.id;
    const applied = await request(app)
      .post(`/api/orders/${orderId}/discounts`)
      .set({ Authorization: `Bearer ${fixture.token}` })
      .send({ type: "fixed", amount: 10, reason: "vat discount test" });
    expect(applied.status).toBe(200);
    const row = await pool.query(
      "SELECT subtotal, discount_total, tax_amount, grand_total FROM orders WHERE id = $1",
      [orderId]
    );
    const sums = await pool.query(
      `SELECT COALESCE(SUM(line_total), 0) AS net, COALESCE(SUM(line_tax_amount), 0) AS tax
         FROM order_items WHERE order_id = $1 AND status <> 'cancelled'`,
      [orderId]
    );
    return { orderId, row: row.rows[0], sums: sums.rows[0] };
  };

  it("inclusive 15%: 100 minus 10 is 90.00 gross, 78.26 net and 11.74 VAT", async () => {
    const fixture = await createTaxFixture({ taxMode: "inclusive", taxRate: 0.15 });
    const { row, sums } = await makeDiscounted(fixture);
    expect(Number(row.discount_total)).toBe(10);
    expect(Number(row.grand_total)).toBe(90);
    expect(Number(row.subtotal)).toBe(78.26);
    expect(Number(row.tax_amount)).toBe(11.74);
    expect(roundMoney(Number(row.subtotal) + Number(row.tax_amount))).toBe(90);
    expect(roundMoney(Number(sums.net))).toBe(78.26);
    expect(roundMoney(Number(sums.tax))).toBe(11.74);
  });

  it("exclusive 15%: 100 minus 10 is 90.00 net, 13.50 VAT and 103.50 gross", async () => {
    const fixture = await createTaxFixture({ taxMode: "exclusive", taxRate: 0.15 });
    const { row, sums } = await makeDiscounted(fixture);
    expect(Number(row.discount_total)).toBe(10);
    expect(Number(row.subtotal)).toBe(90);
    expect(Number(row.tax_amount)).toBe(13.5);
    expect(Number(row.grand_total)).toBe(103.5);
    expect(roundMoney(Number(row.subtotal) + Number(row.tax_amount))).toBe(103.5);
    expect(roundMoney(Number(sums.net))).toBe(90);
    expect(roundMoney(Number(sums.tax))).toBe(13.5);
  });
});
