"use strict";

// A4 browser-print fallback for receipts and invoices.
//
// This is the documented alternative when no thermal print agent is available:
// it renders the invoice in a new window and hands it to the browser's print
// dialog (window.print()), so any A4 printer reachable from the workstation
// can produce a paper copy. It is NOT an ESC/POS ticket: no cut, no drawer
// kick, no CP1256 code page handling. Thermal printers must still go through
// print-agent/.

function money(value, currency) {
  const n = Number(value);
  const amount = Number.isFinite(n) ? n.toFixed(2) : "0.00";
  let label = currency;
  if (!label && window.RManI18n && typeof window.RManI18n.currencyLabel === "function") {
    label = window.RManI18n.currencyLabel();
  }
  return label ? amount + " " + label : amount;
}

function buildA4Html(invoice, options) {
  const includePrintButton = !options || options.printButton !== false;
  const items = Array.isArray(invoice.items) ? invoice.items : [];
  const totals = invoice.totals || {};
  const currency = invoice.currency || null;
  const rows = items
    .map(function (it) {
      return (
        "<tr>" +
        "<td>" + escapeHtml(it.name || "") + "</td>" +
        "<td class=\"num\">" + (it.qty || 0) + "</td>" +
        "<td class=\"num\">" + money(it.unit_price, currency) + "</td>" +
        "<td class=\"num\">" + money(it.line_total, currency) + "</td>" +
        "<td class=\"num\">" + money(it.line_tax_amount, currency) + "</td>" +
        "</tr>"
      );
    })
    .join("");

  return (
    "<!doctype html><html lang=\"ar\" dir=\"rtl\"><head><meta charset=\"utf-8\">" +
    "<title>" + escapeHtml(invoice.invoice_number || "Receipt") + "</title>" +
    "<style>" +
    "body{font-family:'Cairo',Tahoma,Arial,sans-serif;margin:0;padding:2rem;color:#111;overflow-wrap:break-word}" +
    ".sheet{max-width:210mm;margin:auto}" +
    "h1{font-size:1.4rem;margin:0 0 .5rem}" +
    ".meta{display:grid;grid-template-columns:1fr 1fr;gap:.25rem .75rem;font-size:.9rem;margin-bottom:1rem}" +
    ".meta dt{font-weight:600}.meta dd{margin:0}" +
    "table{width:100%;border-collapse:collapse;font-size:.9rem}" +
    "th,td{padding:.35rem .25rem;border-bottom:1px solid #ddd;text-align:start}" +
    "th.num,td.num{text-align:end;font-variant-numeric:tabular-nums}" +
    ".totals{margin-top:1rem;margin-inline-start:auto;width:60%;font-size:.95rem}" +
    ".totals div{display:flex;justify-content:space-between;padding:.2rem 0}" +
    ".totals .grand{font-weight:700;border-top:1px solid #111;padding-top:.4rem}" +
    ".note{margin-top:1.5rem;font-size:.75rem;color:#555;word-break:break-all}" +
    "@media print{body{padding:0}.no-print{display:none}}" +
    "</style></head><body><div class=\"sheet\">" +
    "<h1>" + escapeHtml(invoice.seller && invoice.seller.name || "") + "</h1>" +
    "<div class=\"meta\">" +
    "<dt>رقم الفاتورة</dt><dd>" + escapeHtml(invoice.invoice_number || "") + "</dd>" +
    "<dt>التاريخ</dt><dd><bdi>" + escapeHtml(String(invoice.issued_at || "").slice(0, 16).replace("T", " ")) + "</bdi></dd>" +
    "<dt>الرقم الضريبي</dt><dd>" + escapeHtml((invoice.seller && invoice.seller.vat_number) || "") + "</dd>" +
    "<dt>العميل</dt><dd>" + escapeHtml((invoice.buyer && invoice.buyer.name) || "Consumer") + "</dd>" +
    "</div>" +
    "<table><thead><tr><th>الصنف</th><th class=\"num\">الكمية</th><th class=\"num\">السعر</th><th class=\"num\">الصافي</th><th class=\"num\">الضريبة</th></tr></thead>" +
    "<tbody>" + rows + "</tbody></table>" +
    "<div class=\"totals\">" +
    "<div><span>المجموع الفرعي</span><span>" + money(totals.tax_exclusive, currency) + "</span></div>" +
    (Number(totals.discount_total) > 0 ? "<div><span>الخصم</span><span>-" + money(totals.discount_total, currency) + "</span></div>" : "") +
    "<div><span>الضريبة</span><span>" + money(totals.tax_amount, currency) + "</span></div>" +
    "<div class=\"grand\"><span>الإجمالي</span><span>" + money(totals.grand_total, currency) + "</span></div>" +
    "</div>" +
    (invoice.qr_payload ? "<div class=\"note\">QR: " + escapeHtml(invoice.qr_payload) + "</div>" : "") +
    "<div class=\"note\">طُبعت من المتصفح (A4) — ليست تذكرة ESC/POS حرارية.</div>" +
    (includePrintButton ? "<button class=\"no-print\" id=\"printBtn\">طباعة</button>" : "") +
    "</div></body></html>"
  );
}

// Write the invoice into an already-opened window. The print button is wired
// with addEventListener after the write: the new document inherits this page's
// CSP, which blocks inline `onclick` handlers.
function writeA4Document(win, invoice) {
  win.document.open();
  win.document.write(buildA4Html(invoice));
  win.document.close();
  win.focus();
  const btn = win.document.getElementById("printBtn");
  if (btn) {
    btn.addEventListener("click", function () {
      try {
        win.print();
      } catch (err) {
        /* manual print stays available */
      }
    });
  }
  // Give the new document a tick to render before invoking the dialog.
  setTimeout(function () {
    try {
      win.print();
    } catch (err) {
      /* printing is best-effort; the window stays open for manual print */
    }
  }, 100);
}

function printInvoiceA4(invoice) {
  const win = window.open("", "_blank");
  if (!win) return false;
  writeA4Document(win, invoice);
  return true;
}

// Fetch (issuing on demand) an invoice for an order id. Returns the invoice
// object or throws. Shared by the auto-print flow, pos.js and print-a4.html.
async function fetchInvoice(orderId) {
  const token = localStorage.getItem("access_token");
  if (!token) {
    window.location.href = "/login.html";
    throw new Error("unauthorized");
  }
  const auth = { Authorization: "Bearer " + token };
  const path = "/api/orders/" + encodeURIComponent(orderId);
  let res = await fetch(path + "/invoice", { headers: auth });
  if (res.status === 401) {
    localStorage.removeItem("access_token");
    window.location.href = "/login.html";
    throw new Error("unauthorized");
  }
  if (res.status === 404) {
    const issueRes = await fetch(path + "/invoice/issue", { method: "POST", headers: auth });
    if (!issueRes.ok) throw new Error("issue failed");
    res = await fetch(path + "/invoice", { headers: auth });
  }
  if (!res.ok) throw new Error("invoice not available");
  const data = await res.json();
  if (!data || !data.invoice) throw new Error("no invoice");
  return data.invoice;
}

// Show the reason on the print page when the popup or the invoice fails.
// Returns false away from that page (for example inside POS).
function showA4Message(message) {
  const el = typeof document !== "undefined" ? document.getElementById("printMsg") : null;
  if (!el) return false;
  el.textContent = message;
  el.hidden = false;
  return true;
}

function clearA4Message() {
  const el = typeof document !== "undefined" ? document.getElementById("printMsg") : null;
  if (!el) return;
  el.textContent = "";
  el.hidden = true;
}

function tA4(key, fallback) {
  if (window.RManI18n && typeof window.RManI18n.t === "function") {
    const text = window.RManI18n.t(key);
    if (text && text !== key) return text;
  }
  return fallback;
}

// Draw the invoice inside the print page itself, in its own frame. No popup is
// needed, so a browser that blocks popups still shows the invoice on the phone.
// The frame also keeps the dark theme away from the white paper sheet.
function renderA4Preview(invoice) {
  const wrap = document.getElementById("previewWrap");
  const frame = document.getElementById("invoicePreview");
  if (!wrap || !frame) return false;

  frame.srcdoc = buildA4Html(invoice, { printButton: false });
  wrap.hidden = false;
  return true;
}

// Print only the invoice frame. window.print() is the fallback when the frame
// is not ready yet.
function printA4Preview() {
  const frame = document.getElementById("invoicePreview");
  try {
    if (frame && frame.contentWindow) {
      frame.contentWindow.focus();
      frame.contentWindow.print();
      return;
    }
  } catch (err) {
    /* fall back below */
  }
  try {
    window.print();
  } catch (err) {
    /* the print button and the browser menu stay available */
  }
}

// Auto-print when the page is opened with ?order=<id> (and a valid token).
function autoPrintFromQuery() {
  const params = new URLSearchParams(window.location.search);
  const orderId = params.get("order");
  if (!orderId) return;
  fetchInvoice(orderId)
    .then(function (invoice) {
      if (renderA4Preview(invoice)) {
        printA4Preview();
      }
    })
    .catch(function (err) {
      // A missing token already redirects to the login page.
      if (err && err.message === "unauthorized") return;
      showA4Message(
        tA4(
          "print_a4_fetch_failed",
          "تعذر جلب الفاتورة. تحقق من رقم الطلب ومن اتصالك ثم حاول مرة أخرى."
        )
      );
    });
}

if (typeof window !== "undefined") {
  window.buildA4Html = buildA4Html;
  window.writeA4Document = writeA4Document;
  window.printInvoiceA4 = printInvoiceA4;
  window.fetchInvoice = fetchInvoice;
  window.renderA4Preview = renderA4Preview;
  window.printA4Preview = printA4Preview;
  window.showA4Message = showA4Message;
  window.clearA4Message = clearA4Message;
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", autoPrintFromQuery);
  } else {
    autoPrintFromQuery();
  }
}
