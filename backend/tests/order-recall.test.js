"use strict";

/**
 * Recall from the kitchen: a ticket goes back to preparing, either whole or
 * only the chosen lines. A line recall takes a recall reason, and a paid bill
 * or a cancelled order never comes back.
 */

const request = require("supertest");
const app = require("../src/app");
const { adminPool } = require("./helpers/db");
const pool = adminPool; // fixture queries use the owner role; the app uses rman_app

let adminToken;
let staffId;
let menuItemIds;

const auth = (t = adminToken) => ({ Authorization: `Bearer ${t}` });

async function placeOrder(lineCount) {
  const res = await request(app)
    .post("/api/orders")
    .set(auth())
    .send({
      order_type: "takeaway",
      items: menuItemIds.slice(0, lineCount).map((id) => ({ menu_item_id: id, quantity: 1, unit_price: 10 })),
    });
  expect(res.status).toBe(201);
  const orderId = res.body.order.id;
  const lines = await pool.query(
    "SELECT id FROM order_items WHERE order_id = $1 ORDER BY id",
    [orderId]
  );
  return { orderId, lines: lines.rows.map((r) => r.id) };
}

async function moveOrder(orderId, status) {
  const res = await request(app)
    .patch(`/api/orders/${orderId}/status`)
    .set(auth())
    .send({ status, source: "kds" });
  expect(res.status).toBe(200);
}

async function setLine(orderId, lineId, status) {
  const res = await request(app)
    .patch(`/api/orders/${orderId}/items/${lineId}/status`)
    .set(auth())
    .send({ status, source: "kds" });
  expect(res.status).toBe(200);
}

async function readyOrder(lineCount) {
  const placed = await placeOrder(lineCount);
  await moveOrder(placed.orderId, "confirmed");
  await moveOrder(placed.orderId, "preparing");
  await moveOrder(placed.orderId, "ready");
  for (const id of placed.lines) {
    await setLine(placed.orderId, id, "ready");
  }
  return placed;
}

const recall = (orderId, body) =>
  request(app)
    .patch(`/api/orders/${orderId}/status`)
    .set(auth())
    .send({ status: "preparing", source: "kds_recall", ...body });

beforeAll(async () => {
  await pool.query("SELECT 1");
  const admin = await request(app)
    .post("/api/auth/login")
    .send({ phone: "0501111111", password: "Admin@1234" });
  if (admin.status !== 200) throw new Error("admin login failed");
  adminToken = admin.body.access_token;
  staffId = admin.body.user ? admin.body.user.id : null;

  const m = await pool.query(
    "SELECT id FROM menu_items WHERE id::text LIKE 'c0000000%' ORDER BY id LIMIT 2"
  );
  menuItemIds = m.rows.map((r) => r.id);
  expect(menuItemIds).toHaveLength(2);

  // Make sure the starter recall reasons exist.
  const reasons = await request(app).get("/api/cancel-reasons?usage=recall").set(auth());
  expect(reasons.status).toBe(200);
  expect(reasons.body.reasons.map((r) => r.code)).toContain("recall_cold");
});

afterAll(async () => {
  await pool.end();
});

describe("recall a ticket", () => {
  it("offers recall reasons apart from the cancel reasons", async () => {
    const recallList = await request(app).get("/api/cancel-reasons?usage=recall").set(auth());
    const cancelList = await request(app).get("/api/cancel-reasons?usage=cancel").set(auth());
    expect(recallList.body.reasons.map((r) => r.code)).toContain("recall_cold");
    expect(recallList.body.reasons.map((r) => r.code)).not.toContain("out_of_stock");
    expect(cancelList.body.reasons.map((r) => r.code)).toContain("out_of_stock");
    expect(cancelList.body.reasons.map((r) => r.code)).not.toContain("recall_cold");
  });

  it("sends the whole ticket and all its lines back to preparing", async () => {
    const { orderId, lines } = await readyOrder(2);

    const res = await recall(orderId, { scope: "order", reason_code: "recall_cold" });
    expect(res.status).toBe(200);
    expect(res.body.order.status).toBe("preparing");
    expect(res.body.recalled_items).toBe(2);

    const order = await pool.query("SELECT status FROM orders WHERE id = $1", [orderId]);
    expect(order.rows[0].status).toBe("preparing");
    const lineRows = await pool.query(
      "SELECT id, status FROM order_items WHERE order_id = $1 ORDER BY id",
      [orderId]
    );
    expect(lineRows.rows.map((r) => r.status)).toEqual(["preparing", "preparing"]);

    const log = await pool.query(
      `SELECT reason_code, from_status, to_status FROM order_status_log
        WHERE order_id = $1 ORDER BY id DESC LIMIT 1`,
      [orderId]
    );
    expect(log.rows[0]).toEqual({
      reason_code: "recall_cold",
      from_status: "ready",
      to_status: "preparing",
    });

    const itemLog = await pool.query(
      `SELECT reason_code, to_status FROM order_item_status_log
        WHERE order_id = $1 AND source = 'kds_recall'`,
      [orderId]
    );
    expect(itemLog.rows).toHaveLength(2);
    expect(itemLog.rows.every((r) => r.to_status === "preparing")).toBe(true);
    expect(itemLog.rows.every((r) => r.reason_code === "recall_cold")).toBe(true);
    expect(lines).toHaveLength(2);
  });

  it("recalls only the chosen lines and keeps the rest as they are", async () => {
    const { orderId, lines } = await readyOrder(2);

    const res = await recall(orderId, {
      scope: "items",
      item_ids: [lines[1]],
      reason_code: "recall_complaint",
      reason: "الزبون قال إن الطبق بارد",
    });
    expect(res.status).toBe(200);
    expect(res.body.order.status).toBe("preparing");
    expect(res.body.recalled_items).toBe(1);

    const after = await pool.query(
      "SELECT id, status FROM order_items WHERE order_id = $1 ORDER BY id",
      [orderId]
    );
    expect(after.rows.map((r) => r.status)).toEqual(["ready", "preparing"]);

    const log = await pool.query(
      `SELECT reason_code, note FROM order_item_status_log
        WHERE order_id = $1 AND source = 'kds_recall'`,
      [orderId]
    );
    expect(log.rows).toHaveLength(1);
    expect(log.rows[0].reason_code).toBe("recall_complaint");
    expect(log.rows[0].note).toBe("الزبون قال إن الطبق بارد");
  });

  it("refuses a recall with no reason, with no lines, or with a cancel-only reason", async () => {
    const { orderId, lines } = await readyOrder(2);

    // A whole recall also takes a reason now.
    const wholeNoReason = await recall(orderId, { scope: "order" });
    expect(wholeNoReason.status).toBe(400);
    expect(wholeNoReason.body.error.code).toBe("reason_required");

    const noReason = await recall(orderId, { scope: "items", item_ids: [lines[0]] });
    expect(noReason.status).toBe(400);
    expect(noReason.body.error.code).toBe("reason_required");

    const noLines = await recall(orderId, { scope: "items", reason_code: "recall_cold" });
    expect(noLines.status).toBe(400);
    expect(noLines.body.error.code).toBe("item_ids_required");

    const wrongReason = await recall(orderId, {
      scope: "items",
      item_ids: [lines[0]],
      reason_code: "out_of_stock",
    });
    expect(wrongReason.status).toBe(400);
    expect(wrongReason.body.error.code).toBe("invalid_reason_code");

    // The order is still ready after every refused request.
    const order = await pool.query("SELECT status FROM orders WHERE id = $1", [orderId]);
    expect(order.rows[0].status).toBe("ready");
    expect(staffId === null || typeof staffId === "string").toBe(true);
  });

  it("does not recall a paid bill", async () => {
    const { orderId, lines } = await readyOrder(1);
    await moveOrder(orderId, "served");
    const total = await pool.query("SELECT grand_total FROM orders WHERE id = $1", [orderId]);

    const pay = await request(app)
      .post(`/api/orders/${orderId}/payments`)
      .set(auth())
      .send({
        payment_method: "cash",
        amount: Number(total.rows[0].grand_total),
      });
    expect([200, 201]).toContain(pay.status);

    const res = await recall(orderId, {
      scope: "items",
      item_ids: [lines[0]],
      reason_code: "recall_cold",
    });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe("order_paid");
  });
});
