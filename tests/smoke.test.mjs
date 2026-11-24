// RMan smoke test — يحتاج PostgreSQL مهيأ بالـ seed:  sh database/migrate.sh --with-seed
// التشغيل:  cd backend && npm test     (يقرأ DATABASE_URL و JWT_SECRET من البيئة)
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";

process.env.LOG_LEVEL ??= "silent";
process.env.PRINT_AGENT_TOKEN ??= "ci-print-agent-secret"; // يُقرأ عند تحميل config
const require = createRequire(import.meta.url);
const app = require("../backend/src/app.js");
const { closePool } = require("../backend/src/db/pool.js");

// مفاتيح Idempotency فريدة لكل تشغيل حتى لا تتصادم مع بيانات تشغيل سابق على نفس القاعدة
const RUN = randomUUID().slice(0, 8);

let server;
let base;

before(async () => {
  server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  await new Promise((resolve) => server.close(resolve));
  await closePool();
});

const call = (path, { method = "GET", token, body, headers = {} } = {}) =>
  fetch(base + path, {
    method,
    headers: {
      ...(body ? { "content-type": "application/json" } : {}),
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...headers,
    },
    body: body ? JSON.stringify(body) : undefined,
  });

const openShift = (token, opening_cash = 100) =>
  call("/api/shifts/open", { method: "POST", token, body: { opening_cash } }); // 409 إن كانت مفتوحة أصلًا

const sessions = new Map();
const session = async (phone, password) => {
  if (!sessions.has(phone)) sessions.set(phone, (await (await login(phone, password)).json()).access_token);
  return sessions.get(phone);
};

const login = (phone, password) =>
  call("/api/auth/login", { method: "POST", body: { phone, password } });

test("health reports database up", async () => {
  const res = await call("/health");
  assert.equal(res.status, 200);
  assert.equal((await res.json()).db.status, "up");
});

test("API requires a token", async () => {
  assert.equal((await call("/api/tables")).status, 401);
});

test("unknown API route returns JSON 404 (after auth)", async () => {
  const access_token = await session("0501111111", "Admin@1234");
  assert.equal((await call("/api/nope", { token: access_token })).status, 404);
});

test("admin password login, no hash leaked", async () => {
  const res = await login("0501111111", "Admin@1234");
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.ok(body.access_token && body.refresh_token);
  assert.equal(body.user.role, "admin");
  assert.equal(JSON.stringify(body).includes("hash"), false);
});

test("cashier PIN login works, wrong secret is rejected", async () => {
  assert.equal((await login("0503333333", "123456")).status, 200);
  assert.equal((await login("0503333333", "000000")).status, 401);
});

test("refresh token rotates once; reuse is rejected", async () => {
  const { refresh_token } = await (await login("0502222222", "Admin@1234")).json();
  const first = await call("/api/auth/refresh", { method: "POST", body: { refresh_token } });
  assert.equal(first.status, 200);
  const reuse = await call("/api/auth/refresh", { method: "POST", body: { refresh_token } });
  assert.equal(reuse.status, 401);
});

test("authenticated read works and static frontend is served", async () => {
  const access_token = await session("0501111111", "Admin@1234");
  const tables = await call("/api/tables", { token: access_token });
  assert.equal(tables.status, 200);
  assert.ok(Array.isArray((await tables.json()).tables));
  const page = await call("/login.html");
  assert.equal(page.status, 200);
  assert.ok((await page.text()).includes("/js/login.js"));
});

test("menu lists categories with menu_items", async () => {
  const access_token = await session("0503333333", "123456");
  const res = await call("/api/menu", { token: access_token });
  assert.equal(res.status, 200);
  const { categories } = await res.json();
  assert.ok(categories.length > 0);
  assert.ok(categories.some((c) => c.menu_items.length > 0));
});

test("order lifecycle: create → status → partial pay → idempotent replay → paid", async () => {
  const token = await session("0503333333", "123456");

  const { categories } = await (await call("/api/menu", { token })).json();
  const item = categories.flatMap((c) => c.menu_items).find((m) => m.is_available);
  const { tables } = await (await call("/api/tables", { token })).json();
  const table = tables.find((t) => t.status === "free") || tables[0];

  // السعر من السيرفر: نمرّر unit_price مزيفًا ويجب تجاهله (لا client_uuid)
  const created = await call("/api/orders", {
    method: "POST",
    token,
    body: { table_id: table.id, items: [{ menu_item_id: item.id, quantity: 2, unit_price: 0.01 }] },
  });
  assert.equal(created.status, 201);
  const { order } = await created.json();
  assert.equal(order.status, "pending");
  assert.equal(Number(order.items[0].unit_price), Number(item.price));
  const grand = Number(order.grand_total);
  assert.ok(Math.abs(grand - Number(item.price) * 2) < 0.011);

  const patch = (status) => call(`/api/orders/${order.id}/status`, { method: "PATCH", token, body: { status } });
  assert.equal((await patch("served")).status, 400); // قفزة غير مسموحة
  for (const s of ["confirmed", "preparing", "ready", "served"]) assert.equal((await patch(s)).status, 200);

  // الدفع النقدي يحتاج وردية مفتوحة: المدير (admin) لا يفتح وردية في الاختبارات فيُرفض دفعه النقدي
  const adminToken = (await session("0501111111", "Admin@1234"));
  const noShift = await call(`/api/orders/${order.id}/pay`, {
    method: "PATCH", token: adminToken, body: { amount: 10, payment_method: "cash" },
    headers: { "idempotency-key": `test-key-noshift-${RUN}` },
  });
  assert.equal(noShift.status, 409);
  await openShift(token);

  const pay = (amount, key) =>
    call(`/api/orders/${order.id}/pay`, {
      method: "PATCH", token, body: { amount, payment_method: "cash" }, headers: { "idempotency-key": key },
    });
  const p1 = await pay(10, `test-key-partial-1-${RUN}`);
  assert.equal(p1.status, 201);
  assert.equal((await p1.json()).order.payment_status, "partial");
  assert.equal((await pay(10, `test-key-partial-1-${RUN}`)).status, 200); // نفس المفتاح = لا دفعة مكررة
  assert.equal((await pay(grand * 10, `test-key-over-0001-${RUN}`)).status, 400); // أكثر من المتبقي

  const last = await pay(Number((grand - 10).toFixed(2)), `test-key-rest-0001-${RUN}`);
  const done = (await last.json()).order;
  assert.equal(done.payment_status, "paid");
  assert.equal(done.status, "paid");

  const hist = await (await call(`/api/orders/${order.id}/status-history`, { token })).json();
  assert.deepEqual(
    hist.history.map((h) => h.to_status),
    ["pending", "confirmed", "preparing", "ready", "served", "paid"]
  );
});

test("refund approval flow + shift reconciliation (cash)", async () => {
  const cashier = (await session("0503333333", "123456"));
  const manager = (await session("0502222222", "Admin@1234"));
  await openShift(cashier);

  const { categories } = await (await call("/api/menu", { token: cashier })).json();
  const item = categories.flatMap((c) => c.menu_items).filter((m) => m.is_available).sort((x, y) => Number(y.price) - Number(x.price))[0]; // الأغلى: يبقى الاختبار صالحًا مهما تغيّرت بيانات القائمة
  const { tables } = await (await call("/api/tables", { token: cashier })).json();
  const created = await call("/api/orders", {
    method: "POST", token: cashier,
    body: { table_id: tables[0].id, items: [{ menu_item_id: item.id, quantity: 2 }] },
  });
  const order = (await created.json()).order;
  const grand = Number(order.grand_total);
  const cashPart = Number((grand * 0.8).toFixed(2)); // الباقي بالبطاقة
  for (const status of ["confirmed", "preparing", "ready", "served"]) {
    assert.equal((await call(`/api/orders/${order.id}/status`, { method: "PATCH", token: cashier, body: { status } })).status, 200);
  }

  const payment = (token, key, body) =>
    call(`/api/orders/${order.id}/payments`, { method: "POST", token, body, headers: { "idempotency-key": key } });
  assert.equal((await payment(cashier, `rf-pay-cash-0001-${RUN}`, { amount: cashPart, payment_method: "cash" })).status, 201);
  const second = await payment(cashier, `rf-pay-card-0001-${RUN}`, { amount: Number((grand - cashPart).toFixed(2)), payment_method: "card" });
  assert.equal((await second.json()).order.status, "paid");

  const liveBefore = (await (await call("/api/shifts/current", { token: cashier })).json()).shift.live.expected_cash;

  const refund = (token, key, body) =>
    call(`/api/orders/${order.id}/refund`, { method: "POST", token, body, headers: { "idempotency-key": key } });
  const refundBody = { amount: 30, reason_code: "quality", refund_method: "cash" };

  const r1 = await refund(cashier, `rf-refund-key-0001-${RUN}`, refundBody);
  assert.equal(r1.status, 201);
  const r1body = await r1.json();
  assert.equal(r1body.refund.status, "pending"); // أكبر من حد الكاشير → ينتظر المدير
  assert.equal(r1body.order.payment_status, "paid");

  const replay = await refund(cashier, `rf-refund-key-0001-${RUN}`, refundBody);
  assert.equal(replay.status, 200);
  assert.equal((await replay.json()).refund.id, r1body.refund.id);
  assert.equal((await refund(cashier, `rf-refund-key-0001-${RUN}`, { ...refundBody, amount: 31 })).status, 409);
  assert.equal((await refund(cashier, `rf-refund-other-01-${RUN}`, { ...refundBody, amount: 99999 })).status, 400);

  const approve = (token, decision) =>
    call(`/api/refunds/${r1body.refund.id}/approve`, { method: "PATCH", token, body: { decision } });
  assert.equal((await approve(cashier, "approved")).status, 403); // الكاشير لا يعتمد
  const approved = await approve(manager, "approved");
  assert.equal(approved.status, 200);
  assert.equal((await approved.json()).refund.status, "approved");
  assert.equal((await approve(manager, "approved")).status, 409); // لا اعتماد مزدوج

  const detail = await (await call(`/api/orders/${order.id}/payments`, { token: cashier })).json();
  assert.equal(detail.order.payment_status, "partially_refunded");
  assert.equal(detail.totals.refunded, 30);

  const live = (await (await call("/api/shifts/current", { token: cashier })).json()).shift.live;
  assert.equal(Number((liveBefore - live.expected_cash).toFixed(2)), 30); // النقد المتوقع نقص 30

  // إغلاق الوردية: بدون ملاحظات يُرفض إن تجاوز الفرق حد التسامح، وبنقد مطابق يُقبل
  const shiftId = (await (await call("/api/shifts/current", { token: cashier })).json()).shift.id;
  const close = (counted_cash, notes) =>
    call(`/api/shifts/${shiftId}/close`, { method: "POST", token: cashier, body: { counted_cash, notes } });
  assert.equal((await close(live.expected_cash + 50)).status, 400);
  const closed = await close(live.expected_cash);
  assert.equal(closed.status, 200);
  assert.equal((await closed.json()).shift.status, "closed");
  assert.equal((await call(`/api/shifts/${shiftId}/approve`, { method: "PATCH", token: cashier })).status, 403);
  assert.equal((await call(`/api/shifts/${shiftId}/approve`, { method: "PATCH", token: manager })).status, 200);
  assert.equal((await close(live.expected_cash)).status, 409);
});

test("inventory: create, purchase, waste, count, low-stock alert, transactions", async () => {
  const manager = (await session("0502222222", "Admin@1234"));
  const cashier = (await session("0503333333", "123456"));

  const created = await call("/api/inventory", {
    method: "POST", token: manager,
    body: { name: `Test item ${RUN}`, unit: "kg", quantity: 10, min_quantity: 5, unit_cost: 4 },
  });
  assert.equal(created.status, 201);
  const item = (await created.json()).item;
  assert.equal(Number(item.quantity), 10);
  assert.equal(item.is_low_stock, false);

  const adjust = (body) => call(`/api/inventory/${item.id}/adjust`, { method: "POST", token: manager, body });
  assert.equal(Number((await (await adjust({ type: "purchase", quantity: 5, unit_cost: 5 })).json()).item.quantity), 15);
  assert.equal((await adjust({ type: "waste", quantity: 999 })).status, 400); // أكثر من المتاح
  const wasted = await (await adjust({ type: "waste", quantity: 12 })).json();
  assert.equal(Number(wasted.item.quantity), 3);
  assert.equal(wasted.item.is_low_stock, true);

  const alerts = await (await call("/api/inventory/alerts", { token: manager })).json();
  assert.ok(alerts.alerts.some((a) => a.id === item.id));

  const counted = await (await adjust({ type: "count", quantity: 8 })).json();
  assert.equal(Number(counted.movement.qty_change), 5);
  assert.equal(counted.item.is_low_stock, false);

  const tx = await (await call(`/api/inventory/${item.id}/transactions`, { token: manager })).json();
  assert.deepEqual(tx.transactions.map((t) => t.type).reverse(), ["adjustment", "purchase", "waste", "count"]);

  // الكتابة للمدير فقط، والقراءة متاحة للكاشير
  assert.equal((await call("/api/inventory", { method: "POST", token: cashier, body: { name: "x", unit: "kg" } })).status, 403);
  assert.equal((await call("/api/inventory", { token: cashier })).status, 200);
});

test("dashboard overview and recent orders (manager only)", async () => {
  const manager = (await session("0502222222", "Admin@1234"));
  const cashier = (await session("0503333333", "123456"));
  const res = await call("/api/dashboard/overview", { token: manager });
  assert.equal(res.status, 200);
  const { metrics } = await res.json();
  assert.ok(metrics.orders_today >= 1);
  assert.ok(metrics.gross_sales_today > 0);
  assert.equal((await call("/api/dashboard/recent-orders", { token: manager })).status, 200);
  assert.equal((await call("/api/dashboard/overview", { token: cashier })).status, 403);
});

test("modifiers: required group is enforced and priced on orders", async () => {
  const manager = (await session("0502222222", "Admin@1234"));
  const cashier = (await session("0503333333", "123456"));

  const grp = await call("/api/menu/modifier-groups", {
    method: "POST", token: manager,
    body: { name: `Size ${RUN}`, selection_type: "single", min_select: 1, max_select: 1, required: true },
  });
  assert.equal(grp.status, 201);
  const group = (await grp.json()).group;
  // قيود المجموعة تُرفض بوضوح
  assert.equal((await call("/api/menu/modifier-groups", { method: "POST", token: manager,
    body: { name: "bad", required: true, min_select: 0 } })).status, 400);

  const opt = await (await call(`/api/menu/modifier-groups/${group.id}/modifiers`, {
    method: "POST", token: manager, body: { name: "Large", price_delta: 5, is_size: true },
  })).json();

  const { categories } = await (await call("/api/menu", { token: cashier })).json();
  const item = categories.flatMap((c) => c.menu_items).find((m) => m.is_available);
  const other = categories.flatMap((c) => c.menu_items).find((m) => m.is_available && m.id !== item.id);

  const link = await call(`/api/menu/items/${item.id}/modifier-groups`, {
    method: "POST", token: manager, body: { groups: [{ group_id: group.id }] },
  });
  assert.equal(link.status, 201);

  const pos = await (await call(`/api/menu/items/${item.id}/modifiers`, { token: cashier })).json();
  assert.equal(pos.groups[0].modifiers.length, 1);

  const { tables } = await (await call("/api/tables", { token: cashier })).json();
  const order = (items) => call("/api/orders", { method: "POST", token: cashier, body: { table_id: tables[0].id, items } });

  assert.equal((await order([{ menu_item_id: item.id, quantity: 1 }])).status, 400); // الحجم إلزامي
  assert.equal((await order([{ menu_item_id: other.id, quantity: 1, modifiers: [opt.modifier.id] }])).status, 400); // غير مرتبطة بالصنف

  const ok = await order([{ menu_item_id: item.id, quantity: 1, modifiers: [opt.modifier.id] }]);
  assert.equal(ok.status, 201);
  const created = (await ok.json()).order;
  assert.ok(Math.abs(Number(created.grand_total) - (Number(item.price) + 5)) < 0.011);
  assert.equal(created.items[0].modifiers[0].name, "Large");

  // فك الربط حتى لا تؤثر الإلزامية على بقية الاختبارات/عمليات إعادة التشغيل
  await call(`/api/menu/items/${item.id}/modifier-groups`, { method: "POST", token: manager, body: { groups: [] } });
  await call(`/api/menu/modifier-groups/${group.id}`, { method: "DELETE", token: manager });
});

test("prepaid order is closed automatically when served", async () => {
  const cashier = (await session("0503333333", "123456"));
  await openShift(cashier);
  const { categories } = await (await call("/api/menu", { token: cashier })).json();
  const item = categories.flatMap((c) => c.menu_items).find((m) => m.is_available);
  const { tables } = await (await call("/api/tables", { token: cashier })).json();
  const { order } = await (await call("/api/orders", {
    method: "POST", token: cashier, body: { table_id: tables[0].id, items: [{ menu_item_id: item.id, quantity: 1 }] },
  })).json();
  const patch = (status) => call(`/api/orders/${order.id}/status`, { method: "PATCH", token: cashier, body: { status } });
  assert.equal((await patch("confirmed")).status, 200);
  const pay = await call(`/api/orders/${order.id}/pay`, {
    method: "PATCH", token: cashier, body: { amount: Number(order.grand_total), payment_method: "card" },
    headers: { "idempotency-key": `prepaid-${RUN}` },
  });
  assert.equal((await pay.json()).order.payment_status, "paid");
  for (const s of ["preparing", "ready"]) assert.equal((await patch(s)).status, 200);
  const served = await (await patch("served")).json();
  assert.equal(served.order.status, "paid"); // دُفع مسبقًا → يُغلق عند التقديم
});

test("discounts: code, usage limit, manual approval, tax after discount, removal restores totals", async () => {
  const manager = (await session("0502222222", "Admin@1234"));
  const cashier = (await session("0503333333", "123456"));
  const code = `T${RUN}`.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 12);

  const made = await call("/api/discounts", {
    method: "POST", token: manager, body: { code, name: "Test 10%", type: "percent", value: 10, usage_limit: 1 },
  });
  assert.equal(made.status, 201);
  assert.equal((await call("/api/discounts", { method: "POST", token: cashier, body: { code: "NOPE123", name: "x", type: "percent", value: 5 } })).status, 403);
  assert.equal((await call("/api/discounts", { method: "POST", token: manager, body: { code: "BAD", name: "x", type: "percent", value: 150 } })).status, 400);

  const { categories } = await (await call("/api/menu", { token: cashier })).json();
  const item = categories.flatMap((c) => c.menu_items).find((m) => m.is_available);
  const { tables } = await (await call("/api/tables", { token: cashier })).json();
  const newOrder = async () =>
    (await (await call("/api/orders", {
      method: "POST", token: cashier, body: { table_id: tables[0].id, items: [{ menu_item_id: item.id, quantity: 2 }] },
    })).json()).order;

  const order = await newOrder();
  const original = Number(order.grand_total);

  const check = await (await call(`/api/discounts/validate?code=${code}&order_id=${order.id}`, { token: cashier })).json();
  assert.equal(check.valid, true);
  assert.ok(check.amount > 0);
  assert.equal((await (await call(`/api/discounts/validate?code=NOSUCHCODE`, { token: cashier })).json()).valid, false);

  const applied = await call(`/api/orders/${order.id}/discounts`, { method: "POST", token: cashier, body: { code } });
  assert.equal(applied.status, 201);
  const afterCode = await applied.json();
  assert.equal(Number(afterCode.order.discount_total), check.amount);
  // الخصم قبل الضريبة: الإجمالي ≈ 90% من الأصل (الضريبة تُحسب على المخصوم)
  assert.ok(Math.abs(Number(afterCode.order.grand_total) - original * 0.9) < 0.03, `grand ${afterCode.order.grand_total} vs ${original * 0.9}`);

  // سقف الاستخدام = 1 → طلب ثانٍ يُرفض
  const second = await newOrder();
  assert.equal((await call(`/api/orders/${second.id}/discounts`, { method: "POST", token: cashier, body: { code } })).status, 400);

  // خصم يدوي 20% من الكاشير يحتاج اعتماد مدير
  const manual = { type: "percent", value: 20, reason: "customer complaint" };
  const denied = await call(`/api/orders/${order.id}/discounts`, { method: "POST", token: cashier, body: manual });
  assert.equal(denied.status, 403);
  assert.equal((await denied.json()).error.code, "discount_limit");
  assert.equal((await call(`/api/orders/${order.id}/discounts`, {
    method: "POST", token: cashier, body: { ...manual, approver_phone: "0502222222", approver_secret: "wrong-password" },
  })).status, 403);
  const approved = await call(`/api/orders/${order.id}/discounts`, {
    method: "POST", token: cashier, body: { ...manual, approver_phone: "0502222222", approver_secret: "Admin@1234" },
  });
  assert.equal(approved.status, 201);
  const both = await approved.json();
  assert.ok(Number(both.order.grand_total) < Number(afterCode.order.grand_total));
  assert.ok(both.discount.approved_by);

  // إزالة الخصمين تعيد الإجمالي الأصلي بالهللة
  const detail = async () => (await (await call(`/api/orders/${order.id}`, { token: manager })).json()).order;
  let rows = (await (await call(`/api/orders/${order.id}`, { token: manager })).json()).order;
  assert.ok(rows);
  for (const id of [afterCode.discount.id, both.discount.id]) {
    assert.equal((await call(`/api/orders/${order.id}/discounts/${id}`, { method: "DELETE", token: manager })).status, 200);
  }
  rows = await detail();
  assert.equal(Number(rows.discount_total), 0);
  assert.equal(Number(rows.grand_total), original);

  // بعد الإزالة يعود الاستخدام فيصح تطبيق الرمز مرة أخرى
  assert.equal((await call(`/api/orders/${second.id}/discounts`, { method: "POST", token: cashier, body: { code } })).status, 201);

  // طلب مدفوع لا يقبل خصمًا
  for (const s of ["confirmed"]) await call(`/api/orders/${order.id}/status`, { method: "PATCH", token: cashier, body: { status: s } });
  await openShift(cashier);
  await call(`/api/orders/${order.id}/pay`, {
    method: "PATCH", token: cashier, body: { amount: 10, payment_method: "card" }, headers: { "idempotency-key": `disc-pay-${RUN}` },
  });
  assert.equal((await call(`/api/orders/${order.id}/discounts`, { method: "POST", token: cashier, body: manual })).status, 400);
});

test("splits: equal/item split, per-split payment, cancel rules, merge and transfer", async () => {
  const cashier = (await session("0503333333", "123456"));
  await openShift(cashier);
  const { categories } = await (await call("/api/menu", { token: cashier })).json();
  const items = categories.flatMap((c) => c.menu_items).filter((m) => m.is_available);
  const { tables } = await (await call("/api/tables", { token: cashier })).json();
  assert.ok(items.length >= 2 && tables.length >= 3);

  const newOrder = async (lines, table = tables[0]) =>
    (await (await call("/api/orders", {
      method: "POST", token: cashier,
      body: { table_id: table.id, items: lines.map((m) => ({ menu_item_id: m.id, quantity: 1 })) },
    })).json()).order;
  const status = (order, s) => call(`/api/orders/${order.id}/status`, { method: "PATCH", token: cashier, body: { status: s } });
  const serve = async (order) => { for (const s of ["confirmed", "preparing", "ready", "served"]) assert.equal((await status(order, s)).status, 200); };
  const post = (path, body, headers) => call(path, { method: "POST", token: cashier, body, headers });

  // ── تقسيم بالتساوي على 3 ──
  const a = await newOrder([items[0], items[1]]);
  const grand = Number(a.grand_total);
  const made = await post(`/api/orders/${a.id}/splits`, { parts: 3 });
  assert.equal(made.status, 201);
  const splits = (await made.json()).splits;
  assert.equal(splits.length, 3);
  assert.equal(Number(splits.reduce((t, s) => t + Number(s.amount_due), 0).toFixed(2)), grand); // المجموع = الإجمالي بالهللة
  assert.equal((await post(`/api/orders/${a.id}/splits`, { parts: 2 })).status, 409); // مقسّم أصلًا
  assert.equal((await post(`/api/orders/${a.id}/discounts`, { type: "percent", value: 5, reason: "test" })).status, 400); // لا خصم بعد التقسيم

  // إلغاء الخطة قبل أي دفع ثم إعادة التقسيم
  assert.equal((await call(`/api/orders/${a.id}/splits/${splits[0].id}`, { method: "DELETE", token: cashier })).status, 200);
  const again = (await (await post(`/api/orders/${a.id}/splits`, { parts: 3 })).json()).splits;

  await serve(a);
  const payKey = (i) => `split-${i}-${RUN}`;
  const paySplit = (i, k = payKey(i)) =>
    post(`/api/orders/${a.id}/splits/${again[i].id}/pay`, { payment_method: "cash" }, { "idempotency-key": k });
  const p1 = await paySplit(0);
  assert.equal(p1.status, 201);
  assert.equal((await p1.json()).order.payment_status, "partial"); // جزء واحد = partial
  assert.equal((await paySplit(0)).status, 200); // نفس المفتاح = لا دفعة مكررة
  assert.equal((await paySplit(1, payKey(0))).status, 409); // مفتاح جزء آخر
  assert.equal((await call(`/api/orders/${a.id}/splits/${again[1].id}`, { method: "DELETE", token: cashier })).status, 409); // بعد أول دفع لا إلغاء
  assert.equal((await paySplit(1)).status, 201);
  const last = await (await paySplit(2)).json();
  assert.equal(last.order.payment_status, "paid");
  assert.equal(last.order.status, "paid"); // آخر جزء يُغلق الطلب
  const listed = await (await call(`/api/orders/${a.id}/splits`, { token: cashier })).json();
  assert.equal(Number(listed.totals.paid.toFixed(2)), grand);
  assert.equal(listed.totals.due, 0);

  // ── تقسيم بالبنود ──
  const b = await newOrder([items[0], items[1]], tables[1]);
  const [i1, i2] = b.items;
  assert.equal((await post(`/api/orders/${b.id}/splits`, { groups: [{ item_ids: [i1.id] }, { item_ids: [i1.id] }] })).status, 400); // بند مكرر وبند ناقص
  const byItems = await post(`/api/orders/${b.id}/splits`, { groups: [{ label: "أحمد", item_ids: [i1.id] }, { label: "سارة", item_ids: [i2.id] }] });
  assert.equal(byItems.status, 201);
  const itemSplits = (await byItems.json()).splits;
  assert.equal(Number(itemSplits.reduce((t, s) => t + Number(s.amount_due), 0).toFixed(2)), Number(b.grand_total));
  assert.equal(itemSplits.find((s) => s.label === "أحمد").items[0].name, i1.name);
  assert.equal((await call(`/api/orders/${b.id}/splits/${itemSplits[0].id}`, { method: "DELETE", token: cashier })).status, 200);

  // ── دمج طلبين غير مدفوعين ──
  const m1 = await newOrder([items[0]], tables[1]);
  const m2 = await newOrder([items[1]], tables[2]);
  assert.equal((await post(`/api/orders/${m1.id}/merge`, { source_order_id: m1.id })).status, 400);
  const merged = await post(`/api/orders/${m1.id}/merge`, { source_order_id: m2.id });
  assert.equal(merged.status, 200);
  const mo = (await merged.json()).order;
  assert.equal(mo.items.length, 2);
  assert.ok(Math.abs(Number(mo.grand_total) - (Number(m1.grand_total) + Number(m2.grand_total))) < 0.011);
  const src = (await (await call(`/api/orders/${m2.id}`, { token: cashier })).json()).order;
  assert.equal(src.status, "cancelled");
  assert.equal(Number(src.grand_total), 0);

  // ── نقل لطاولة أخرى ──
  const moved = await post(`/api/orders/${mo.id}/transfer`, { table_id: tables[2].id });
  assert.equal(moved.status, 200);
  assert.equal((await moved.json()).order.table_id, tables[2].id);
  assert.equal((await post(`/api/orders/${mo.id}/transfer`, { table_id: tables[2].id })).status, 400); // نفس الطاولة
  assert.equal((await post(`/api/orders/${a.id}/transfer`, { table_id: tables[0].id })).status, 400); // مدفوع
});

test("printing: tickets by station without prices, agent claim/retry/backoff, receipt, reprint rules", async () => {
  const cashier = await session("0503333333", "123456");
  const manager = await session("0502222222", "Admin@1234");
  await openShift(cashier);
  const restaurantId = JSON.parse(Buffer.from(cashier.split(".")[1], "base64url")).restaurant_id;

  const agent = (path, body, token = `${restaurantId}:${process.env.PRINT_AGENT_TOKEN}`) =>
    fetch(`${base}/printing/agent${path}`, {
      method: "POST", headers: { "content-type": "application/json", "x-print-token": token }, body: JSON.stringify(body),
    });
  const report = (id, status, error) => agent(`/jobs/${id}/result`, { status, error });
  // يسحب حتى يصل لمهمة طلبنا؛ ما عداها (من اختبارات أخرى) يُعلَّم مطبوعًا
  const claimMine = async (orderId, stations) => {
    for (let i = 0; i < 300; i++) {
      const { job } = await (await agent("/claim", { stations, printer_name: "TestPrinter" })).json();
      if (!job) return null;
      if (job.order_id === orderId) return job;
      await report(job.id, "printed");
    }
    return null;
  };

  assert.equal((await agent("/claim", {}, "bad-token")).status, 401);
  assert.equal((await agent("/claim", {}, `${restaurantId}:wrong`)).status, 401);

  // طلب بصنفين من قسمين: مطبخ + مشروبات
  const { categories } = await (await call("/api/menu", { token: cashier })).json();
  const pick = (station) => categories.find((c) => c.station === station)?.menu_items.find((m) => m.is_available);
  const kitchenItem = categories.flatMap((c) => c.menu_items).find((m) => m.is_available && m === pick("kitchen")) || pick("kitchen");
  const barItem = pick("bar");
  assert.ok(kitchenItem && barItem, "seed needs kitchen and bar items");
  const { tables } = await (await call("/api/tables", { token: cashier })).json();
  const { order } = await (await call("/api/orders", {
    method: "POST", token: cashier,
    body: { table_id: tables[0].id, items: [{ menu_item_id: kitchenItem.id, quantity: 1 }, { menu_item_id: barItem.id, quantity: 2 }] },
  })).json();

  const none = await (await call(`/api/print/jobs?order_id=${order.id}`, { token: cashier })).json();
  assert.equal(none.jobs.length, 0); // لا تذاكر قبل التأكيد

  const patch = (s) => call(`/api/orders/${order.id}/status`, { method: "PATCH", token: cashier, body: { status: s } });
  assert.equal((await patch("confirmed")).status, 200);
  const jobs = (await (await call(`/api/print/jobs?order_id=${order.id}`, { token: cashier })).json()).jobs;
  assert.deepEqual(jobs.map((j) => j.station).sort(), ["bar", "kitchen"]);
  const detail = (await (await call(`/api/print/jobs/${jobs[0].id}`, { token: cashier })).json()).job;
  assert.ok(!JSON.stringify(detail.payload).toLowerCase().includes("price")); // تذكرة المطبخ بلا أسعار
  assert.equal(detail.payload.table, tables[0].table_number);

  // فشل الطباعة: المهمة تعود للطابور ولا تُسحب فورًا (تراجع تصاعدي)
  const first = await claimMine(order.id, ["kitchen"]);
  assert.ok(first && first.station === "kitchen" && first.attempts === 1);
  assert.equal((await report(first.id, "failed", "printer offline")).status, 200);
  assert.equal(await claimMine(order.id, ["kitchen"]), null);
  const queued = (await (await call(`/api/print/jobs/${first.id}`, { token: cashier })).json()).job;
  assert.equal(queued.status, "queued");
  assert.equal(queued.last_error, "printer offline");

  // طابعة المشروبات تعمل بشكل مستقل
  const bar = await claimMine(order.id, ["bar"]);
  assert.ok(bar && bar.station === "bar");
  assert.equal((await report(bar.id, "printed")).status, 200);
  assert.equal((await report(bar.id, "printed")).status, 409); // لا نتيجة مزدوجة

  // الدفع لا يتأثر بفشل الطابعة، وبعد الانتظار تُطبع التذكرة العالقة
  for (const s of ["preparing", "ready", "served"]) assert.equal((await patch(s)).status, 200);
  const paid = await call(`/api/orders/${order.id}/pay`, {
    method: "PATCH", token: cashier, body: { amount: Number(order.grand_total), payment_method: "cash" },
    headers: { "idempotency-key": `print-pay-${RUN}` },
  });
  assert.equal((await paid.json()).order.status, "paid");

  await new Promise((r) => setTimeout(r, 2200));
  const retry = await claimMine(order.id, ["kitchen"]);
  assert.ok(retry && retry.id === first.id && retry.attempts === 2);
  assert.equal((await report(retry.id, "printed")).status, 200);

  // الفاتورة بعد الدفع
  const receipt = await claimMine(order.id, ["cashier"]);
  assert.ok(receipt && receipt.type === "receipt");
  assert.equal(receipt.payload.totals.grand_total, Number(order.grand_total));
  assert.equal(receipt.payload.payments[0].method, "cash");
  assert.ok(receipt.payload.restaurant.name);
  assert.equal((await report(receipt.id, "printed")).status, 200);

  // إعادة الطباعة: السبب إلزامي بعد الأولى
  const reprint = (body) => call("/api/print/jobs", { method: "POST", token: cashier, body: { order_id: order.id, type: "receipt", ...body } });
  assert.equal((await reprint({})).status, 400);
  const again = await reprint({ reason: "customer lost the receipt" });
  assert.equal(again.status, 201);
  const reJob = (await again.json()).jobs[0];
  assert.equal(reJob.reprint_count, 1);
  assert.equal((await call(`/api/print/jobs/${reJob.id}/retry`, { method: "POST", token: cashier })).status, 409); // ليست فاشلة
  assert.equal((await call(`/api/print/jobs/${reJob.id}/cancel`, { method: "POST", token: cashier })).status, 200);

  const printers = await (await call("/api/print/printers", { token: manager })).json();
  assert.ok(printers.printers.some((p) => p.name === "TestPrinter" && p.printed >= 3));
});

test("menu admin: categories, items with recipe → stock deduction, toggle, delete rules", async () => {
  const manager = await session("0502222222", "Admin@1234");
  const cashier = await session("0503333333", "123456");
  await openShift(cashier);
  const json = async (res) => res.json();

  const cat = await call("/api/menu/categories", { method: "POST", token: manager, body: { name: `Cat ${RUN}`, station: "kitchen", sort_order: 90 } });
  assert.equal(cat.status, 201);
  const category = (await cat.json()).category;
  assert.equal((await call("/api/menu/categories", { method: "POST", token: manager, body: { name: `Cat ${RUN}` } })).status, 409);
  assert.equal((await call("/api/menu/categories", { method: "POST", token: cashier, body: { name: "x" } })).status, 403);

  const stock = (await json(await call("/api/inventory", { method: "POST", token: manager, body: { name: `Flour ${RUN}`, unit: "kg", quantity: 10 } }))).item;
  const itemBody = { category_id: category.id, code: `I${RUN}`, name: `Item ${RUN}`, price: 20, ingredients: [{ inventory_item_id: stock.id, qty_per_unit: 0.5 }] };
  const made = await call("/api/menu/items", { method: "POST", token: manager, body: itemBody });
  assert.equal(made.status, 201);
  const item = (await made.json()).item;
  assert.equal(item.ingredients_count, 1);
  assert.equal((await call("/api/menu/items", { method: "POST", token: manager, body: itemBody })).status, 409); // كود مكرر
  assert.equal((await call("/api/menu/items", { method: "POST", token: manager, body: { ...itemBody, code: "Z", category_id: stock.id } })).status, 400); // فئة غير موجودة

  // الصنف يظهر في قائمة الـ POS؛ التأكيد يخصم المخزون حسب الوصفة (2 × 0.5 = 1)
  const menu = await json(await call("/api/menu", { token: cashier }));
  assert.ok(menu.categories.find((c) => c.id === category.id).menu_items.some((m) => m.id === item.id));
  const { tables } = await json(await call("/api/tables", { token: cashier }));
  const order = (await json(await call("/api/orders", { method: "POST", token: cashier, body: { table_id: tables[0].id, items: [{ menu_item_id: item.id, quantity: 2 }] } }))).order;
  assert.equal((await call(`/api/orders/${order.id}/status`, { method: "PATCH", token: cashier, body: { status: "confirmed" } })).status, 200);
  const after = (await json(await call("/api/inventory", { token: manager }))).items.find((i) => i.id === stock.id);
  assert.equal(Number(after.quantity), 9);

  // تعديل الوصفة
  assert.equal((await call(`/api/menu/items/${item.id}/recipe`, { method: "PUT", token: manager, body: { ingredients: [{ inventory_item_id: stock.id, qty_per_unit: 1.5 }] } })).status, 200);
  assert.equal(Number((await json(await call(`/api/menu/items/${item.id}/recipe`, { token: manager }))).ingredients[0].qty_per_unit), 1.5);

  // إيقاف سريع: الصنف الموقوف لا يُطلب
  const off = await call(`/api/menu/items/${item.id}/toggle`, { method: "PATCH", token: cashier, body: { is_available: false } });
  assert.equal(off.status, 200);
  assert.equal((await call("/api/orders", { method: "POST", token: cashier, body: { table_id: tables[0].id, items: [{ menu_item_id: item.id, quantity: 1 }] } })).status, 400);

  // سعر جديد لا يغيّر الطلب القديم
  await call(`/api/menu/items/${item.id}`, { method: "PATCH", token: manager, body: { price: 99, is_available: true } });
  const old = (await json(await call(`/api/orders/${order.id}`, { token: cashier }))).order;
  assert.equal(Number(old.items[0].unit_price), 20);

  // حذف: صنف له طلبات يُعطَّل، وصنف جديد يُحذف فعليًا
  assert.deepEqual(await json(await call(`/api/menu/items/${item.id}`, { method: "DELETE", token: manager })), { deleted: false, deactivated: true });
  const spare = (await json(await call("/api/menu/items", { method: "POST", token: manager, body: { category_id: category.id, name: `Spare ${RUN}`, price: 5 } }))).item;
  assert.deepEqual(await json(await call(`/api/menu/items/${spare.id}`, { method: "DELETE", token: manager })), { deleted: true, deactivated: false });
  const listed = await json(await call(`/api/menu/items?category_id=${category.id}&active=false`, { token: manager }));
  assert.equal(listed.total, 1);
  const searched = await call(`/api/menu/items?q=${encodeURIComponent(`Item ${RUN}`)}`, { token: manager }); // بحث بالاسم أو الكود
  assert.equal(searched.status, 200);
  assert.equal((await searched.json()).total, 1);

  // ترتيب الفئات وحذفها
  const empty = (await json(await call("/api/menu/categories", { method: "POST", token: manager, body: { name: `Empty ${RUN}` } }))).category;
  assert.equal((await call("/api/menu/categories/reorder", { method: "PATCH", token: manager, body: { ids: [empty.id, category.id] } })).status, 200);
  assert.deepEqual(await json(await call(`/api/menu/categories/${empty.id}`, { method: "DELETE", token: manager })), { deleted: true, deactivated: false });
  assert.deepEqual(await json(await call(`/api/menu/categories/${category.id}`, { method: "DELETE", token: manager })), { deleted: false, deactivated: true });
});

test("tables admin: create, duplicate, status, delete vs deactivate", async () => {
  const manager = await session("0502222222", "Admin@1234");
  const cashier = await session("0503333333", "123456");
  const num = 1000 + Math.floor(Math.random() * 8000);

  const made = await call("/api/tables", { method: "POST", token: manager, body: { table_number: num, capacity: 6, area: "Terrace" } });
  assert.equal(made.status, 201);
  const table = (await made.json()).table;
  assert.equal((await call("/api/tables", { method: "POST", token: manager, body: { table_number: num } })).status, 409);
  assert.equal((await call("/api/tables", { method: "POST", token: cashier, body: { table_number: num + 1 } })).status, 403);

  assert.equal((await call(`/api/tables/${table.id}`, { method: "PATCH", token: manager, body: { capacity: 8 } })).status, 200);
  const status = (s) => call(`/api/tables/${table.id}/status`, { method: "PATCH", token: cashier, body: { status: s } });
  assert.equal((await status("reserved")).status, 200);
  assert.equal((await status("maintenance")).status, 400); // ليست حالة في القاعدة
  await status("free");

  // طلب مفتوح يمنع الحذف؛ بعد الإلغاء تُعطَّل لأن لها تاريخًا
  const { categories } = await (await call("/api/menu", { token: cashier })).json();
  const item = categories.flatMap((c) => c.menu_items).find((m) => m.is_available);
  const { order } = await (await call("/api/orders", { method: "POST", token: cashier, body: { table_id: table.id, items: [{ menu_item_id: item.id, quantity: 1 }] } })).json();
  assert.equal((await call(`/api/tables/${table.id}`, { method: "DELETE", token: manager })).status, 400);
  const detail = await (await call(`/api/tables/${table.id}`, { token: cashier })).json();
  assert.equal(detail.open_orders.length, 1);
  await call(`/api/orders/${order.id}/status`, { method: "PATCH", token: cashier, body: { status: "cancelled" } });
  assert.deepEqual(await (await call(`/api/tables/${table.id}`, { method: "DELETE", token: manager })).json(), { deleted: false, deactivated: true });

  const visible = async (token, q = "") => (await (await call(`/api/tables${q}`, { token })).json()).tables.some((t) => t.id === table.id);
  assert.equal(await visible(cashier), false);
  assert.equal(await visible(manager, "?all=true"), true);

  const fresh = (await (await call("/api/tables", { method: "POST", token: manager, body: { table_number: num + 1 } })).json()).table;
  assert.deepEqual(await (await call(`/api/tables/${fresh.id}`, { method: "DELETE", token: manager })).json(), { deleted: true, deactivated: false });
});

test("staff admin: create with pin, privilege rules, salary visibility, sessions revoked", async () => {
  const admin = await session("0501111111", "Admin@1234");
  const manager = await session("0502222222", "Admin@1234");
  const cashier = await session("0503333333", "123456");
  const phone = `05${String(Math.floor(Math.random() * 1e8)).padStart(8, "0")}`;

  assert.equal((await call("/api/staff", { token: cashier })).status, 403);
  assert.equal((await call("/api/staff", { method: "POST", token: manager, body: { name: "Bad", phone, role: "cashier", pin: "123" } })).status, 400); // PIN 6 أرقام
  assert.equal((await call("/api/staff", { method: "POST", token: manager, body: { name: "Mgr", phone, role: "manager", password: "StrongPass-123" } })).status, 403); // المدير لا ينشئ مديرًا
  assert.equal((await call("/api/staff", { method: "POST", token: manager, body: { name: "Pay", phone, role: "cashier", pin: "654321", monthly_salary: 3000 } })).status, 403); // الراتب للأدمن

  const made = await call("/api/staff", { method: "POST", token: manager, body: { name: `Cashier ${RUN}`, phone, role: "cashier", pin: "654321" } });
  assert.equal(made.status, 201);
  const staff = (await made.json()).staff;
  assert.equal(staff.has_pin, true);
  assert.equal(JSON.stringify(staff).includes("hash"), false);
  assert.equal((await call("/api/staff", { method: "POST", token: manager, body: { name: "Dup", phone, role: "waiter", pin: "111222" } })).status, 409);

  const loggedIn = await login(phone, "654321");
  assert.equal(loggedIn.status, 200);
  const first = await loggedIn.json();

  // الراتب: الأدمن يضبطه ويراه، والمدير لا يراه
  assert.equal((await call(`/api/staff/${staff.id}`, { method: "PATCH", token: admin, body: { monthly_salary: 3500 } })).status, 200);
  const seenByAdmin = (await (await call("/api/staff", { token: admin })).json()).staff.find((s) => s.id === staff.id);
  const seenByManager = (await (await call("/api/staff", { token: manager })).json()).staff.find((s) => s.id === staff.id);
  assert.equal(Number(seenByAdmin.monthly_salary), 3500);
  assert.equal(seenByManager.monthly_salary, null);

  // تغيير الـ PIN يُنهي الجلسات القديمة
  assert.equal((await call(`/api/staff/${staff.id}`, { method: "PATCH", token: manager, body: { pin: "111999" } })).status, 200);
  assert.equal((await call("/api/auth/refresh", { method: "POST", body: { refresh_token: first.refresh_token } })).status, 401);
  assert.equal((await login(phone, "654321")).status, 401);
  assert.equal((await login(phone, "111999")).status, 200);

  // قيود ذاتية: لا تعطيل للنفس ولا تغيير دور النفس
  const me = (await (await call("/api/staff", { token: manager })).json()).staff.find((s) => s.phone === "0502222222");
  assert.equal((await call(`/api/staff/${me.id}`, { method: "DELETE", token: manager })).status, 400);
  assert.equal((await call(`/api/staff/${me.id}`, { method: "PATCH", token: manager, body: { role: "cashier" } })).status, 400);

  // التعطيل: لا دخول بعده
  assert.equal((await call(`/api/staff/${staff.id}`, { method: "DELETE", token: manager })).status, 200);
  assert.equal((await login(phone, "111999")).status, 401);
  const inactive = (await (await call("/api/staff?active=false", { token: manager })).json()).staff;
  assert.ok(inactive.some((s) => s.id === staff.id));
});
