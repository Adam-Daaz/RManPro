#!/usr/bin/env node
"use strict";

/**
 * RMan Print Agent — خدمة محلية على جهاز الكاشير/المطبخ (خارج Docker الـ API).
 * لا تصل لقاعدة البيانات؛ تتكلم مع الـ API فقط بتوكن جهاز:
 *   POST /printing/agent/claim            ← سحب أقدم مهمة جاهزة
 *   POST /printing/agent/jobs/:id/result  ← printed | failed + السبب
 * فشل الطابعة يُبلَّغ به فتعود المهمة للطابور بإعادة محاولة تصاعدية (يتحكم بها الخادم)، ولا يتأثر البيع.
 *
 * التشغيل:  node worker.js            (يعمل دائمًا)
 *           node worker.js --once     (يفرغ الطابور الحالي ثم يخرج — للاختبار)
 * الإعداد: config.json بجانب الملف (انسخ config.example.json) أو PRINT_AGENT_CONFIG=/path.json
 */
const fs = require("node:fs");
const net = require("node:net");
const path = require("node:path");

const config = JSON.parse(fs.readFileSync(process.env.PRINT_AGENT_CONFIG || path.join(__dirname, "config.json"), "utf8"));
const ONCE = process.argv.includes("--once");
const POLL_MS = config.poll_ms || 2000;
let running = true;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log(new Date().toISOString(), ...a);

async function api(pathname, body) {
  const res = await fetch(`${config.api_url}${pathname}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Print-Token": config.token },
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`${pathname} → HTTP ${res.status} ${data.error?.message || ""}`);
  return data;
}

/* ── تنسيق النص (عرض 32 حرفًا لورق 58mm و48 لورق 80mm) ── */
const money = (n) => Number(n).toFixed(2);
const center = (t, w) => " ".repeat(Math.max(0, Math.floor((w - [...t].length) / 2))) + t;
function twoCols(left, right, w) {
  const gap = w - [...left].length - [...right].length;
  return gap > 0 ? left + " ".repeat(gap) + right : `${left}\n${" ".repeat(Math.max(0, w - [...right].length))}${right}`;
}

function render(job, width) {
  const p = job.payload;
  const line = "-".repeat(width);
  const out = [];
  const when = new Date(p.created_at).toLocaleString("ar");

  if (job.type === "kitchen_ticket") {
    out.push(center(p.title, width), line);
    out.push(`طلب #${p.order_number}${p.table ? `  طاولة ${p.table}` : ""}`, when, line);
    for (const it of p.items) {
      out.push(`${it.quantity} x ${it.name}`);
      for (const m of it.modifiers) out.push(`   + ${m}`);
      if (it.notes) out.push(`   * ${it.notes}`);
    }
    if (p.notes) out.push(line, `ملاحظة: ${p.notes}`);
    if (job.reprint_count > 0) out.push(line, center(`*** إعادة طباعة (${job.reprint_count}) ***`, width));
  } else if (job.type === "receipt") {
    const r = p.restaurant;
    out.push(center(r.name, width), center(p.title, width));
    if (r.vat_number) out.push(center(`الرقم الضريبي: ${r.vat_number}`, width));
    out.push(line, `طلب #${p.order_number}${p.table ? `  طاولة ${p.table}` : ""}`, when, line);
    for (const it of p.items) out.push(twoCols(`${it.quantity} x ${it.name}`, money(it.total), width));
    out.push(line);
    out.push(twoCols("المجموع قبل الضريبة", money(p.totals.subtotal), width));
    if (p.totals.discount > 0) out.push(twoCols("الخصم", `-${money(p.totals.discount)}`, width));
    out.push(twoCols("الضريبة", money(p.totals.tax), width), twoCols("الإجمالي", money(p.totals.grand_total), width), line);
    for (const pay of p.payments) out.push(twoCols(pay.method, money(pay.amount), width));
    if (job.reprint_count > 0) out.push(line, center(`*** نسخة (${job.reprint_count}) ***`, width));
  } else {
    out.push(center(job.type, width), JSON.stringify(p).slice(0, width * 4));
  }
  return out.join("\n") + "\n";
}

/* ── التعريفات: console للاختبار، network لـ ESC/POS على TCP (المنفذ 9100 عادةً) ── */
const drivers = {
  async console(printer, text) {
    console.log(`\n┌── ${printer.name} ──\n${text}└──────────`);
  },
  network(printer, text) {
    const ESC_INIT = Buffer.from([0x1b, 0x40]);
    const CUT = Buffer.from([0x1d, 0x56, 0x42, 0x00]);
    const codepage = printer.codepage !== undefined ? Buffer.from([0x1b, 0x74, printer.codepage]) : Buffer.alloc(0);
    const data = Buffer.concat([ESC_INIT, codepage, Buffer.from(text + "\n\n\n", "utf8"), CUT]);
    return new Promise((resolve, reject) => {
      const socket = net.createConnection({ host: printer.host, port: printer.port || 9100 });
      socket.setTimeout(printer.timeout_ms || 5000, () => socket.destroy(new Error("printer timeout")));
      socket.once("error", reject);
      socket.once("connect", () => socket.end(data));
      socket.once("close", (hadError) => { if (!hadError) resolve(); });
    });
  },
};

async function runPrinter(printer) {
  const width = printer.width === 80 ? 48 : 32;
  const driver = drivers[printer.driver || "network"];
  if (!driver) throw new Error(`unknown driver "${printer.driver}" for printer ${printer.name}`);
  const stations = printer.stations || ["kitchen", "bar", "cashier"];

  while (running) {
    let job = null;
    try {
      ({ job } = await api("/printing/agent/claim", { stations, printer_name: printer.name }));
    } catch (err) {
      log(`[${printer.name}] claim failed: ${err.message}`);
      if (ONCE) return;
      await sleep(5000);
      continue;
    }
    if (!job) {
      if (ONCE) return;
      await sleep(POLL_MS);
      continue;
    }
    try {
      await driver(printer, render(job, width));
      await api(`/printing/agent/jobs/${job.id}/result`, { status: "printed" });
      log(`[${printer.name}] printed ${job.type} #${job.payload.order_number} (attempt ${job.attempts})`);
    } catch (err) {
      log(`[${printer.name}] FAILED ${job.type} #${job.payload.order_number}: ${err.message}`);
      await api(`/printing/agent/jobs/${job.id}/result`, { status: "failed", error: err.message.slice(0, 300) }).catch(() => {});
      if (ONCE) return;
      await sleep(1000);
    }
  }
}

for (const sig of ["SIGINT", "SIGTERM"]) process.on(sig, () => { running = false; log("shutting down…"); });
log(`print agent → ${config.api_url} (${config.printers.length} printer(s)${ONCE ? ", --once" : ""})`);
Promise.all(config.printers.map(runPrinter)).then(() => log("done"));
