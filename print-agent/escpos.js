"use strict";

/**
 * ESC/POS builders for the print agent.
 *
 * Pure functions only: they turn a `print_jobs` row into the text a human
 * reads and the byte buffer a thermal printer understands. No I/O here, so the
 * output is unit-testable without a printer.
 *
 * Arabic note: ESC/POS itself carries bytes, not Unicode. Arabic needs the
 * printer's CP1256 code page (`FS &` / `ESC t 22`, model-dependent), which is a
 * property of the specific printer, not of the job. This module emits UTF-8
 * text and the transport sends it as-is; configure the printer's code page to
 * CP1256 on the device (documented in the guide) rather than guessing here.
 */

const WIDTH = 42; // 80mm paper at the default font

const CMD = {
  init: "\x1b@",
  alignLeft: "\x1ba\x00",
  alignCenter: "\x1ba\x01",
  boldOn: "\x1bE\x01",
  boldOff: "\x1bE\x00",
  doubleOn: "\x1d!\x11",
  doubleOff: "\x1d!\x00",
  feed: (n = 1) => `\x1bd${String.fromCharCode(n)}`,
  cut: "\x1dVA\x03",
  beep: "\x1bB\x03\x02",
};

const TYPE_TITLES = {
  kitchen_ticket: "KITCHEN",
  receipt: "RECEIPT",
  credit_note: "CREDIT NOTE",
  shift_report: "SHIFT REPORT",
};

function money(value) {
  const n = Number(value || 0);
  return n.toFixed(2);
}

function line(char = "-") {
  return char.repeat(WIDTH);
}

function padRow(left, right) {
  const l = String(left);
  const r = String(right);
  if (l.length >= WIDTH - r.length) return `${l} ${r}`;
  return l + " ".repeat(WIDTH - l.length - r.length) + r;
}

function wrap(text, width = WIDTH) {
  const words = String(text).split(/\s+/).filter(Boolean);
  const lines = [];
  let current = "";
  for (const word of words) {
    if (!current.length) {
      current = word;
    } else if (current.length + 1 + word.length <= width) {
      current += " " + word;
    } else {
      lines.push(current);
      current = word;
    }
  }
  if (current.length) lines.push(current);
  return lines;
}

/** Build the printable text for a job; used by the console transport and tests. */
function renderText(job) {
  const payload = job.payload || {};
  const lines = [];
  const title = TYPE_TITLES[job.type] || String(job.type || "PRINT").toUpperCase();

  lines.push(title);
  if (payload.restaurant_name) lines.push(String(payload.restaurant_name));
  if (job.station) lines.push(`station: ${job.station}`);
  if (payload.unit_name) lines.push(`unit: ${payload.unit_name}`);
  if (payload.is_addition) lines.push("** ADDITION **");
  if (payload.order_number) lines.push(`order: ${payload.order_number}`);
  if (payload.table_number) lines.push(`table: ${payload.table_number}`);
  if (payload.customer_name) lines.push(`customer: ${payload.customer_name}`);
  if (payload.delivery_address) lines.push(`address: ${payload.delivery_address}`);
  if (payload.created_at) lines.push(`time: ${payload.created_at}`);
  lines.push(line());

  for (const item of payload.items || []) {
    const qty = item.qty ?? item.quantity ?? 1;
    const name = item.name || item.name_snapshot || "item";
    if (job.type === "kitchen_ticket") {
      lines.push(`${qty} x ${name}`);
    } else {
      lines.push(padRow(`${qty} x ${name}`, money(item.line_total ?? Number(item.unit_price || 0) * qty)));
    }
    for (const modifier of item.modifiers || []) {
      const label = typeof modifier === "string" ? modifier : modifier.name;
      if (label) lines.push(`  + ${label}`);
    }
    if (item.notes) {
      for (const note of wrap(`  * ${item.notes}`)) lines.push(note);
    }
  }

  lines.push(line());

  if (job.type === "shift_report") {
    if (payload.staff_name) lines.push(`staff: ${payload.staff_name}`);
    if (payload.opened_at) lines.push(`opened: ${payload.opened_at}`);
    if (payload.closed_at) lines.push(`closed: ${payload.closed_at}`);
    lines.push(line());
    lines.push(padRow("opening", money(payload.opening_cash)));
    if (payload.blind) {
      if (Number(payload.paid_out || 0) !== 0) lines.push(padRow("paid out", money(payload.paid_out)));
      lines.push("blind count: expected cash and difference are hidden");
    } else {
      if (payload.cash_sales !== undefined) lines.push(padRow("cash sales", money(payload.cash_sales)));
      if (Number(payload.cash_refunds || 0) !== 0) lines.push(padRow("cash refunds", money(payload.cash_refunds)));
      if (Number(payload.paid_out || 0) !== 0) lines.push(padRow("paid out", money(payload.paid_out)));
      if (Number(payload.cash_drops || 0) !== 0) lines.push(padRow("cash drop", money(payload.cash_drops)));
      lines.push(padRow("expected", money(payload.expected_cash)));
      lines.push(padRow("counted", money(payload.counted_cash)));
      lines.push(padRow("difference", money(payload.difference)));
    }
  }

  if (job.type !== "kitchen_ticket") {
    if (payload.subtotal !== undefined) lines.push(padRow("subtotal", money(payload.subtotal)));
    if (payload.discount_total !== undefined) lines.push(padRow("discount", money(payload.discount_total)));
    if (payload.tax_amount !== undefined) lines.push(padRow("tax", money(payload.tax_amount)));
    if (payload.grand_total !== undefined) lines.push(padRow("TOTAL", money(payload.grand_total)));
    if (payload.refund_amount !== undefined) lines.push(padRow("refund", money(payload.refund_amount)));
    if (payload.payment_method) lines.push(padRow("paid by", String(payload.payment_method)));
  }

  if (payload.notes) {
    lines.push(line());
    for (const note of wrap(`notes: ${payload.notes}`)) lines.push(note);
  }
  if (payload.reprint_reason) {
    lines.push(`REPRINT: ${payload.reprint_reason}`);
  }

  lines.push("");
  return lines.join("\n");
}

/** Full ESC/POS byte stream: init, title in double size, body, feed, cut. */
function buildEscPos(job) {
  const body = renderText(job);
  const [first, ...rest] = body.split("\n");
  const chunks = [
    CMD.init,
    CMD.alignCenter,
    CMD.doubleOn,
    first + "\n",
    CMD.doubleOff,
    job.type === "kitchen_ticket" ? CMD.boldOn : "",
    CMD.alignLeft,
    rest.join("\n"),
    CMD.boldOff,
    CMD.feed(3),
    job.type === "kitchen_ticket" ? CMD.beep : "",
    CMD.cut,
  ];
  return Buffer.from(chunks.join(""), "utf8");
}

module.exports = { CMD, WIDTH, renderText, buildEscPos, money, padRow, wrap };
