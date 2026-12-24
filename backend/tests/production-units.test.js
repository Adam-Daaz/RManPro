"use strict";

const request = require("supertest");
const app = require("../src/app");
const { adminPool } = require("./helpers/db");
const pool = adminPool; // fixture queries use the owner role; the app uses rman_app
const { enqueueKitchenTickets } = require("../src/services/kitchen-tickets");
const { createTransport } = require("../../print-agent/transport");

// The staff hash is the same one the other suites use (password Admin@1234).
const ADMIN_HASH = "$2b$10$z07s7V8PUuBwal5UzEU2BuFu/Ddsw1f6Q0JGth1bknch7NpNnxSpy";
const PASSWORD = "Admin@1234";

const auth = (token) => ({ Authorization: `Bearer ${token}` });
const phone = () => "05" + String(Math.floor(Math.random() * 1e8)).padStart(8, "0");

// Two private restaurants per run: this suite changes default units, and doing
// that on the shared seed restaurant would race with the suites running beside it.
async function makeTenant(label) {
  const r = await pool.query(
    `INSERT INTO restaurants (name, legal_name, vat_number, cr_number, phone, address,
                              timezone, tax_mode, tax_rate, service_charge_rate, is_active)
     VALUES ($1, $1, '3000000000000b9', '1010000009', '0110000009', 'الرياض',
             'Asia/Riyadh', 'inclusive', 0.15, 0, TRUE)
     RETURNING id`,
    [`مطعم وحدات ${label}`]
  );
  const id = r.rows[0].id;
  const p = phone();
  await pool.query(
    `INSERT INTO staff (restaurant_id, name, phone, role, password_hash, monthly_salary, hired_at)
     VALUES ($1, $2, $3, 'admin', $4, 9000, '2025-01-01')`,
    [id, `مدير ${label}`, p, ADMIN_HASH]
  );
  const login = await request(app).post("/api/auth/login").send({ phone: p, password: PASSWORD });
  if (login.status !== 200) throw new Error(`login failed: ${login.status}`);
  const branch = await pool.query(
    "INSERT INTO branches (restaurant_id, name, is_default) VALUES ($1, 'الفرع الرئيسي', TRUE) RETURNING id",
    [id]
  );
  return { id, token: login.body.access_token, branchId: branch.rows[0].id };
}

async function unitsOf(tenant) {
  const res = await request(app).get("/api/production-units").set(auth(tenant.token));
  expect(res.status).toBe(200);
  return res.body.units;
}

async function makeItem(tenant, categoryId, name, price = 20) {
  const r = await pool.query(
    "INSERT INTO menu_items (restaurant_id, category_id, name, price) VALUES ($1, $2, $3, $4) RETURNING id",
    [tenant.id, categoryId, name, price]
  );
  return r.rows[0].id;
}

async function makeCategory(tenant, name, station = "kitchen") {
  const r = await pool.query(
    "INSERT INTO categories (restaurant_id, name, station) VALUES ($1, $2, $3) RETURNING id",
    [tenant.id, name, station]
  );
  return r.rows[0].id;
}

async function placeOrder(tenant, itemIds) {
  const res = await request(app)
    .post("/api/orders")
    .set(auth(tenant.token))
    .send({ order_type: "takeaway", items: itemIds.map((id) => ({ menu_item_id: id, quantity: 1 })) });
  expect(res.status).toBe(201);
  return res.body.order.id;
}

const jobsOf = async (orderId) =>
  (
    await pool.query(
      "SELECT station, printer_key, production_unit_id, payload FROM print_jobs WHERE order_id = $1 AND type = 'kitchen_ticket' ORDER BY created_at",
      [orderId]
    )
  ).rows;

let A;
let B;
let kitchen;
let bar;
let cashier;

beforeAll(async () => {
  await pool.query("SELECT 1");
  A = await makeTenant("أ");
  B = await makeTenant("ب");
  const units = await unitsOf(A);
  kitchen = units.find((u) => u.station_kind === "kitchen");
  bar = units.find((u) => u.station_kind === "bar");
  cashier = units.find((u) => u.station_kind === "cashier");
});

afterAll(async () => {
  await pool.end();
});

describe("production units: management", () => {
  it("creates the starter units the first time a restaurant lists them", async () => {
    expect(kitchen.is_default).toBe(true);
    expect(bar.is_default).toBe(false);
    // The cashier unit holds items handed over at the till: no ticket, no KDS.
    expect(cashier.print_enabled).toBe(false);
    expect(cashier.kds_enabled).toBe(false);
  });

  it("adds a unit and rejects a duplicate name and a bad printer key", async () => {
    const ok = await request(app)
      .post("/api/production-units")
      .set(auth(A.token))
      .send({ name: "الحلويات", station_kind: "kitchen", printer_key: "dessert-1" });
    expect(ok.status).toBe(201);
    expect(ok.body.unit.printer_key).toBe("dessert-1");

    const dup = await request(app)
      .post("/api/production-units")
      .set(auth(A.token))
      .send({ name: "الحلويات" });
    expect(dup.status).toBe(409);

    const bad = await request(app)
      .post("/api/production-units")
      .set(auth(A.token))
      .send({ name: "X", printer_key: "Bad Key!" });
    expect(bad.status).toBe(400);
  });

  it("refuses a branch that belongs to another restaurant", async () => {
    const res = await request(app)
      .post("/api/production-units")
      .set(auth(A.token))
      .send({ name: "وحدة فرع غريب", branch_id: B.branchId });
    expect(res.status).toBe(400);
  });

  it("does not let one restaurant read, change or delete another's unit", async () => {
    const list = await unitsOf(B);
    expect(list.map((u) => u.id)).not.toContain(kitchen.id);

    const patch = await request(app)
      .patch(`/api/production-units/${kitchen.id}`)
      .set(auth(B.token))
      .send({ name: "اختراق" });
    expect(patch.status).toBe(404);
    const del = await request(app).delete(`/api/production-units/${bar.id}`).set(auth(B.token));
    expect(del.status).toBe(404);
  });

  it("will not assign another restaurant's unit to a category or an item", async () => {
    const cat = await makeCategory(B, "فئة ب");
    const item = await makeItem(B, cat, "صنف ب");
    const c = await request(app)
      .patch(`/api/menu/categories/${cat}`)
      .set(auth(B.token))
      .send({ production_unit_id: bar.id });
    expect(c.status).toBe(400);
    const i = await request(app)
      .patch(`/api/menu/items/${item}`)
      .set(auth(B.token))
      .send({ production_unit_id: bar.id });
    expect(i.status).toBe(400);
  });

  it("keeps a default unit that cannot be turned off or deleted, and moves it on request", async () => {
    const off = await request(app)
      .patch(`/api/production-units/${kitchen.id}`)
      .set(auth(A.token))
      .send({ is_active: false });
    expect(off.status).toBe(409);
    const del = await request(app).delete(`/api/production-units/${kitchen.id}`).set(auth(A.token));
    expect(del.status).toBe(409);

    const moved = await request(app)
      .patch(`/api/production-units/${bar.id}`)
      .set(auth(A.token))
      .send({ is_default: true });
    expect(moved.status).toBe(200);
    const after = await unitsOf(A);
    expect(after.filter((u) => u.is_default).map((u) => u.id)).toEqual([bar.id]);

    // put it back for the routing tests below
    await request(app).patch(`/api/production-units/${kitchen.id}`).set(auth(A.token)).send({ is_default: true });
  });

  it("only editors can change units; the audit log records the change", async () => {
    const audit = await pool.query(
      "SELECT 1 FROM audit_log WHERE restaurant_id = $1 AND action = 'production_unit.created'",
      [A.id]
    );
    expect(audit.rows.length).toBeGreaterThan(0);
    const anon = await request(app).post("/api/production-units").send({ name: "x" });
    expect(anon.status).toBe(401);
  });
});

describe("production units: routing", () => {
  let catKitchen;
  let catBar;
  let plain;
  let juiceInKitchenCat;
  let pizzaToBar;

  beforeAll(async () => {
    catKitchen = await makeCategory(A, "مأكولات");
    catBar = await makeCategory(A, "مشروبات", "bar");
    await request(app).patch(`/api/menu/categories/${catKitchen}`).set(auth(A.token)).send({ production_unit_id: kitchen.id });
    await request(app).patch(`/api/menu/categories/${catBar}`).set(auth(A.token)).send({ production_unit_id: bar.id });
    plain = await makeItem(A, catKitchen, "برجر");
    juiceInKitchenCat = await makeItem(A, catKitchen, "عصير في فئة المطبخ");
    pizzaToBar = await makeItem(A, catKitchen, "صنف موجَّه للبار");
    const set = await request(app).patch(`/api/menu/items/${juiceInKitchenCat}`).set(auth(A.token)).send({ production_unit_id: bar.id });
    expect(set.status).toBe(200);
    await request(app).patch(`/api/menu/items/${pizzaToBar}`).set(auth(A.token)).send({ production_unit_id: bar.id });
  });

  const resolve = async (itemId, branchId) =>
    (await request(app).get(`/api/production-units/resolve?menu_item_id=${itemId}${branchId ? `&branch_id=${branchId}` : ""}`).set(auth(A.token))).body.unit;

  it("an item's own unit wins over its category's", async () => {
    expect((await resolve(juiceInKitchenCat)).id).toBe(bar.id);
  });

  it("an item with no unit follows its category", async () => {
    expect((await resolve(plain)).id).toBe(kitchen.id);
  });

  it("a category's unit syncs the legacy station", async () => {
    const r = await pool.query("SELECT station FROM categories WHERE id = $1", [catBar]);
    expect(r.rows[0].station).toBe("bar");
  });

  it("falls back to the default when the unit is for another branch", async () => {
    const other = await pool.query("INSERT INTO branches (restaurant_id, name) VALUES ($1, 'فرع ثان') RETURNING id", [A.id]);
    const branchUnit = await request(app)
      .post("/api/production-units")
      .set(auth(A.token))
      .send({ name: "مطبخ الفرع الثاني", branch_id: other.rows[0].id });
    expect(branchUnit.status).toBe(201);
    const cat = await makeCategory(A, "فئة الفرع");
    const item = await makeItem(A, cat, "صنف الفرع");
    await request(app).patch(`/api/menu/items/${item}`).set(auth(A.token)).send({ production_unit_id: branchUnit.body.unit.id });

    expect((await resolve(item, other.rows[0].id)).id).toBe(branchUnit.body.unit.id);
    // Asked for the main branch, that unit does not apply, so the default does.
    expect((await resolve(item, A.branchId)).id).toBe(kitchen.id);
  });

  it("freezes the unit on the order line when the order is made", async () => {
    const orderId = await placeOrder(A, [plain]);
    // Re-route the item afterwards: the existing order must not move.
    await request(app).patch(`/api/menu/items/${plain}`).set(auth(A.token)).send({ production_unit_id: bar.id });
    const line = await pool.query("SELECT production_unit_id FROM order_items WHERE order_id = $1", [orderId]);
    expect(line.rows[0].production_unit_id).toBe(kitchen.id);
    await request(app).patch(`/api/menu/items/${plain}`).set(auth(A.token)).send({ production_unit_id: null });
  });

  it("deleting a unit in use deactivates it and sends its items to the default", async () => {
    const tmp = await request(app).post("/api/production-units").set(auth(A.token)).send({ name: "وحدة مؤقتة" });
    const cat = await makeCategory(A, "فئة مؤقتة");
    const item = await makeItem(A, cat, "صنف مؤقت");
    await request(app).patch(`/api/menu/items/${item}`).set(auth(A.token)).send({ production_unit_id: tmp.body.unit.id });
    const del = await request(app).delete(`/api/production-units/${tmp.body.unit.id}`).set(auth(A.token));
    expect(del.status).toBe(200);
    expect(del.body.deactivated).toBe(true);
    expect((await resolve(item)).id).toBe(kitchen.id);
  });

  it("deleting an unused unit removes it", async () => {
    const tmp = await request(app).post("/api/production-units").set(auth(A.token)).send({ name: "وحدة فارغة" });
    const del = await request(app).delete(`/api/production-units/${tmp.body.unit.id}`).set(auth(A.token));
    expect(del.body.deleted).toBe(true);
  });

  describe("kitchen tickets", () => {
    let cashierCat;
    let candy;

    beforeAll(async () => {
      cashierCat = await makeCategory(A, "حلوى الكاشير", "cashier");
      await request(app).patch(`/api/menu/categories/${cashierCat}`).set(auth(A.token)).send({ production_unit_id: cashier.id });
      candy = await makeItem(A, cashierCat, "علكة");
      await request(app).patch(`/api/production-units/${bar.id}`).set(auth(A.token)).send({ printer_key: "bar-2" });
    });

    it("prints nothing by itself until the restaurant turns it on", async () => {
      const orderId = await placeOrder(A, [plain, juiceInKitchenCat]);
      expect(await jobsOf(orderId)).toHaveLength(0);
    });

    it("splits an order into one ticket per unit, each with only its own lines", async () => {
      const on = await request(app).patch("/api/production-units/settings").set(auth(A.token)).send({ auto_kitchen_tickets: true });
      expect(on.status).toBe(200);

      const orderId = await placeOrder(A, [plain, juiceInKitchenCat, candy]);
      const jobs = await jobsOf(orderId);
      // kitchen + bar; the cashier unit's chewing gum prints nothing
      expect(jobs).toHaveLength(2);

      const kitchenJob = jobs.find((j) => j.production_unit_id === kitchen.id);
      const barJob = jobs.find((j) => j.production_unit_id === bar.id);
      expect(kitchenJob.station).toBe("kitchen");
      expect(kitchenJob.payload.items.map((i) => i.name)).toEqual(["برجر"]);
      expect(barJob.station).toBe("bar");
      expect(barJob.printer_key).toBe("bar-2");
      expect(barJob.payload.items.map((i) => i.name)).toEqual(["عصير في فئة المطبخ"]);
      expect(barJob.payload.unit_name).toBe("البار");
      expect(barJob.payload.is_addition).toBe(false);
    });

    it("does not print a second copy when the same order is processed again", async () => {
      const orderId = await placeOrder(A, [plain]);
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const again = await enqueueKitchenTickets(client, { restaurantId: A.id, orderId });
        await client.query("COMMIT");
        expect(again.created).toHaveLength(0);
      } finally {
        client.release();
      }
      expect(await jobsOf(orderId)).toHaveLength(1);
    });

    it("sends only the new lines, marked as an addition, when items are added", async () => {
      const orderId = await placeOrder(A, [plain]);
      const add = await request(app)
        .post(`/api/orders/${orderId}/items`)
        .set(auth(A.token))
        .send({ items: [{ menu_item_id: juiceInKitchenCat, quantity: 2 }] });
      expect(add.status).toBe(201);

      const jobs = await jobsOf(orderId);
      expect(jobs).toHaveLength(2);
      const addition = jobs.find((j) => j.payload.is_addition === true);
      expect(addition.production_unit_id).toBe(bar.id);
      expect(addition.payload.items).toEqual([expect.objectContaining({ name: "عصير في فئة المطبخ", qty: 2 })]);
    });

    it("keeps one restaurant's tickets out of another's queue", async () => {
      const rows = await pool.query(
        "SELECT DISTINCT restaurant_id FROM print_jobs WHERE production_unit_id IN ($1, $2)",
        [kitchen.id, bar.id]
      );
      expect(rows.rows.map((r) => r.restaurant_id)).toEqual([A.id]);
    });
  });

  describe("kitchen screen data", () => {
    it("returns each line's unit and filters orders by unit", async () => {
      const orderId = await placeOrder(A, [plain, juiceInKitchenCat]);

      const all = await request(app).get("/api/orders").set(auth(A.token));
      const order = all.body.orders.find((o) => o.id === orderId);
      const names = order.items.map((i) => i.production_unit_name).sort();
      expect(names).toEqual(["البار", "المطبخ"]);

      const barOnly = await request(app).get(`/api/orders?unit=${bar.id}`).set(auth(A.token));
      const ids = barOnly.body.orders.map((o) => o.id);
      expect(ids).toContain(orderId);
      // an order with only kitchen lines is not on the bar screen
      const kitchenOnly = await placeOrder(A, [plain]);
      const again = await request(app).get(`/api/orders?unit=${bar.id}`).set(auth(A.token));
      expect(again.body.orders.map((o) => o.id)).not.toContain(kitchenOnly);

      const bad = await request(app).get("/api/orders?unit=not-a-uuid").set(auth(A.token));
      expect(bad.status).toBe(400);
    });

    it("hides the cashier's own unit from the kitchen screen", async () => {
      const cat = await makeCategory(A, "فئة كاشير ٢", "cashier");
      await request(app).patch(`/api/menu/categories/${cat}`).set(auth(A.token)).send({ production_unit_id: cashier.id });
      const item = await makeItem(A, cat, "قطعة كاشير");
      const orderId = await placeOrder(A, [item]);
      const res = await request(app).get("/api/orders").set(auth(A.token));
      const line = res.body.orders.find((o) => o.id === orderId).items[0];
      expect(line.kds_visible).toBe(false);
    });
  });

  describe("manual print jobs", () => {
    it("takes the printer from the unit", async () => {
      const res = await request(app)
        .post("/api/print/jobs")
        .set(auth(A.token))
        .send({ type: "kitchen_ticket", production_unit_id: bar.id, payload: { items: [] } });
      expect(res.status).toBe(201);
      expect(res.body.print_job.station).toBe("bar");
      const row = await pool.query("SELECT printer_key FROM print_jobs WHERE id = $1", [res.body.print_job.id]);
      expect(row.rows[0].printer_key).toBe("bar-2");
    });

    it("refuses a unit from another restaurant", async () => {
      const res = await request(app)
        .post("/api/print/jobs")
        .set(auth(B.token))
        .send({ type: "kitchen_ticket", production_unit_id: bar.id, payload: {} });
      expect(res.status).toBe(400);
    });
  });
});

describe("print agent: unit printers", () => {
  const stations = new Map([
    ["kitchen", { host: "10.0.0.1", port: 9100 }],
    ["bar-2", { host: "10.0.0.9", port: 9100 }],
  ]);

  async function targetFor(job) {
    const seen = [];
    const transport = createTransport({ mode: "tcp", stations });
    const net = require("node:net");
    const original = net.createConnection;
    net.createConnection = (opts) => {
      seen.push(opts.host);
      throw new Error("stop");
    };
    try {
      await transport.print(job, Buffer.from("x"), "x");
    } catch (_) {
      /* the stub always throws */
    } finally {
      net.createConnection = original;
    }
    return seen[0];
  }

  it("uses the unit's own printer when this agent has it", async () => {
    expect(await targetFor({ id: "1", station: "bar", printer_key: "bar-2" })).toBe("10.0.0.9");
  });

  it("falls back to the station printer when the unit's key is not configured here", async () => {
    expect(await targetFor({ id: "2", station: "kitchen", printer_key: "unknown-key" })).toBe("10.0.0.1");
  });
});
