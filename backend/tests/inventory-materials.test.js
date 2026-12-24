"use strict";

const request = require("supertest");
const app = require("../src/app");
const { adminPool } = require("./helpers/db");
const pool = adminPool; // fixture queries use the owner role; the app uses rman_app

const RESTAURANT_ID = "a0000000-0000-0000-0000-000000000001";

let token;
let branchId;

beforeAll(async () => {
  const login = await request(app)
    .post("/api/auth/login")
    .send({ phone: "0501111111", password: "Admin@1234" });
  token = login.body.access_token;
  const b = await pool.query(
    "SELECT id FROM branches WHERE restaurant_id = $1 ORDER BY name LIMIT 1",
    [RESTAURANT_ID]
  );
  branchId = b.rows[0].id;
});

const auth = () => ({ Authorization: `Bearer ${token}` });

async function cleanupItem(itemId, categoryId) {
  await pool.query("DELETE FROM inventory_transactions WHERE inventory_item_id = $1", [itemId]);
  await pool.query("DELETE FROM inventory_lots WHERE inventory_item_id = $1", [itemId]);
  await pool.query("DELETE FROM inventory_stock WHERE inventory_item_id = $1", [itemId]);
  await pool.query("DELETE FROM inventory_items WHERE id = $1", [itemId]);
  if (categoryId) {
    await pool.query("DELETE FROM inventory_categories WHERE id = $1", [categoryId]);
  }
}

describe("inventory materials endpoints", () => {
  test("creates an item with raw-material fields", async () => {
    const suffix = Date.now();
    const catRes = await request(app)
      .post("/api/inventory/categories")
      .set(auth())
      .send({ name: "Cat" + suffix, material_type: "food" });
    expect(catRes.status).toBe(201);
    const categoryId = catRes.body.category.id;

    const res = await request(app)
      .post("/api/inventory")
      .set(auth())
      .send({
        name: "Mat " + suffix,
        sku: "M" + suffix,
        unit: "kg",
        quantity: 3,
        min_quantity: 1,
        unit_cost: 12,
        yield_pct: 80,
        purchase_unit: "kg",
        conversion_factor: 1,
        material_type: "packaging",
        category_id: categoryId,
        status: "active",
        estimated_monthly_usage: 7,
        branch_id: branchId,
      });
    expect(res.status).toBe(201);
    expect(res.body.item.material_type).toBe("packaging");
    expect(res.body.item.status).toBe("active");
    expect(res.body.item.category_id).toBe(categoryId);

    await cleanupItem(res.body.item.id, categoryId);
  });

  test("rejects invalid filter values", async () => {
    const cases = [
      "/api/inventory?status=bogus",
      "/api/inventory?material_type=liquid",
      "/api/inventory?alert=high",
      "/api/inventory?sort=foo",
      "/api/inventory?order=sideways",
    ];
    for (const url of cases) {
      const res = await request(app).get(url).set(auth());
      expect(res.status).toBe(400);
    }
  });

  test("updates an archived item", async () => {
    const suffix = Date.now();
    const create = await request(app)
      .post("/api/inventory")
      .set(auth())
      .send({ name: "Arch " + suffix, unit: "pcs", quantity: 0, branch_id: branchId });
    expect(create.status).toBe(201);
    const id = create.body.item.id;

    const archive = await request(app)
      .patch(`/api/inventory/${id}`)
      .set(auth())
      .send({ status: "archived" });
    expect(archive.status).toBe(200);

    const upd = await request(app)
      .patch(`/api/inventory/${id}`)
      .set(auth())
      .send({ estimated_monthly_usage: 4 });
    expect(upd.status).toBe(200);

    await cleanupItem(id, null);
  });

  test("kpi endpoint returns counts", async () => {
    const res = await request(app).get("/api/inventory/materials/kpi").set(auth());
    expect(res.status).toBe(200);
    expect(typeof res.body.total).toBe("number");
    expect(typeof res.body.total_value).toBe("number");
  });

  test("PAR option A: monthly usage alone does not mark low stock", async () => {
    const suffix = Date.now();
    const create = await request(app)
      .post("/api/inventory")
      .set(auth())
      .send({
        name: "ParA " + suffix,
        unit: "kg",
        quantity: 5,
        min_quantity: 0,
        estimated_monthly_usage: 7,
        branch_id: branchId,
      });
    expect(create.status).toBe(201);
    const id = create.body.item.id;

    const list = await request(app)
      .get("/api/inventory?alert=low")
      .set(auth());
    expect(list.status).toBe(200);
    const found = (list.body.items || []).some((x) => x.id === id);
    expect(found).toBe(false);

    await cleanupItem(id, null);
  });

  test("pack size is required when purchase unit is can or carton", async () => {
    const suffix = Date.now();
    const missing = await request(app)
      .post("/api/inventory")
      .set(auth())
      .send({ name: "CanNoPack " + suffix, unit: "pcs", purchase_unit: "can", quantity: 0, branch_id: branchId });
    expect(missing.status).toBe(400);
    expect(missing.body.error.message).toContain("pack_size");

    const bad = await request(app)
      .post("/api/inventory")
      .set(auth())
      .send({ name: "CartonBadPack " + suffix, unit: "pcs", purchase_unit: "carton", pack_size: 0, quantity: 0, branch_id: branchId });
    expect(bad.status).toBe(400);

    const ok = await request(app)
      .post("/api/inventory")
      .set(auth())
      .send({ name: "CartonOk " + suffix, unit: "pcs", purchase_unit: "carton", pack_size: 24, quantity: 0, branch_id: branchId });
    expect(ok.status).toBe(201);
    expect(Number(ok.body.item.pack_size)).toBe(24);

    const cleared = await request(app)
      .patch(`/api/inventory/${ok.body.item.id}`)
      .set(auth())
      .send({ pack_size: null });
    expect(cleared.status).toBe(400);

    await cleanupItem(ok.body.item.id, null);
  });

  test("unit and conversion factor are locked when stock exists", async () => {
    const suffix = Date.now();
    const create = await request(app)
      .post("/api/inventory")
      .set(auth())
      .send({
        name: "LockStock " + suffix,
        unit: "kg",
        purchase_unit: "kg",
        conversion_factor: 1,
        quantity: 5,
        branch_id: branchId,
      });
    expect(create.status).toBe(201);
    const id = create.body.item.id;

    const unitChange = await request(app)
      .patch(`/api/inventory/${id}`)
      .set(auth())
      .send({ unit: "g" });
    expect(unitChange.status).toBe(409);
    expect(unitChange.body.error.message).toContain("unit");

    const factorChange = await request(app)
      .patch(`/api/inventory/${id}`)
      .set(auth())
      .send({ conversion_factor: 2 });
    expect(factorChange.status).toBe(409);

    const purchaseChange = await request(app)
      .patch(`/api/inventory/${id}`)
      .set(auth())
      .send({ purchase_unit: "g" });
    expect(purchaseChange.status).toBe(409);

    // Same unit values (as the edit form sends) must not block other edits.
    const sameValues = await request(app)
      .patch(`/api/inventory/${id}`)
      .set(auth())
      .send({ name: "LockStockEdit " + suffix, unit: "kg", purchase_unit: "kg", conversion_factor: 1 });
    expect(sameValues.status).toBe(200);

    await cleanupItem(id, null);

    // With zero stock the unit can change.
    const empty = await request(app)
      .post("/api/inventory")
      .set(auth())
      .send({ name: "NoStock " + suffix, unit: "kg", purchase_unit: "kg", conversion_factor: 1, quantity: 0, branch_id: branchId });
    expect(empty.status).toBe(201);
    const emptyChange = await request(app)
      .patch(`/api/inventory/${empty.body.item.id}`)
      .set(auth())
      .send({ unit: "g", conversion_factor: 2 });
    expect(emptyChange.status).toBe(200);

    await cleanupItem(empty.body.item.id, null);
  });

  test("category CRUD", async () => {
    const suffix = Date.now();
    const create = await request(app)
      .post("/api/inventory/categories")
      .set(auth())
      .send({ name: "C" + suffix, material_type: "packaging", sort_order: 2 });
    expect(create.status).toBe(201);
    const id = create.body.category.id;

    const list = await request(app).get("/api/inventory/categories").set(auth());
    expect(list.status).toBe(200);
    expect(list.body.categories.some((c) => c.id === id)).toBe(true);

    const del = await request(app).delete(`/api/inventory/categories/${id}`).set(auth());
    expect(del.status).toBe(200);
  });

  test("archive blocked when item used in recipe", async () => {
    const suffix = Date.now();
    const itemRes = await request(app)
      .post("/api/inventory")
      .set(auth())
      .send({ name: "RecIng " + suffix, unit: "kg", quantity: 0, branch_id: branchId });
    expect(itemRes.status).toBe(201);
    const itemId = itemRes.body.item.id;

    // create a menu item to attach usage
    await request(app)
      .post("/api/menu/categories")
      .set(auth())
      .send({ name: "TmpCat " + suffix });
    // menu category may not exist endpoint; instead use inventory usage directly with a menu item from seed
    const menuItems = await pool.query(
      "SELECT id FROM menu_items WHERE restaurant_id = $1 LIMIT 1",
      [RESTAURANT_ID]
    );
    if (menuItems.rows.length) {
      await pool.query(
        "INSERT INTO inventory_usage (restaurant_id, menu_item_id, inventory_item_id, qty_per_unit) VALUES ($1, $2, $3, 1)",
        [RESTAURANT_ID, menuItems.rows[0].id, itemId]
      );
      const archive = await request(app)
        .patch(`/api/inventory/${itemId}`)
        .set(auth())
        .send({ status: "archived" });
      expect(archive.status).toBe(409);
      await pool.query("DELETE FROM inventory_usage WHERE inventory_item_id = $1", [itemId]);
    }

    await cleanupItem(itemId, null);
  });
});
