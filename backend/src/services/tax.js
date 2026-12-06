"use strict";

/**
 * Compute the tax amount for a given net subtotal.
 *
 * tax_mode 'inclusive': tax is already inside the price; extract it.
 * tax_mode 'exclusive': tax is added on top.
 *
 * Returns { net, tax, total } all rounded to 2 decimals.
 */
function computeTax(subtotal, taxRate, taxMode) {
  const rate = Number(taxRate) || 0;
  const base = Number(subtotal) || 0;
  let net = base;
  let tax = 0;
  let total = base;

  if (rate <= 0) {
    return { net: round2(net), tax: 0, total: round2(total) };
  }

  if (taxMode === "inclusive") {
    // price includes tax: tax = total - total/(1+rate)
    tax = base - base / (1 + rate);
    net = base - tax;
    total = base;
  } else {
    tax = base * rate;
    net = base;
    total = base + tax;
  }

  return { net: round2(net), tax: round2(tax), total: round2(total) };
}

function round2(n) {
  return Math.round(Number(n) * 100) / 100;
}

module.exports = { computeTax, round2 };