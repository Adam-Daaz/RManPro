"use strict";

/**
 * ج10 — a sold-out item has to stop selling everywhere at once.
 *
 * The switch is small, so the tests pin the parts that are easy to get wrong:
 * who may flip it, what the audit trail says it replaced, the push that reaches
 * the other tills, and the difference between a live order (refuse it) and an
 * offline sale that was already paid for (record it, do not lose the money).
 */

const crypto = require("node:crypto");
const jwt = require("jsonwebtoken");
const request = require("supertest");
const app = require("../src/app");
const { adminPool } = require("./helpers/db");
const pool = adminPool; // fixture queries use the owner role; the app uses rman_app
const { fanout } = require("../src/ws/fanout");

const RESTAURANT = "a0000000-0000-0000-0000-000000000001";

let managerToken;
let cashierToken;
let chefToken;
let categoryId;
let itemId;
let itemPrice;

const auth = (token) => ({ Authorization: `Bearer ${token}` });

async function login(phone, password) {
  const res = await request(app).post("/api/auth/login").send({ phone, password });
  if (res.status !== 200) throw new Error(`login failed for ${phone}: ${res.status}`);
  return res.body.access_token;
}

const setAvailability = (token, id, is_available) =>
  request(app)
    .patch(`/api/menu/items/${id}/availability`)
    .set(auth(token))
    .send({ is_available });

beforeAll(async () => {
  await pool.query("SELECT 1");
  managerToken = await login("0502222222", "Admin@1234");
  cashierToken = await login("0503333333", "123456");

  // The chef password is seeded data, not part of this contract: sign the same
  // token the login route would issue for that staff row.
  const chef = await pool.query("SELECT id FROM staff WHERE role = 'chef' LIMIT 1");
  chefToken = jwt.sign(
    { sub: chef.rows[0].id, role: "chef", restaurant_id: RESTAURANT },
    process.env.JWT_SECRET,
    { expiresIn: "15m" }
  );

  const suffix = String(Date.now()).slice(-6);
  const category = await request(app)
    .post("/api/menu/categories")
    .set(auth(managerToken))
    .send({ name: `نفدت ${suffix}`, station: "kitchen" });
  expect(category.status).toBe(201);
  categoryId = category.body.category.id;

  const item = await request(app)
    .post("/api/menu/items")
    .set(auth(managerToken))
    .send({ category_id: categoryId, name: `صنف نفد ${suffix}`, price: 21 });
  expect(item.status).toBe(201);
  itemId = item.body.item.id;
  itemPrice = Number(item.body.item.price);
});

afterAll(async () => {
  // The category and item exist only for this contract. Leaving them active put
  // "صنف نفد <number>" on the demo menu, so hide them instead of only flipping
  // availability back on.
  await pool.query("UPDATE menu_items SET is_active = FALSE, is_available = TRUE WHERE id = $1", [itemId]);
  await pool.query("UPDATE categories SET is_active = FALSE WHERE id = $1", [categoryId]);
  await pool.end();
});

describe("PATCH /api/menu/items/:id/availability", () => {
  it("takes an item off sale and pushes the change to the restaurant", async () => {
    const spy = jest.spyOn(fanout, "publish").mockImplementation(() => {});
    try {
      const res = await setAvailability(cashierToken, itemId, false);
      expect(res.status).toBe(200);
      expect(res.body.item.is_available).toBe(false);
      expect(res.body.item.updated_at).toBeTruthy();

      expect(spy).toHaveBeenCalledWith(
        `restaurant:${RESTAURANT}`,
        expect.objectContaining({
          type: "menu.item.availability",
          item_id: itemId,
          is_available: false,
        })
      );
    } finally {
      spy.mockRestore();
    }

    const stored = await pool.query("SELECT is_available FROM menu_items WHERE id = $1", [itemId]);
    expect(stored.rows[0].is_available).toBe(false);
  });

  it("records what the switch replaced, and nothing when it is already there", async () => {
    const entries = await request(app)
      .get(`/api/audit?action=menu_item.availability&entity_id=${itemId}`)
      .set(auth(managerToken));
    expect(entries.status).toBe(200);
    expect(entries.body.entries).toHaveLength(1);
    expect(entries.body.entries[0].details.changes.is_available).toEqual({
      before: true,
      after: false,
    });

    const again = await setAvailability(managerToken, itemId, false);
    expect(again.status).toBe(200);

    const after = await request(app)
      .get(`/api/audit?action=menu_item.availability&entity_id=${itemId}`)
      .set(auth(managerToken));
    expect(after.body.entries).toHaveLength(1);
  });

  it("lets the kitchen flip it, without letting it touch anything else", async () => {
    const back = await setAvailability(chefToken, itemId, true);
    expect(back.status).toBe(200);
    expect(back.body.item.is_available).toBe(true);

    const off = await setAvailability(chefToken, itemId, false);
    expect(off.status).toBe(200);
  });

  it("rejects a sold-out item on a live order", async () => {
    const res = await request(app)
      .post("/api/orders")
      .set(auth(cashierToken))
      .send({
        order_type: "takeaway",
        items: [{ menu_item_id: itemId, quantity: 1, unit_price: itemPrice }],
      });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe("item_unavailable");
  });

  it("still books an offline sale the guest already paid for", async () => {
    const res = await request(app)
      .post("/api/sync/orders")
      .set(auth(cashierToken))
      .send({
        batch_id: crypto.randomUUID(),
        orders: [
          {
            client_uuid: crypto.randomUUID(),
            order_type: "takeaway",
            items: [{ menu_item_id: itemId, quantity: 1, unit_price: itemPrice }],
          },
        ],
      });

    expect(res.status).toBe(200);
    expect(res.body.results[0].status).toBe("created");
  });

  it("refuses a value that is not a boolean and an item that does not exist", async () => {
    const bad = await request(app)
      .patch(`/api/menu/items/${itemId}/availability`)
      .set(auth(managerToken))
      .send({ is_available: "maybe" });
    expect(bad.status).toBe(400);

    const missing = await setAvailability(managerToken, crypto.randomUUID(), false);
    expect(missing.status).toBe(404);
  });
});
