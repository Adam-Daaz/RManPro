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

async function cleanupItem(id) {
  if (!id) return;
  await pool.query("DELETE FROM inventory_transactions WHERE inventory_item_id = $1", [id]);
  await pool.query("DELETE FROM inventory_lots WHERE inventory_item_id = $1", [id]);
  await pool.query("DELETE FROM inventory_stock WHERE inventory_item_id = $1", [id]);
  await pool.query("DELETE FROM inventory_items WHERE id = $1", [id]);
}

describe("materials API aliases and import", () => {
  test("lists materials with facets through the materials alias", async () => {
    const res = await request(app).get("/api/inventory/materials").set(auth());
    expect(res.status).toBe(200);
    expect(Array.isArray(res.body.items)).toBe(true);
    expect(res.body.facets).toBeTruthy();
    expect(typeof res.body.facets.type).toBe("object");
    expect(typeof res.body.facets.status).toBe("object");
  });

  test("returns movements for one material with filters", async () => {
    const suffix = Date.now();
    const created = await request(app)
      .post("/api/inventory/materials")
      .set(auth())
      .send({ name: "MovItem " + suffix, unit: "kg", quantity: 5, unit_cost: 10, branch_id: branchId });
    expect(created.status).toBe(201);
    const id = created.body.item.id;

    const mv = await request(app)
      .get(`/api/inventory/materials/${id}/movements?limit=10`)
      .set(auth());
    expect(mv.status).toBe(200);
    expect(Array.isArray(mv.body.transactions)).toBe(true);
    expect(mv.body.transactions.length).toBeGreaterThan(0);
    expect(mv.body.transactions[0].inventory_item_id).toBe(id);

    const badType = await request(app)
      .get(`/api/inventory/materials/${id}/movements?type=bogus`)
      .set(auth());
    expect(badType.status).toBe(400);

    await cleanupItem(id);
  });

  test("previews and commits material import rows", async () => {
    const suffix = Date.now();
    const name = "ImportItem " + suffix;
    const rows = [
      { name, unit: "kg", material_type: "food", unit_cost: "12.5", conversion_factor: "1", yield_pct: "100", status: "active" },
      { name: "", unit: "kg" },
      { name: "BadPack " + suffix, unit: "pcs", purchase_unit: "carton", pack_size: "" },
    ];

    const preview = await request(app)
      .post("/api/inventory/materials/import")
      .set(auth())
      .send({ rows, commit: false });
    expect(preview.status).toBe(200);
    expect(preview.body.total).toBe(3);
    expect(preview.body.valid_count).toBe(1);
    expect(preview.body.invalid_count).toBe(2);
    expect(preview.body.preview[0].valid).toBe(true);
    expect(preview.body.preview[1].errors.length).toBeGreaterThan(0);

    const commit = await request(app)
      .post("/api/inventory/materials/import")
      .set(auth())
      .send({ rows, commit: true, branch_id: branchId });
    expect(commit.status).toBe(200);
    expect(commit.body.created).toBe(1);
    expect(commit.body.failed).toBeGreaterThanOrEqual(1);

    const list = await request(app).get("/api/inventory/materials?q=" + encodeURIComponent(name)).set(auth());
    expect(list.status).toBe(200);
    const imported = list.body.items.find((i) => i.name === name);
    expect(imported).toBeTruthy();

    // A second commit of the same row is a duplicate, not a second item.
    const again = await request(app)
      .post("/api/inventory/materials/import")
      .set(auth())
      .send({ rows: [rows[0]], commit: true, branch_id: branchId });
    expect(again.status).toBe(200);
    expect(again.body.created).toBe(0);
    expect(again.body.failed).toBe(1);

    await cleanupItem(imported.id);
  });

  test("downloads the import template CSV", async () => {
    const res = await request(app).get("/api/inventory/materials/import/template").set(auth());
    expect(res.status).toBe(200);
    expect(res.headers["content-type"]).toMatch(/text\/csv/);
    expect(res.text.split("\n")[0]).toContain("material_type");
  });

  test("updates and deletes through the materials alias", async () => {
    const suffix = Date.now();
    const created = await request(app)
      .post("/api/inventory/materials")
      .set(auth())
      .send({ name: "AliasItem " + suffix, unit: "kg", quantity: 0, branch_id: branchId });
    expect(created.status).toBe(201);
    const id = created.body.item.id;

    const patch = await request(app)
      .patch(`/api/inventory/materials/${id}`)
      .set(auth())
      .send({ estimated_monthly_usage: 3 });
    expect(patch.status).toBe(200);

    const del = await request(app).delete(`/api/inventory/materials/${id}`).set(auth());
    expect(del.status).toBe(200);
  });
});
