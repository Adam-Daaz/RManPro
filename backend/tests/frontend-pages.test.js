"use strict";

/**
 * Drives the two browser flows that the parse-only guard in
 * frontend-syntax.test.js cannot see: the KDS station filter and the A4 print
 * control page. Both were rebuilt to satisfy the CSP (createElement /
 * addEventListener instead of inline handlers), so the wiring itself needs a
 * test. The scripts run inside a real jsdom window; nothing is mocked except
 * the network, the socket and window.open.
 */

const fs = require("node:fs");
const path = require("node:path");
const { JSDOM } = require("jsdom");

const ROOT = path.join(__dirname, "..", "..");
const read = (relativePath) => fs.readFileSync(path.join(ROOT, relativePath), "utf8");

// Let every pending promise (fetch -> json -> render) settle.
const flush = () => new Promise((resolve) => setImmediate(resolve));

// Page scripts that hook DOMContentLoaded only wire up after jsdom fires it.
function whenLoaded(window) {
  if (window.document.readyState !== "loading") return Promise.resolve();
  return new Promise((resolve) =>
    window.document.addEventListener("DOMContentLoaded", resolve, { once: true })
  );
}

function makeWindow(html, url) {
  const dom = new JSDOM(html, { url, runScripts: "outside-only" });
  const { window } = dom;
  // The pages poll; a no-op interval keeps the test from leaving timers open.
  window.setInterval = () => 0;
  window.localStorage.setItem("access_token", "test-token");
  window.localStorage.setItem("rman-lang", "en");
  window.eval(read("frontend/js/i18n.js"));
  return window;
}

function click(window, node) {
  node.dispatchEvent(new window.MouseEvent("click", { bubbles: true, cancelable: true }));
}

async function loadKds(orders) {
  const window = makeWindow(
    "<!doctype html><html><body>" +
      '<div class="max" id="main-content"><div id="appNav"></div>' +
      '<button id="refreshBtn">Refresh</button>' +
      '<div id="stationFilter"></div><div id="ordersList"></div></div>' +
      "</body></html>",
    "http://localhost/kds.html"
  );

  window.fetch = jest.fn((url) => {
    if (String(url).includes("/api/print/health")) {
      return Promise.resolve({
        ok: true,
        status: 200,
        json: () => Promise.resolve({ needs_attention: false }),
      });
    }
    return Promise.resolve({
      ok: true,
      status: 200,
      json: () => Promise.resolve({ orders }),
    });
  });
  window.WebSocket = class {
    constructor() {
      this.onmessage = null;
      this.onclose = null;
    }
  };
  window.eval(read("frontend/js/kds.js"));
  await whenLoaded(window);
  return window;
}

function order(id, status, station, itemName) {
  return {
    id,
    status,
    created_at: new Date().toISOString(),
    items: [{ name: itemName, quantity: 1, station }],
  };
}

describe("KDS page", () => {
  it("lists each station from the orders and filters the board by it", async () => {
    const window = await loadKds([
      order(1, "pending", "kitchen", "Burger"),
      order(2, "preparing", "bar", "Cola"),
    ]);
    await flush();

    const doc = window.document;
    const buttons = Array.from(doc.querySelectorAll("#stationFilter button"));
    expect(buttons.map((b) => b.textContent)).toEqual(["All stations", "kitchen", "bar"]);
    expect(doc.querySelectorAll("#ordersList .order-card")).toHaveLength(2);

    const barButton = buttons.find((b) => b.textContent === "bar");
    click(window, barButton);
    await flush();

    const cards = Array.from(doc.querySelectorAll("#ordersList .order-card"));
    expect(cards).toHaveLength(1);
    expect(cards[0].textContent).toContain("Cola");
    expect(cards[0].textContent).not.toContain("Burger");

    const allButton = Array.from(doc.querySelectorAll("#stationFilter button")).find(
      (b) => b.textContent === "All stations"
    );
    click(window, allButton);
    await flush();
    expect(doc.querySelectorAll("#ordersList .order-card")).toHaveLength(2);
  });

  it("reloads the board from the header refresh button", async () => {
    const window = await loadKds([order(1, "pending", "kitchen", "Burger")]);
    await flush();
    const callsBefore = window.fetch.mock.calls.filter(([url]) => String(url) === "/api/orders").length;

    click(window, window.document.getElementById("refreshBtn"));
    await flush();

    const callsAfter = window.fetch.mock.calls.filter(([url]) => String(url) === "/api/orders").length;
    expect(callsAfter).toBe(callsBefore + 1);
  });

  it("sends a ready order back to the kitchen from its recall button", async () => {
    const window = await loadKds([order(3, "ready", "kitchen", "Soup")]);
    await flush();

    const recall = window.document.querySelector("#ordersList button");
    expect(recall.textContent).toBe("Recall");
    click(window, recall);
    await flush();

    const patch = window.fetch.mock.calls.find(
      ([url, init]) => String(url) === "/api/orders/3/status" && init && init.method === "PATCH"
    );
    expect(patch).toBeDefined();
    expect(JSON.parse(patch[1].body)).toEqual({ status: "preparing", source: "kds_recall" });
  });
});

describe("A4 print page", () => {
  const invoice = {
    invoice_number: "INV-77",
    issued_at: "2026-12-08T10:00:00Z",
    seller: { name: "RMan", vat_number: "300000000000003" },
    buyer: { name: "Consumer" },
    items: [
      { name: "<script>alert(1)</script>", qty: 2, unit_price: 5, line_total: 10, line_tax_amount: 1.5 },
    ],
    totals: { tax_exclusive: 10, tax_amount: 1.5, discount_total: 0, grand_total: 11.5 },
  };

  async function loadPage() {
    const window = makeWindow(
      read("frontend/print-a4.html"),
      "http://localhost/print-a4.html"
    );
    window.alert = jest.fn();
    const printWindow = {
      document: {
        open: jest.fn(),
        write: jest.fn(),
        close: jest.fn(),
        getElementById: jest.fn(() => null),
      },
      focus: jest.fn(),
      print: jest.fn(),
      close: jest.fn(),
    };
    window.open = jest.fn(() => printWindow);
    window.eval(read("frontend/js/print-a4.js"));
    window.eval(read("frontend/js/print-a4-page.js"));
    await whenLoaded(window);
    return { window, printWindow };
  }

  it("does nothing until an order number is entered", async () => {
    const { window } = await loadPage();
    click(window, window.document.getElementById("printBtn"));
    expect(window.open).not.toHaveBeenCalled();
  });

  it("fetches the order's invoice and writes it into the opened window", async () => {
    const { window, printWindow } = await loadPage();
    window.fetchInvoice = jest.fn(() => Promise.resolve(invoice));
    window.document.getElementById("orderId").value = "77";

    click(window, window.document.getElementById("printBtn"));
    await flush();

    expect(window.open).toHaveBeenCalledTimes(1);
    expect(window.fetchInvoice).toHaveBeenCalledWith("77");
    expect(printWindow.document.write).toHaveBeenCalledTimes(1);

    const html = printWindow.document.write.mock.calls[0][0];
    expect(html).toContain("INV-77");
    // Item names are staff input and must be escaped, not injected.
    expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(html).not.toContain("<script>alert(1)</script>");

    // writeA4Document hands the page to the print dialog on a short delay.
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(printWindow.print).toHaveBeenCalled();
  });

  it("tells the user when the popup was blocked", async () => {
    const { window } = await loadPage();
    window.open = jest.fn(() => null);
    window.document.getElementById("orderId").value = "77";

    click(window, window.document.getElementById("printBtn"));
    expect(window.open).toHaveBeenCalledTimes(1);
    expect(window.alert).toHaveBeenCalledWith("Could not open the print window");
  });

  it("closes the window and reports a failed invoice fetch", async () => {
    const { window, printWindow } = await loadPage();
    window.fetchInvoice = jest.fn(() => Promise.reject(new Error("nope")));
    window.document.getElementById("orderId").value = "77";

    click(window, window.document.getElementById("printBtn"));
    await flush();

    expect(printWindow.close).toHaveBeenCalled();
    expect(window.alert).toHaveBeenCalledWith("Could not fetch the invoice");
  });
});
