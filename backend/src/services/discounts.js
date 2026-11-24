"use strict";

/**
 * الخصومات والضريبة (docs/PROJECT_GUIDE.md §16.9): الخصم يُحسب قبل الضريبة.
 * القاعدة تحسب grand_total = Σline_total − discount_total + Σline_tax_amount، لذلك:
 *  - line_total يبقى صافي البند قبل الخصم، ويُسجَّل نصيب البند من الخصم في line_discount،
 *  - وتُعاد ضريبة البند على (line_total − line_discount) حتى لا تُدفع ضريبة على مبلغ مخصوم.
 */
const { round2 } = require("./orders");

/** يوزّع مبلغًا (بالهللات) على بنود بنسبة سعتها المتبقية، مع أكبر باقٍ حتى يطابق المجموع تمامًا. */
function allocateCents(totalCents, capacities) {
  const sumCap = capacities.reduce((a, b) => a + b, 0);
  if (sumCap <= 0 || totalCents <= 0) return capacities.map(() => 0);
  const total = Math.min(totalCents, sumCap);
  const raw = capacities.map((c) => (total * c) / sumCap);
  const out = raw.map(Math.floor);
  let left = total - out.reduce((a, b) => a + b, 0);
  const byFraction = raw.map((r, i) => ({ i, frac: r - Math.floor(r) })).sort((a, b) => b.frac - a.frac);
  for (const { i } of byFraction) {
    if (left <= 0) break;
    if (out[i] < capacities[i]) { out[i] += 1; left -= 1; }
  }
  return out;
}

const loadItems = async (client, orderId) =>
  (
    await client.query(
      `SELECT oi.id, oi.menu_item_id, mi.category_id, oi.line_total, oi.line_discount, oi.unit_price,
              oi.modifier_delta, oi.qty, oi.line_tax_rate
         FROM order_items oi JOIN menu_items mi ON mi.id = oi.menu_item_id
        WHERE oi.order_id = $1 ORDER BY oi.sort_order, oi.id`,
      [orderId]
    )
  ).rows;

/** البنود التي ينطبق عليها الخصم حسب نطاقه. */
function eligibleItems(items, { orderItemId, scope, appliesTo }) {
  if (orderItemId) return items.filter((i) => i.id === orderItemId);
  if (scope === "category") return items.filter((i) => i.category_id === appliesTo);
  if (scope === "item") return items.filter((i) => i.menu_item_id === appliesTo);
  return items;
}

/** صافي المبلغ القابل للخصم (بعد الخصومات السابقة). */
async function eligibleNet(client, orderId, target) {
  const items = eligibleItems(await loadItems(client, orderId), target);
  return round2(items.reduce((t, i) => t + Number(i.line_total) - Number(i.line_discount), 0));
}

function computeAmount({ type, value, eligible, maxDiscount }) {
  let amount = type === "percent" ? (eligible * Number(value)) / 100 : Number(value);
  if (maxDiscount) amount = Math.min(amount, Number(maxDiscount));
  return round2(Math.min(amount, eligible));
}

/** يعيد توزيع كل خصومات الطلب على البنود ثم يحدّث الإجماليات وحالة الدفع. */
async function reallocateDiscounts(client, orderId) {
  const { rows: orders } = await client.query("SELECT tax_mode FROM orders WHERE id = $1", [orderId]);
  const taxMode = orders[0].tax_mode;
  const items = await loadItems(client, orderId);
  const { rows: discounts } = await client.query(
    `SELECT od.amount, od.order_item_id, d.scope, d.applies_to
       FROM order_discounts od LEFT JOIN discounts d ON d.id = od.discount_id
      WHERE od.order_id = $1 ORDER BY od.created_at, od.id`,
    [orderId]
  );

  const capacity = new Map(items.map((i) => [i.id, Math.round(Number(i.line_total) * 100)]));
  const given = new Map(items.map((i) => [i.id, 0]));
  for (const d of discounts) {
    const eligible = eligibleItems(items, { orderItemId: d.order_item_id, scope: d.scope, appliesTo: d.applies_to });
    const caps = eligible.map((i) => capacity.get(i.id) - given.get(i.id));
    const alloc = allocateCents(Math.round(Number(d.amount) * 100), caps);
    eligible.forEach((i, k) => given.set(i.id, given.get(i.id) + alloc[k]));
  }

  for (const i of items) {
    const discount = given.get(i.id) / 100;
    const net = Number(i.line_total);
    const rate = Number(i.line_tax_rate);
    let tax;
    if (discount > 0) tax = round2((net - discount) * rate);
    else if (taxMode === "inclusive") tax = round2(round2((Number(i.unit_price) + Number(i.modifier_delta)) * Number(i.qty)) - net);
    else tax = round2(net * rate);
    await client.query("UPDATE order_items SET line_discount = $2, line_tax_amount = $3 WHERE id = $1", [i.id, discount, tax]);
  }

  await client.query(
    "UPDATE orders SET discount_total = (SELECT COALESCE(SUM(amount), 0) FROM order_discounts WHERE order_id = $1) WHERE id = $1",
    [orderId]
  );
  await client.query("SELECT recalc_order_total($1)", [orderId]);
  await client.query("SELECT recalc_order_payment_status($1)", [orderId]);
}

module.exports = { allocateCents, eligibleNet, computeAmount, reallocateDiscounts };
