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

/** The restaurant's VAT settings; the order's lines snapshot both. */
async function taxSettings(db, restaurantId) {
  const result = await db.query(
    "SELECT tax_mode, tax_rate FROM restaurants WHERE id = $1",
    [restaurantId]
  );
  if (result.rows.length === 0) {
    throw new Error("restaurant not found for tax settings");
  }
  return {
    taxMode: result.rows[0].tax_mode,
    taxRate: Number(result.rows[0].tax_rate),
  };
}

module.exports = { roundMoney, computeLineTax, taxSettings };
