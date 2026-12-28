"use strict";

/**
 * Item 7 of the hardening plan: the authorization matrix on a real PostgreSQL.
 *
 * Three things are locked here:
 *   1. role x route  — every protected route is called with no token and with
 *      each seeded role; the guard alone decides 401/403, so a route that
 *      forgets `authorizeRoles` shows up immediately.
 *   2. restaurant    — a second restaurant must never read or mutate the first
 *      restaurant's orders, payments, refunds, print jobs, tables or menu.
 *   3. refund caps   — a cashier cannot clear a refund above the ceiling, and
 *      nobody can approve the refund they created (except an admin, which is
 *      the documented single-operator escape hatch).
 *
 * Requires a migrated + seeded database (DATABASE_URL, see tests/setup-env.js).
 */

const request = require("supertest");
const app = require("../src/app");
const { adminPool } = require("./helpers/db");
const pool = adminPool; // fixture queries use the owner role; the app uses rman_app

const RESTAURANT_A = "a0000000-0000-0000-0000-000000000001";
const RESTAURANT_B = "a0000000-0000-0000-0000-0000000000b1";
const ADMIN_B_ID = "b0000000-0000-0000-0000-0000000000b1";
// Seed hash for "Admin@1234"; cashier/waiter/chef/driver use PIN 123456.
const ADMIN_HASH = "$2b$10$z07s7V8PUuBwal5UzEU2BuFu/Ddsw1f6Q0JGth1bknch7NpNnxSpy";
const MISSING_ID = "00000000-0000-0000-0000-0000000000ff";

const ALL_ROLES = ["admin", "manager", "cashier", "waiter", "chef", "driver"];
const MGMT = ["admin", "manager"];
const POS = ["admin", "manager", "cashier", "waiter"];
const MONEY = ["admin", "manager", "cashier"];

const tokens = {};
let tableA;
let itemA;

const auth = (token) => ({ Authorization: `Bearer ${token}` });

async function login(phone, password) {
  const res = await request(app).post("/api/auth/login").send({ phone, password });
  if (res.status !== 200) {
    throw new Error(`login failed for ${phone}: ${res.status} ${JSON.stringify(res.body)}`);
  }
  return res.body.access_token;
}

/** Create an order in restaurant A, take it to `preparing`, and pay `total` cash. */
async function paidOrder(total) {
  const created = await request(app)
    .post("/api/orders")
    .set(auth(tokens.admin))
    .send({ table_id: tableA, items: [{ menu_item_id: itemA, quantity: 1, unit_price: total }] });
  expect(created.status).toBe(201);
  const id = created.body.order.id;

  for (const status of ["confirmed", "preparing"]) {
    const moved = await request(app)
      .patch(`/api/orders/${id}/status`)
      .set(auth(tokens.admin))
      .send({ status });
    expect(moved.status).toBe(200);
  }

  const paid = await request(app)
    .post(`/api/orders/${id}/payments`)
    .set(auth(tokens.admin))
    .send({ amount: total, payment_method: "cash" });
  expect(paid.status).toBe(200);
  return id;
}

beforeAll(async () => {
  await pool.query("SELECT 1");

  // A second tenant with its own admin, so cross-tenant checks use the real
  // login path instead of a hand-made token.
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

  tokens.admin = await login("0501111111", "Admin@1234");
  tokens.manager = await login("0502222222", "Admin@1234");
  tokens.cashier = await login("0503333333", "123456");
  tokens.waiter = await login("0504444444", "123456");
  tokens.driver = await login("0505555555", "123456");
  tokens.chef = await login("0506666666", "123456");
  tokens.otherRestaurant = await login("0509999999", "Admin@1234");

  const table = await pool.query(
    "SELECT id FROM tables WHERE restaurant_id = $1 ORDER BY table_number LIMIT 1",
    [RESTAURANT_A]
  );
  tableA = table.rows[0].id;
  const item = await pool.query(
    "SELECT id FROM menu_items WHERE restaurant_id = $1 ORDER BY sort_order LIMIT 1",
    [RESTAURANT_A]
  );
  itemA = item.rows[0].id;
});

afterAll(async () => {
  await pool.end();
});

// ── 1. role x route ─────────────────────────────────────────────────────────
// Every entry lists the roles the router itself admits. Anonymous must always
// get 401; a role outside the list must always get 403; a listed role must get
// past both guards (whatever the controller then answers about the payload).
const ROUTES = [
  { method: "get", path: "/api/auth/me", roles: ALL_ROLES },
  { method: "post", path: "/api/auth/logout", roles: ALL_ROLES },

  { method: "get", path: "/api/orders", roles: ["admin", "manager", "cashier", "waiter", "chef"] },
  { method: "post", path: "/api/orders", roles: POS },
  { method: "patch", path: `/api/orders/${MISSING_ID}/status`, roles: ["admin", "manager", "cashier", "waiter", "chef"], body: { status: "confirmed" } },
  { method: "get", path: `/api/orders/${MISSING_ID}/status-history`, roles: ["admin", "manager", "cashier", "waiter", "chef"] },
  { method: "get", path: `/api/orders/${MISSING_ID}/invoice`, roles: MONEY },
  { method: "post", path: `/api/orders/${MISSING_ID}/invoice/issue`, roles: MONEY },
  { method: "post", path: `/api/orders/${MISSING_ID}/credit-note`, roles: MGMT },

  { method: "post", path: `/api/orders/${MISSING_ID}/payments`, roles: MONEY },
  { method: "get", path: `/api/orders/${MISSING_ID}/payments`, roles: MONEY },
  { method: "post", path: `/api/orders/${MISSING_ID}/refund`, roles: MONEY },
  { method: "get", path: "/api/refunds", roles: MONEY },
  { method: "patch", path: `/api/refunds/${MISSING_ID}/approve`, roles: MGMT },

  { method: "post", path: `/api/orders/${MISSING_ID}/splits`, roles: MONEY },
  { method: "get", path: `/api/orders/${MISSING_ID}/splits`, roles: POS },
  { method: "post", path: `/api/orders/${MISSING_ID}/splits/${MISSING_ID}/pay`, roles: MONEY },
  { method: "delete", path: `/api/orders/${MISSING_ID}/splits/${MISSING_ID}`, roles: MONEY },

  { method: "post", path: "/api/discounts", roles: MONEY },
  { method: "get", path: "/api/discounts", roles: POS },
  { method: "get", path: "/api/discounts/validate", roles: MONEY },
  { method: "post", path: `/api/orders/${MISSING_ID}/discounts`, roles: MONEY },
  { method: "delete", path: `/api/orders/${MISSING_ID}/discounts/${MISSING_ID}`, roles: MONEY },

  { method: "post", path: "/api/print/jobs", roles: ALL_ROLES },
  { method: "get", path: "/api/print/health", roles: ["admin", "manager", "cashier", "chef"] },
  { method: "get", path: "/api/invoices", roles: MONEY },
  { method: "get", path: `/api/invoices/${MISSING_ID}/deliveries`, roles: MONEY },
  { method: "get", path: `/api/invoices/${MISSING_ID}/qr`, roles: MONEY },
  { method: "post", path: `/api/invoices/${MISSING_ID}/retry`, roles: MGMT },
  { method: "post", path: "/api/invoices/process-retries", roles: MGMT },
  { method: "get", path: "/api/print/jobs", roles: ["admin", "manager", "cashier", "chef"] },
  { method: "get", path: `/api/print/jobs/${MISSING_ID}`, roles: ["admin", "manager", "cashier", "chef"] },
  { method: "patch", path: `/api/print/jobs/${MISSING_ID}`, roles: MONEY },
  { method: "post", path: `/api/print/jobs/${MISSING_ID}/retry`, roles: MONEY },
  { method: "get", path: "/api/print/recovery", roles: ["admin", "manager", "cashier", "chef"] },
  { method: "post", path: "/api/print/recovery", roles: MONEY },

  { method: "get", path: "/api/reports/kpis", roles: MGMT },
  { method: "get", path: "/api/reports/sales", roles: MGMT },
  { method: "get", path: "/api/reports/top-items", roles: MGMT },
  { method: "get", path: "/api/reports/payment-breakdown", roles: MGMT },
  { method: "get", path: "/api/reports/hourly", roles: MGMT },
  { method: "get", path: "/api/reports/order-types", roles: MGMT },
  { method: "get", path: "/api/dashboard/overview", roles: MGMT },
  { method: "get", path: "/api/dashboard/recent-orders", roles: MGMT },

  { method: "get", path: "/api/monitoring/overview", roles: MGMT },
  { method: "get", path: "/api/monitoring/errors", roles: MGMT },

  { method: "get", path: "/api/tables", roles: POS },
  { method: "patch", path: `/api/tables/${MISSING_ID}`, roles: POS, body: { status: "free" } },

  // Every signed-in role may read the branch list (the POS selector needs it);
  // non-management roles only receive active branches.
  { method: "get", path: "/api/branches", roles: ALL_ROLES },
  { method: "post", path: "/api/branches", roles: ["admin"] },
  { method: "patch", path: `/api/branches/${MISSING_ID}`, roles: MGMT },
  { method: "get", path: "/api/reports/by-branch", roles: MGMT },
  { method: "get", path: "/api/reports/sla", roles: MGMT },
  { method: "get", path: "/api/audit", roles: ["admin", "manager"] },
  // The catalog is menu data: every signed-in role reads it, like /api/menu.
  { method: "get", path: "/api/sync/catalog", roles: ALL_ROLES },
  {
    method: "post",
    path: "/api/sync/orders",
    roles: MONEY,
    body: { batch_id: MISSING_ID, orders: [] },
  },
  {
    method: "get",
    path: "/api/checklists",
    roles: ["admin", "manager", "cashier", "waiter", "chef"],
  },
  { method: "post", path: `/api/checklists/${MISSING_ID}/items`, roles: MGMT },
  { method: "patch", path: `/api/checklists/items/${MISSING_ID}`, roles: MGMT },
  { method: "delete", path: `/api/checklists/items/${MISSING_ID}`, roles: MGMT },
  {
    method: "get",
    path: `/api/checklists/shift/${MISSING_ID}`,
    roles: ["admin", "manager", "cashier", "waiter", "chef"],
  },
  {
    method: "patch",
    path: `/api/checklists/runs/${MISSING_ID}/items/${MISSING_ID}`,
    roles: ["admin", "manager", "cashier", "waiter", "chef"],
    body: { is_checked: true },
  },
  {
    method: "post",
    path: `/api/checklists/runs/${MISSING_ID}/complete`,
    roles: ["admin", "manager", "cashier", "waiter", "chef"],
  },

  { method: "get", path: "/api/shifts/current", roles: MONEY },
  { method: "get", path: "/api/shifts", roles: MONEY },
  { method: "post", path: "/api/shifts/open", roles: MONEY },
  { method: "post", path: `/api/shifts/${MISSING_ID}/close`, roles: MONEY },
  { method: "get", path: `/api/shifts/${MISSING_ID}/orders`, roles: MONEY },
  { method: "get", path: `/api/shifts/${MISSING_ID}/cash-movements`, roles: MONEY },
  { method: "post", path: `/api/shifts/${MISSING_ID}/cash-movements`, roles: MONEY },
  { method: "get", path: "/api/shifts/report/differences", roles: ["admin", "manager"] },

  { method: "get", path: "/api/staff", roles: MGMT },
  { method: "post", path: "/api/staff", roles: MGMT },
  { method: "patch", path: `/api/staff/${MISSING_ID}`, roles: MGMT },
  { method: "delete", path: `/api/staff/${MISSING_ID}`, roles: MGMT },
  { method: "get", path: "/api/staff/payroll", roles: MGMT },
  { method: "get", path: "/api/staff/schedules", roles: ALL_ROLES },
  { method: "post", path: "/api/staff/schedules", roles: MGMT },
  { method: "delete", path: `/api/staff/schedules/${MISSING_ID}`, roles: MGMT },
  { method: "get", path: `/api/staff/${MISSING_ID}/attendance`, roles: MGMT },
  // Any signed-in user may reach these; the controller then limits them to
  // their own staff row (or management), so only the 401 boundary is checked.
  { method: "post", path: `/api/staff/${MISSING_ID}/check-in`, roles: ALL_ROLES, resourceScoped: true },
  { method: "post", path: `/api/staff/${MISSING_ID}/check-out`, roles: ALL_ROLES, resourceScoped: true },

  { method: "get", path: "/api/customers", roles: ALL_ROLES },
  { method: "post", path: "/api/customers", roles: ALL_ROLES },
  { method: "get", path: `/api/customers/${MISSING_ID}`, roles: ALL_ROLES },
  { method: "patch", path: `/api/customers/${MISSING_ID}`, roles: ALL_ROLES },
  { method: "get", path: `/api/customers/${MISSING_ID}/orders`, roles: ALL_ROLES },
  { method: "post", path: `/api/customers/${MISSING_ID}/loyalty`, roles: MONEY },

  { method: "get", path: "/api/inventory", roles: MGMT },
  { method: "get", path: "/api/inventory/alerts", roles: MGMT },
  { method: "get", path: "/api/inventory/reorder", roles: MGMT },
  { method: "get", path: "/api/inventory/forecast", roles: MGMT },
  { method: "get", path: "/api/inventory/suggestions", roles: MGMT },
  { method: "post", path: "/api/inventory/suggestions/order", roles: MGMT },
  { method: "get", path: "/api/inventory/transactions", roles: MGMT },
  { method: "post", path: "/api/inventory/transactions", roles: MGMT },
  { method: "get", path: "/api/inventory/usage", roles: MGMT },
  { method: "post", path: "/api/inventory/usage", roles: MGMT },
  { method: "delete", path: `/api/inventory/usage/${MISSING_ID}`, roles: MGMT },

  { method: "get", path: "/api/menu", roles: ALL_ROLES },
  { method: "post", path: "/api/menu/categories", roles: MGMT },
  { method: "patch", path: `/api/menu/categories/${MISSING_ID}`, roles: MGMT },
  { method: "delete", path: `/api/menu/categories/${MISSING_ID}`, roles: MGMT },
  { method: "post", path: "/api/menu/items", roles: MGMT },
  { method: "patch", path: `/api/menu/items/${MISSING_ID}`, roles: MGMT },
  { method: "delete", path: `/api/menu/items/${MISSING_ID}`, roles: MGMT },
  {
    method: "patch",
    path: `/api/menu/items/${MISSING_ID}/availability`,
    roles: ["admin", "manager", "cashier", "waiter", "chef"],
    body: { is_available: false },
  },
  { method: "post", path: "/api/menu/modifier-groups", roles: MGMT },
  { method: "patch", path: `/api/menu/modifier-groups/${MISSING_ID}`, roles: MGMT },
  { method: "delete", path: `/api/menu/modifier-groups/${MISSING_ID}`, roles: MGMT },
  { method: "post", path: `/api/menu/modifier-groups/${MISSING_ID}/modifiers`, roles: MGMT },
  { method: "patch", path: `/api/menu/modifiers/${MISSING_ID}`, roles: MGMT },
  { method: "post", path: `/api/menu/items/${MISSING_ID}/combo`, roles: MGMT },

  { method: "get", path: "/api/delivery/orders", roles: MONEY },
  { method: "get", path: `/api/delivery/orders/${MISSING_ID}`, roles: MONEY },
  { method: "get", path: "/api/delivery/drivers", roles: MONEY },
  { method: "get", path: "/api/delivery/my-orders", roles: ALL_ROLES },
  { method: "post", path: `/api/delivery/${MISSING_ID}/assign`, roles: MONEY },
  { method: "patch", path: `/api/delivery/${MISSING_ID}/status`, roles: ["admin", "manager", "cashier", "driver"] },

  { method: "get", path: "/api/settings/email-schedules", roles: MGMT },
  { method: "post", path: "/api/settings/email-schedules", roles: MGMT },
  { method: "patch", path: `/api/settings/email-schedules/${MISSING_ID}`, roles: MGMT },
  { method: "delete", path: `/api/settings/email-schedules/${MISSING_ID}`, roles: MGMT },
  { method: "post", path: `/api/settings/email-schedules/${MISSING_ID}/run`, roles: MGMT },
];

const matrixCases = ROUTES.flatMap((route) =>
  ["anonymous", ...ALL_ROLES].map((role) => ({ ...route, role }))
);

describe("role x route authorization matrix", () => {
  it.each(matrixCases)("$method $path — $role", async ({ method, path, roles, role, body, resourceScoped }) => {
    let call = request(app)[method](path);
    if (role !== "anonymous") call = call.set(auth(tokens[role]));
    const res = await call.send(body || {});

    if (role === "anonymous") {
      expect(res.status).toBe(401);
      return;
    }
    if (!roles.includes(role)) {
      expect(res.status).toBe(403);
      return;
    }
    // Authenticated and admitted by the route guard; the controller may still
    // refuse by ownership where the route is resource-scoped.
    if (resourceScoped) {
      expect(res.status).not.toBe(401);
      return;
    }
    expect([401, 403]).not.toContain(res.status);
  });
});

// ── 2. restaurant isolation ─────────────────────────────────────────────────
describe("restaurant isolation", () => {
  let orderId;
  let paymentId;
  let refundId;
  let printJobId;

  beforeAll(async () => {
    orderId = await paidOrder(100);

    const payments = await request(app)
      .get(`/api/orders/${orderId}/payments`)
      .set(auth(tokens.admin));
    paymentId = payments.body.payments[0].id;

    const refund = await request(app)
      .post(`/api/orders/${orderId}/refund`)
      .set(auth(tokens.cashier))
      .send({ amount: 10, reason: "اختبار العزل", refund_method: "cash", payment_id: paymentId });
    expect(refund.status).toBe(201);
    refundId = refund.body.refund.id;

    const job = await request(app)
      .post("/api/print/jobs")
      .set(auth(tokens.admin))
      .send({ type: "kitchen_ticket", station: "kitchen", order_id: orderId });
    expect(job.status).toBe(201);
    printJobId = job.body.print_job.id;

    const discount = await request(app)
      .post("/api/discounts")
      .set(auth(tokens.admin))
      .send({ name: "عرض المطعم الأول", type: "percent", value: 10 });
    expect(discount.status).toBe(201);
  });

  const other = () => auth(tokens.otherRestaurant);

  it("hides another restaurant's order from every order read", async () => {
    const history = await request(app)
      .get(`/api/orders/${orderId}/status-history`)
      .set(other());
    expect(history.status).toBe(200);
    expect(history.body.history).toEqual([]);

    const payments = await request(app)
      .get(`/api/orders/${orderId}/payments`)
      .set(other());
    expect(payments.status).toBe(404);

    const splits = await request(app)
      .get(`/api/orders/${orderId}/splits`)
      .set(other());
    expect(splits.status).toBe(404);
  });

  it("refuses to move or collect money on another restaurant's order", async () => {
    const status = await request(app)
      .patch(`/api/orders/${orderId}/status`)
      .set(other())
      .send({ status: "ready" });
    expect([403, 404]).toContain(status.status);

    const payment = await request(app)
      .post(`/api/orders/${orderId}/payments`)
      .set(other())
      .send({ amount: 1, payment_method: "cash" });
    expect(payment.status).toBe(404);

    const refund = await request(app)
      .post(`/api/orders/${orderId}/refund`)
      .set(other())
      .send({ amount: 1, reason: "cross tenant", refund_method: "cash" });
    expect(refund.status).toBe(404);
  });

  it("keeps refunds, print jobs and discounts scoped to their restaurant", async () => {
    const approve = await request(app)
      .patch(`/api/refunds/${refundId}/approve`)
      .set(other())
      .send({ approved: true });
    expect(approve.status).toBe(404);

    const refunds = await request(app).get("/api/refunds").set(other());
    expect(refunds.status).toBe(200);
    expect(refunds.body.refunds.map((r) => r.id)).not.toContain(refundId);

    const job = await request(app).get(`/api/print/jobs/${printJobId}`).set(other());
    expect(job.status).toBe(404);

    const jobUpdate = await request(app)
      .patch(`/api/print/jobs/${printJobId}`)
      .set(other())
      .send({ status: "printed" });
    expect(jobUpdate.status).toBe(404);

    const jobs = await request(app).get("/api/print/jobs").set(other());
    expect(jobs.status).toBe(200);
    expect(jobs.body.print_jobs.map((j) => j.id)).not.toContain(printJobId);

    const discounts = await request(app).get("/api/discounts").set(other());
    expect(discounts.status).toBe(200);
    expect(discounts.body.discounts.map((d) => d.name)).not.toContain("عرض المطعم الأول");
  });

  it("refuses to attach another restaurant's table or menu item to an order", async () => {
    const foreignTable = await request(app)
      .post("/api/orders")
      .set(other())
      .send({ table_id: tableA, items: [{ menu_item_id: itemA, quantity: 1, unit_price: 10 }] });
    expect(foreignTable.status).toBe(400);

    const foreignItem = await request(app)
      .post("/api/orders")
      .set(other())
      .send({ order_type: "takeaway", items: [{ menu_item_id: itemA, quantity: 1, unit_price: 10 }] });
    expect(foreignItem.status).toBe(400);
  });

  it("refuses to change another restaurant's table", async () => {
    const res = await request(app)
      .patch(`/api/tables/${tableA}`)
      .set(other())
      .send({ status: "occupied" });
    expect(res.status).toBe(404);
  });

  it("never writes a foreign payment_id onto a refund", async () => {
    const foreignOrder = await paidOrder(20);
    const foreignPayments = await request(app)
      .get(`/api/orders/${foreignOrder}/payments`)
      .set(auth(tokens.admin));
    const foreignPaymentId = foreignPayments.body.payments[0].id;

    const res = await request(app)
      .post(`/api/orders/${orderId}/refund`)
      .set(auth(tokens.admin))
      .send({ amount: 1, reason: "wrong payment", refund_method: "cash", payment_id: foreignPaymentId });
    expect(res.status).toBe(400);
  });
});

// ── 3. refund ceilings and separation of duties ─────────────────────────────
describe("refund ceilings", () => {
  it("lets a cashier refund up to the ceiling", async () => {
    const orderId = await paidOrder(200);
    const res = await request(app)
      .post(`/api/orders/${orderId}/refund`)
      .set(auth(tokens.cashier))
      .send({ amount: 200, reason: "سقف الكاشير", refund_method: "cash" });
    expect(res.status).toBe(201);
  });

  it("stops a cashier above the ceiling and points at a manager", async () => {
    const orderId = await paidOrder(300);
    const res = await request(app)
      .post(`/api/orders/${orderId}/refund`)
      .set(auth(tokens.cashier))
      .send({ amount: 200.01, reason: "فوق السقف", refund_method: "cash" });
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe("refund_above_limit");
    expect(res.body.error.message).toMatch(/manager/);
  });

  it("lets a manager clear above the cashier ceiling", async () => {
    const orderId = await paidOrder(300);
    const res = await request(app)
      .post(`/api/orders/${orderId}/refund`)
      .set(auth(tokens.manager))
      .send({ amount: 300, reason: "استرداد مدير", refund_method: "cash" });
    expect(res.status).toBe(201);
  });

  it("does not drop the cashier ceiling when the setting is malformed", async () => {
    const orderId = await paidOrder(300);
    const previous = process.env.REFUND_CASHIER_LIMIT;
    process.env.REFUND_CASHIER_LIMIT = "abc";
    try {
      const res = await request(app)
        .post(`/api/orders/${orderId}/refund`)
        .set(auth(tokens.cashier))
        .send({ amount: 200.01, reason: "إعداد فاسد", refund_method: "cash" });
      // Number("abc") is NaN; the cap must fall back to the default, not vanish.
      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe("refund_above_limit");
    } finally {
      process.env.REFUND_CASHIER_LIMIT = previous;
    }
  });

  it("records the reason code the caller reported", async () => {
    const orderId = await paidOrder(20);
    const res = await request(app)
      .post(`/api/orders/${orderId}/refund`)
      .set(auth(tokens.cashier))
      .send({ amount: 5, reason: "طبق بارد", reason_code: "quality", refund_method: "cash" });
    expect(res.status).toBe(201);
    expect(res.body.refund.reason_code).toBe("quality");
  });

  it("rejects a reason code outside the taxonomy", async () => {
    const orderId = await paidOrder(20);
    const res = await request(app)
      .post(`/api/orders/${orderId}/refund`)
      .set(auth(tokens.cashier))
      .send({ amount: 5, reason: "سبب غير معروف", reason_code: "because", refund_method: "cash" });
    expect(res.status).toBe(400);
  });

  it("still refuses more than was actually paid, whatever the role", async () => {
    const orderId = await paidOrder(50);
    const res = await request(app)
      .post(`/api/orders/${orderId}/refund`)
      .set(auth(tokens.admin))
      .send({ amount: 51, reason: "أكثر من المدفوع", refund_method: "cash" });
    expect(res.status).toBe(400);
  });

  it("forbids approving your own refund unless you are the admin", async () => {
    const orderId = await paidOrder(40);
    const created = await request(app)
      .post(`/api/orders/${orderId}/refund`)
      .set(auth(tokens.manager))
      .send({ amount: 5, reason: "فصل المهام", refund_method: "cash" });
    expect(created.status).toBe(201);

    const selfApprove = await request(app)
      .patch(`/api/refunds/${created.body.refund.id}/approve`)
      .set(auth(tokens.manager))
      .send({ approved: true });
    expect(selfApprove.status).toBe(403);

    const adminApprove = await request(app)
      .patch(`/api/refunds/${created.body.refund.id}/approve`)
      .set(auth(tokens.admin))
      .send({ approved: true });
    expect(adminApprove.status).toBe(200);
    expect(adminApprove.body.refund.status).toBe("approved");
  });

  it("keeps a rejected refund out of the refundable total", async () => {
    const orderId = await paidOrder(30);

    const first = await request(app)
      .post(`/api/orders/${orderId}/refund`)
      .set(auth(tokens.cashier))
      .send({ amount: 30, reason: "مرفوض", refund_method: "cash" });
    expect(first.status).toBe(201);

    await request(app)
      .patch(`/api/refunds/${first.body.refund.id}/approve`)
      .set(auth(tokens.admin))
      .send({ approved: false });

    const retry = await request(app)
      .post(`/api/orders/${orderId}/refund`)
      .set(auth(tokens.admin))
      .send({ amount: 30, reason: "بعد الرفض", refund_method: "cash" });
    expect(retry.status).toBe(201);
  });
});
