"use strict";

/**
 * VAT for order lines.
 *
 * The restaurant row decides both numbers: `tax_mode` says whether menu prices
 * already contain VAT ('inclusive', the Saudi default) or are net prices with
 * VAT added ('exclusive'), and `tax_rate` is the rate (0.15 by default).
 *
 * The split is computed per line and rounded to halalas there, then summed by
 * `recalc_order_total`. Rounding at the line is what keeps a printed/UBL invoice
 * equal to the sum of its lines; rounding the order total instead would drift
 * by a halala on multi-line receipts.
 */

/** Money is NUMERIC(12,2): round half away from zero at the cent. */
function roundMoney(value) {
  const n = Number(value) || 0;
  const sign = n < 0 ? -1 : 1;
  return (sign * Math.round((Math.abs(n) + Number.EPSILON) * 100)) / 100;
}

/**
 * @param {object} line
 * @param {number} line.gross charged amount for the line (after line discount)
 * @param {number} [line.taxRate] e.g. 0.15
 * @param {"inclusive"|"exclusive"} [line.taxMode]
 * @returns {{net: number, tax: number, rate: number}}
 */
function computeLineTax({ gross, taxRate = 0.15, taxMode = "inclusive" }) {
  const rate = Number(taxRate) || 0;
  const amount = roundMoney(gross);
  if (amount < 0) throw new Error("line amount must not be negative");

  if (taxMode === "exclusive") {
    return { net: amount, tax: roundMoney(amount * rate), rate };
  }

  // Inclusive: back VAT out of the price instead of adding it on top.
  const net = rate > 0 ? roundMoney(amount / (1 + rate)) : amount;
  return { net, tax: roundMoney(amount - net), rate };
}

/**
 * VAT on an order-level fee (delivery, service charge).
 *
 * Same rule as prices: an inclusive fee already contains its VAT, so the VAT is
 * backed out and reported inside the fee; an exclusive fee is net and its VAT is
 * added on top. A non-taxable fee is a net line with no VAT. This mirrors the
 * arithmetic in recalc_order_total (migration 27) exactly, so an invoice line
 * built from it carries the same halalas the order total charged.
 *
 * @param {object} fee
 * @param {number} fee.amount the fee as charged (gross in inclusive mode)
 * @param {number} [fee.taxRate]
 * @param {"inclusive"|"exclusive"} [fee.taxMode]
 * @param {boolean} [fee.taxable]
 * @returns {{gross: number, net: number, tax: number, rate: number}}
 */
function computeFeeTax({ amount, taxRate = 0.15, taxMode = "inclusive", taxable = true }) {
  const gross = roundMoney(amount);
  if (gross < 0) throw new Error("fee amount must not be negative");
  if (!taxable) return { gross, net: gross, tax: 0, rate: 0 };

  const rate = Number(taxRate) || 0;
  if (rate === 0) return { gross, net: gross, tax: 0, rate: 0 };
  if (taxMode === "exclusive") {
    return { gross, net: gross, tax: roundMoney(gross * rate), rate };
  }
  const tax = roundMoney((gross * rate) / (1 + rate));
  return { gross, net: roundMoney(gross - tax), tax, rate };
}

/** The restaurant's VAT settings; the order's lines snapshot rate and mode. */
async function taxSettings(db, restaurantId) {
  const result = await db.query(
    "SELECT tax_mode, tax_rate, service_charge_rate FROM restaurants WHERE id = $1",
    [restaurantId]
  );
  if (result.rows.length === 0) {
    throw new Error("restaurant not found for tax settings");
  }
  return {
    taxMode: result.rows[0].tax_mode,
    taxRate: Number(result.rows[0].tax_rate),
    // The service charge is computed once at creation; its VAT is added by
    // recalc_order_total together with the delivery fee's.
    serviceChargeRate: Number(result.rows[0].service_charge_rate) || 0,
  };
}

/**
 * Split `totalGross - discountTotal` across lines in proportion to their gross.
 * Pure, so the rounding rules are unit-tested without a database: each share is
 * rounded at the halala and the last line takes the remainder, keeping the
 * shares equal to the target exactly.
 */
function allocateGross(grosses, discountTotal) {
  const rounded = grosses.map((gross) => roundMoney(gross));
  const totalGross = roundMoney(rounded.reduce((sum, gross) => sum + gross, 0));
  const target = roundMoney(Math.max(0, totalGross - (Number(discountTotal) || 0)));

  const shares = [];
  let cumulative = 0;
  let allocated = 0;
  for (let i = 0; i < rounded.length; i += 1) {
    cumulative = roundMoney(cumulative + rounded[i]);
    const isLast = i === rounded.length - 1;
    const upTo = isLast || totalGross <= 0 ? target : roundMoney((target * cumulative) / totalGross);
    shares.push(roundMoney(upTo - allocated));
    allocated = upTo;
  }
  return { totalGross, target, shares };
}

/**
 * Spread an order-level discount over the lines it applies to.
 *
 * The bill the guest pays is gross - discount, and the VAT on a discounted
 * invoice must be the VAT inside that amount. Each line's discounted gross is
 * its share of the target, rounded at the halala; the last line takes the
 * remainder so the shares still add up to the target exactly. Calling it with
 * discountTotal = 0 restores the undiscounted lines (removing a discount).
 *
 * Line rows are the invoice snapshot, so this rewrites their net/tax; the
 * pre-discount price stays in unit_price for audit.
 */
async function applyDiscountToLines(client, { orderId, restaurantId, discountTotal }) {
  const { taxMode, taxRate } = await taxSettings(client, restaurantId);
  const lines = await client.query(
    `SELECT id, unit_price, qty, modifier_delta, line_discount
       FROM order_items WHERE order_id = $1 AND restaurant_id = $2
      ORDER BY created_at, id`,
    [orderId, restaurantId]
  );
  if (lines.rows.length === 0) return;

  const grosses = lines.rows.map((line) =>
    roundMoney(
      Number(line.unit_price) * Number(line.qty) +
        Number(line.modifier_delta || 0) -
        Number(line.line_discount || 0)
    )
  );
  const { shares } = allocateGross(grosses, discountTotal);

  for (let i = 0; i < lines.rows.length; i += 1) {
    const split = computeLineTax({ gross: shares[i], taxRate, taxMode });
    await client.query(
      "UPDATE order_items SET line_total = $1, line_tax_amount = $2, line_tax_rate = $3 WHERE id = $4 AND restaurant_id = $5",
      [split.net, split.tax, split.rate, lines.rows[i].id, restaurantId]
    );
  }
}

module.exports = {
  roundMoney,
  computeLineTax,
  computeFeeTax,
  taxSettings,
  allocateGross,
  applyDiscountToLines,
};
