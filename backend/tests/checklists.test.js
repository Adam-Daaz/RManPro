"use strict";

/**
 * Opening and closing checklists, tied to the shift and enforced by the server.
 *
 * The test uses its own restaurant so its mandatory closing line cannot stop
 * another suite from closing a shift.
 */

const request = require("supertest");
const app = require("../src/app");
const { adminPool } = require("./helpers/db");
const pool = adminPool; // fixture queries use the owner role; the app uses rman_app

const RESTAURANT = "a0000000-0000-0000-0000-0000000000c1";
const ADMIN_ID = "b0000000-0000-0000-0000-0000000000c1";
const CASHIER_ID = "b0000000-0000-0000-0000-0000000000c2";
const ADMIN_HASH = "$2b$10$z07s7V8PUuBwal5UzEU2BuFu/Ddsw1f6Q0JGth1bknch7NpNnxSpy";

let adminToken;
let cashierToken;
let shiftId;
let openingRun;
let closingRun;
let closingOptionalId;
// A run copies the template, so the line the cashier ticks has its own id.
let openingRunItemId;
let closingRunMandatoryId;
let closingRunOptionalId;

const auth = (token) => ({ Authorization: `Bearer ${token}` });

async function login(phone) {
  const res = await request(app).post("/api/auth/login").send({ phone, password: "Admin@1234" });
  if (res.status !== 200) throw new Error(`login failed for ${phone}: ${res.status}`);
  return res.body.access_token;
}

const runOf = (runs, kind) => runs.find((r) => r.kind === kind);
const itemOf = (run, label) => run.items.find((i) => i.label === label);

beforeAll(async () => {
  await pool.query("SELECT 1");

  // This suite owns its restaurant, so a previous run must not change what it
  // sees: start from no lists and no open shift.
  await pool.query("DELETE FROM checklists WHERE restaurant_id = $1", [RESTAURANT]);
  await pool.query("DELETE FROM shifts WHERE restaurant_id = $1", [RESTAURANT]);

  await pool.query(
    `INSERT INTO restaurants (id, name, legal_name, vat_number, cr_number, phone, address,
                              timezone, tax_mode, tax_rate, service_charge_rate, is_active)
     VALUES ($1, 'مطعم القوائم', 'مطعم القوائم', '3000000000000c1', '1010000002',
             '0110000002', 'الرياض', 'Asia/Riyadh', 'inclusive', 0.15, 0, TRUE)
     ON CONFLICT (id) DO NOTHING`,
    [RESTAURANT]
  );
  await pool.query(
    `INSERT INTO staff (id, restaurant_id, name, phone, role, password_hash, monthly_salary, hired_at)
     VALUES ($1, $4, 'مدير القوائم', '0507777777', 'admin', $3, 9000, '2025-01-01'),
            ($2, $4, 'كاشير القوائم', '0507777778', 'cashier', $3, 3000, '2025-01-01')
     ON CONFLICT (id) DO NOTHING`,
    [ADMIN_ID, CASHIER_ID, ADMIN_HASH, RESTAURANT]
  );

  adminToken = await login("0507777777");
  cashierToken = await login("0507777778");
});

afterAll(async () => {
  await pool.end();
});

describe("checklist templates", () => {
  it("creates the opening and closing lists on first read", async () => {
    const res = await request(app).get("/api/checklists").set(auth(cashierToken));
    expect(res.status).toBe(200);
    expect(res.body.checklists.map((c) => c.kind).sort()).toEqual(["closing", "opening"]);

    const opening = res.body.checklists.find((c) => c.kind === "opening");
    const closing = res.body.checklists.find((c) => c.kind === "closing");
    expect(opening.items).toEqual([]);
    expect(closing.items).toEqual([]);
  });

  it("lets only a manager add a line, and keeps a cashier out", async () => {
    const lists = await request(app).get("/api/checklists").set(auth(adminToken));
    const opening = lists.body.checklists.find((c) => c.kind === "opening");
    const closing = lists.body.checklists.find((c) => c.kind === "closing");

    const denied = await request(app)
      .post(`/api/checklists/${opening.id}/items`)
      .set(auth(cashierToken))
      .send({ label: "محاولة" });
    expect(denied.status).toBe(403);

    const openingItem = await request(app)
      .post(`/api/checklists/${opening.id}/items`)
      .set(auth(adminToken))
      .send({ label: "فتح الثلاجة", label_en: "Fridge on", is_mandatory: true, sort_order: 1 });
    expect(openingItem.status).toBe(201);

    const closingOne = await request(app)
      .post(`/api/checklists/${closing.id}/items`)
      .set(auth(adminToken))
      .send({ label: "تنظيف الماكينة", label_en: "Clean the machine", is_mandatory: true, sort_order: 1 });
    expect(closingOne.status).toBe(201);

    const closingTwo = await request(app)
      .post(`/api/checklists/${closing.id}/items`)
      .set(auth(adminToken))
      .send({ label: "إطفاء الأنوار", label_en: "Lights off", sort_order: 2 });
    expect(closingTwo.status).toBe(201);
    closingOptionalId = closingTwo.body.item.id;
  });
});

describe("checklists tied to a shift", () => {
  it("starts both runs when the shift opens", async () => {
    const opened = await request(app)
      .post("/api/shifts/open")
      .set(auth(cashierToken))
      .send({ opening_cash: 500 });
    expect(opened.status).toBe(201);
    shiftId = opened.body.shift.id;

    const res = await request(app).get(`/api/checklists/shift/${shiftId}`).set(auth(cashierToken));
    expect(res.status).toBe(200);
    expect(res.body.runs).toHaveLength(2);

    openingRun = runOf(res.body.runs, "opening");
    closingRun = runOf(res.body.runs, "closing");
    expect(openingRun.status).toBe("open");
    expect(itemOf(openingRun, "فتح الثلاجة").is_mandatory).toBe(true);
    expect(closingRun.items).toHaveLength(2);
    openingRunItemId = itemOf(openingRun, "فتح الثلاجة").id;
    closingRunMandatoryId = itemOf(closingRun, "تنظيف الماكينة").id;
    closingRunOptionalId = itemOf(closingRun, "إطفاء الأنوار").id;
  });

  it("refuses to complete a run while a mandatory line is unticked", async () => {
    const res = await request(app)
      .post(`/api/checklists/runs/${openingRun.id}/complete`)
      .set(auth(cashierToken));
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("mandatory_incomplete");
    expect(res.body.error.missing_items).toEqual(["فتح الثلاجة"]);
  });

  it("completes the run after the tick, and reopens it when unticked", async () => {
    const tick = await request(app)
      .patch(`/api/checklists/runs/${openingRun.id}/items/${openingRunItemId}`)
      .set(auth(cashierToken))
      .send({ is_checked: true });
    expect(tick.status).toBe(200);
    expect(tick.body.status).toBe("complete");
    expect(tick.body.item.checked_by).toBe(CASHIER_ID);

    const done = await request(app)
      .post(`/api/checklists/runs/${openingRun.id}/complete`)
      .set(auth(cashierToken));
    expect(done.status).toBe(200);
    expect(done.body.run.status).toBe("complete");

    const untick = await request(app)
      .patch(`/api/checklists/runs/${openingRun.id}/items/${openingRunItemId}`)
      .set(auth(cashierToken))
      .send({ is_checked: false });
    expect(untick.status).toBe(200);
    expect(untick.body.status).toBe("open");

    await request(app)
      .patch(`/api/checklists/runs/${openingRun.id}/items/${openingRunItemId}`)
      .set(auth(cashierToken))
      .send({ is_checked: true });
  });

  it("refuses to close the shift until the closing list is complete", async () => {
    const blocked = await request(app)
      .post(`/api/shifts/${shiftId}/close`)
      .set(auth(cashierToken))
      .send({ counted_cash: 500 });
    expect(blocked.status).toBe(409);
    expect(blocked.body.error.code).toBe("checklist_incomplete");
    expect(blocked.body.error.missing_items).toEqual(["تنظيف الماكينة"]);

    const tickOptional = await request(app)
      .patch(`/api/checklists/runs/${closingRun.id}/items/${closingRunOptionalId}`)
      .set(auth(cashierToken))
      .send({ is_checked: false, remarks: "غرفة المخزن" });
    expect(tickOptional.status).toBe(200);
    expect(tickOptional.body.status).toBe("open");

    const stillBlocked = await request(app)
      .post(`/api/shifts/${shiftId}/close`)
      .set(auth(cashierToken))
      .send({ counted_cash: 500 });
    expect(stillBlocked.status).toBe(409);
    expect(stillBlocked.body.error.code).toBe("checklist_incomplete");
  });

  it("closes the shift after the mandatory closing line is ticked", async () => {
    const tick = await request(app)
      .patch(`/api/checklists/runs/${closingRun.id}/items/${closingRunMandatoryId}`)
      .set(auth(cashierToken))
      .send({ is_checked: true });
    expect(tick.status).toBe(200);
    expect(tick.body.status).toBe("complete");

    // A line added to the template now must not stop a shift already running:
    // the gate reads the run's own lines, not today's template.
    const lists = await request(app).get("/api/checklists").set(auth(adminToken));
    const closing = lists.body.checklists.find((c) => c.kind === "closing");
    const late = await request(app)
      .post(`/api/checklists/${closing.id}/items`)
      .set(auth(adminToken))
      .send({ label: "بند أضيف لاحقًا", is_mandatory: true, sort_order: 3 });
    expect(late.status).toBe(201);
    const lateItemId = late.body.item.id;

    const closed = await request(app)
      .post(`/api/shifts/${shiftId}/close`)
      .set(auth(cashierToken))
      .send({ counted_cash: 500 });
    expect(closed.status).toBe(200);
    expect(closed.body.shift.status).toBe("closed");

    // The late line stays in the template but never reaches a run already made.
    const nextRuns = await request(app)
      .get(`/api/checklists/shift/${shiftId}`)
      .set(auth(adminToken));
    expect(nextRuns.status).toBe(200);
    expect(
      runOf(nextRuns.body.runs, "closing").items.some((i) => i.id === lateItemId)
    ).toBe(false);
  });

  it("hides a line from the template without touching the finished run", async () => {
    const hidden = await request(app)
      .delete(`/api/checklists/items/${closingOptionalId}`)
      .set(auth(adminToken));
    expect(hidden.status).toBe(200);
    expect(hidden.body.item.is_active).toBe(false);

    const list = await request(app).get("/api/checklists").set(auth(adminToken));
    const closing = list.body.checklists.find((c) => c.kind === "closing");
    expect(closing.items.find((i) => i.id === closingOptionalId).is_active).toBe(false);

    const runs = await request(app).get(`/api/checklists/shift/${shiftId}`).set(auth(adminToken));
    expect(runOf(runs.body.runs, "closing").items).toHaveLength(2);
  });
});
