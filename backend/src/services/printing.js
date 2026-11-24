"use strict";

/**
 * طابور الطباعة (docs/PROJECT_GUIDE.md §16.10).
 *  - تذكرة المطبخ بلا أسعار عند confirmed، موزّعة حسب station الفئة (kitchen/bar).
 *  - الفاتورة عند paid.
 *  - فشل الطباعة لا يوقف البيع: الإدراج داخل SAVEPOINT، وأي خطأ فيه يُتجاهل ولا يُسقط المعاملة الأم.
 */
const { badRequest } = require("../lib/http-error");

const num = (v) => Number(v);

/** ينفّذ fn دون أن يُسقط المعاملة الأم إن فشل (إلا أخطاء التحقق المقصودة badRequest). */
async function safely(client, fn) {
  await client.query("SAVEPOINT print_enqueue");
  try {
    await fn();
    await client.query("RELEASE SAVEPOINT print_enqueue");
  } catch (err) {
    await client.query("ROLLBACK TO SAVEPOINT print_enqueue");
    console.error("print enqueue failed (sale not blocked):", err.message);
  }
}

async function priorCount(client, orderId, type, station) {
  const { rows } = await client.query(
    "SELECT COUNT(*)::int AS n FROM print_jobs WHERE order_id = $1 AND type = $2 AND station = $3 AND status <> 'cancelled'",
    [orderId, type, station]
  );
  return rows[0].n;
}

async function insertJob(client, { restaurantId, orderId, type, station, payload, reprintReason }) {
  const prior = await priorCount(client, orderId, type, station);
  if (prior > 0 && (!reprintReason || reprintReason.length < 3)) {
    throw badRequest("a reason is required to reprint", "reprint_reason_required");
  }
  const { rows } = await client.query(
    `INSERT INTO print_jobs (restaurant_id, order_id, type, station, payload, reprint_count, reprint_reason)
     VALUES ($1, $2, $3, $4, $5, $6, $7)
     RETURNING id, type, station, status, reprint_count, created_at`,
    [restaurantId, orderId, type, station, JSON.stringify(payload), prior, prior > 0 ? reprintReason : null]
  );
  return rows[0];
}

async function orderHeader(client, orderId) {
  const { rows } = await client.query(
    `SELECT o.id, o.restaurant_id, o.order_number, o.order_type, o.notes, o.created_at, o.status,
            o.subtotal, o.discount_total, o.tax_amount, o.grand_total, o.tax_mode, t.table_number
       FROM orders o LEFT JOIN tables t ON t.id = o.table_id WHERE o.id = $1`,
    [orderId]
  );
  return rows[0];
}

/** تذاكر المطبخ: وظيفة لكل station. onlyStation لإعادة طباعة قسم واحد. */
async function enqueueKitchenTickets(client, orderId, { onlyStation, reprintReason } = {}) {
  const order = await orderHeader(client, orderId);
  const { rows: items } = await client.query(
    `SELECT oi.name_snapshot AS name, oi.qty AS quantity, oi.notes,
            CASE WHEN c.station IN ('kitchen', 'bar') THEN c.station ELSE 'kitchen' END AS station,
            COALESCE((SELECT json_agg(m.name_snapshot ORDER BY m.name_snapshot) FROM order_item_modifiers m WHERE m.order_item_id = oi.id), '[]') AS modifiers
       FROM order_items oi
       JOIN menu_items mi ON mi.id = oi.menu_item_id
       LEFT JOIN categories c ON c.id = mi.category_id
      WHERE oi.order_id = $1 ORDER BY oi.sort_order`,
    [orderId]
  );

  const byStation = new Map();
  for (const it of items) {
    if (onlyStation && it.station !== onlyStation) continue;
    if (!byStation.has(it.station)) byStation.set(it.station, []);
    byStation.get(it.station).push({ name: it.name, quantity: num(it.quantity), modifiers: it.modifiers, notes: it.notes });
  }
  const jobs = [];
  for (const [station, list] of byStation) {
    jobs.push(
      await insertJob(client, {
        restaurantId: order.restaurant_id, orderId, type: "kitchen_ticket", station, reprintReason,
        payload: {
          title: station === "bar" ? "تذكرة المشروبات" : "تذكرة المطبخ",
          order_number: order.order_number, order_type: order.order_type, table: order.table_number,
          notes: order.notes, created_at: order.created_at, items: list, // بلا أسعار عمدًا
        },
      })
    );
  }
  return jobs;
}

/** فاتورة الدفع (cashier station). */
async function enqueueReceipt(client, orderId, { reprintReason } = {}) {
  const order = await orderHeader(client, orderId);
  const [rest, items, pays] = await Promise.all([
    client.query("SELECT name, legal_name, vat_number, cr_number, phone, address, currency FROM restaurants WHERE id = $1", [order.restaurant_id]),
    client.query(
      `SELECT name_snapshot AS name, qty AS quantity, (line_total - line_discount + line_tax_amount) AS total
         FROM order_items WHERE order_id = $1 ORDER BY sort_order`,
      [orderId]
    ),
    client.query("SELECT method, amount, tip_amount, created_at FROM payments WHERE order_id = $1 ORDER BY created_at", [orderId]),
  ]);
  return insertJob(client, {
    restaurantId: order.restaurant_id, orderId, type: "receipt", station: "cashier", reprintReason,
    payload: {
      title: "فاتورة ضريبية مبسّطة",
      restaurant: rest.rows[0],
      order_number: order.order_number, order_type: order.order_type, table: order.table_number, created_at: order.created_at,
      items: items.rows.map((i) => ({ name: i.name, quantity: num(i.quantity), total: num(i.total) })),
      totals: {
        subtotal: num(order.subtotal), discount: num(order.discount_total), tax: num(order.tax_amount),
        grand_total: num(order.grand_total), tax_mode: order.tax_mode,
      },
      payments: pays.rows.map((p) => ({ method: p.method, amount: num(p.amount), tip: num(p.tip_amount), at: p.created_at })),
    },
  });
}

module.exports = { safely, enqueueKitchenTickets, enqueueReceipt };
