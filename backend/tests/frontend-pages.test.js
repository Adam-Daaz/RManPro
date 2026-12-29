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

async function loadKds(orders, options = {}) {
  const syncMarkup = options.queue
    ? '<div id="kdsSyncChip" style="display:none"></div>' +
      '<div id="kdsSyncPanel" style="display:none"><ul id="kdsFailedList"></ul></div>'
    : "";
  const window = makeWindow(
    "<!doctype html><html><body>" +
      '<div class="max" id="main-content"><div id="appNav"></div>' +
      '<button id="refreshBtn">Refresh</button>' +
      '<div id="kdsMsg" style="display:none"></div>' +
      syncMarkup +
      '<div id="stationFilter"></div><div id="ordersList"></div>' +
      '<div id="serviceRequests"></div></div>' +
      "</body></html>",
    "http://localhost/kds.html"
  );

  if (options.queue) {
    window.localStorage.setItem("rman-kds-queue", JSON.stringify(options.queue.pending || []));
    window.localStorage.setItem("rman-kds-queue:failed", JSON.stringify(options.queue.failed || []));
  }
  if (options.offline) {
    Object.defineProperty(window.navigator, "onLine", { configurable: true, value: false });
  }
  window.confirm = jest.fn(() => true);

  window.fetch = jest.fn((url) => {
    if (String(url).includes("/api/print/health")) {
      return Promise.resolve({
        ok: true,
        status: 200,
        json: () => Promise.resolve({ needs_attention: false }),
      });
    }
    if (String(url).includes("/api/cancel-reasons")) {
      return Promise.resolve({
        ok: true,
        status: 200,
        json: () =>
          Promise.resolve({
            reasons: [
              { code: "recall_cold", name: "بارد", name_en: "Cold" },
              { code: "recall_complaint", name: "شكوى زبون", name_en: "Customer complaint" },
            ],
          }),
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
      window.__kdsSocket = this;
    }
  };
  if (options.queue) window.eval(read("frontend/js/offline-queue.js"));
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
    // Lines with no production unit fall back to their category's station, shown translated.
    expect(buttons.map((b) => b.textContent)).toEqual(["All stations", "Kitchen", "Bar"]);
    expect(doc.querySelectorAll("#ordersList .order-card")).toHaveLength(2);

    const barButton = buttons.find((b) => b.textContent === "Bar");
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

  it("hides paid orders whose lines are all served (and cancelled orders)", async () => {
    const paidDone = { ...order(3, "served", "kitchen", "Soup"), payment_status: "paid", items: [{ name: "Soup", quantity: 1, station: "kitchen", status: "served" }] };
    const cancelled = { ...order(5, "cancelled", "kitchen", "Fries"), items: [{ name: "Fries", quantity: 1, station: "kitchen", status: "cancelled" }] };
    const stillOpen = { ...order(4, "preparing", "kitchen", "Burger"), payment_status: "paid", items: [{ name: "Burger", quantity: 1, station: "kitchen", status: "preparing" }] };
    const window = await loadKds([paidDone, cancelled, stillOpen]);
    await flush();
    const cards = Array.from(window.document.querySelectorAll("#ordersList .order-card"));
    expect(cards).toHaveLength(1);
    expect(cards[0].textContent).toContain("Burger");
    expect(cards[0].textContent).not.toContain("Soup");
    expect(cards[0].textContent).not.toContain("Fries");
  });

  it("filters by production unit and shows only that unit's lines of a mixed order", async () => {
    const line = (name, unitId, unitName, extra = {}) => ({
      name,
      quantity: 1,
      station: "kitchen",
      production_unit_id: unitId,
      production_unit_name: unitName,
      ...extra,
    });
    const mixed = {
      id: 7,
      status: "pending",
      created_at: new Date().toISOString(),
      items: [
        line("Pizza", "u-hot", "Hot kitchen"),
        line("Juice", "u-bar", "Bar"),
        line("Gum", "u-till", "Till", { kds_visible: false }),
      ],
    };
    const window = await loadKds([mixed]);
    await flush();
    const doc = window.document;

    // One button per unit; the unit hidden from the KDS gets none.
    const buttons = Array.from(doc.querySelectorAll("#stationFilter button"));
    expect(buttons.map((b) => b.textContent)).toEqual(["All stations", "Hot kitchen", "Bar"]);

    // On "all", a mixed order names each line's unit.
    const allCard = doc.querySelector("#ordersList .order-card");
    expect(allCard.textContent).toContain("Pizza");
    expect(allCard.textContent).toContain("Juice");
    expect(doc.querySelectorAll("#ordersList .unit-tag").length).toBeGreaterThan(0);

    // The bar screen sees only the bar's line.
    click(window, buttons.find((b) => b.textContent === "Bar"));
    await flush();
    const barCard = doc.querySelector("#ordersList .order-card");
    expect(barCard.textContent).toContain("Juice");
    expect(barCard.textContent).not.toContain("Pizza");
    expect(barCard.textContent).not.toContain("Gum");

    // The line has its own state and its own buttons, not only the order's.
    expect(barCard.textContent).toContain("Not started");
    const lineButtons = Array.from(barCard.querySelectorAll("button")).map((b) => b.textContent);
    expect(lineButtons).toEqual(expect.arrayContaining(["Start", "Cancel"]));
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

  it("asks for a reason before recalling a ready order, then sends preparing/kds_recall", async () => {
    const window = await loadKds([order(3, "ready", "kitchen", "Soup")]);
    await flush();

    // A ready ticket also carries its forward action ("Served"); the recall
    // button is the one labelled Recall.
    const recall = Array.from(window.document.querySelectorAll("#ordersList button")).find(
      (button) => button.textContent === "Recall"
    );
    expect(recall).toBeTruthy();
    click(window, recall);
    await flush();

    // No request yet: the confirmation dialog is open and stays blocked until
    // a reason is chosen, even for the whole ticket.
    const findPatch = () =>
      window.fetch.mock.calls.find(
        ([url, init]) => String(url) === "/api/orders/3/status" && init && init.method === "PATCH"
      );
    expect(findPatch()).toBeUndefined();
    expect(window.document.getElementById("recallDialog")).toBeTruthy();
    const confirm = window.document.getElementById("recallConfirmBtn");
    expect(confirm.disabled).toBe(true);

    const chip = Array.from(window.document.querySelectorAll("#recallDialog button")).find(
      (button) => button.textContent === "بارد"
    );
    expect(chip).toBeTruthy();
    click(window, chip);
    await flush();
    expect(confirm.disabled).toBe(false);

    click(window, confirm);
    await flush();
    await flush();

    const patch = findPatch();
    expect(patch).toBeDefined();
    expect(JSON.parse(patch[1].body)).toEqual({
      status: "preparing",
      source: "kds_recall",
      scope: "order",
      reason_code: "recall_cold",
    });
    expect(window.document.getElementById("recallDialog")).toBeNull();
    expect(window.document.getElementById("kdsMsg").textContent).toContain("Order #3 is back in preparing");
  });

  it("closes the recall dialog without a request when cancelled", async () => {
    const window = await loadKds([order(3, "ready", "kitchen", "Soup")]);
    await flush();

    const recall = Array.from(window.document.querySelectorAll("#ordersList button")).find(
      (button) => button.textContent === "Recall"
    );
    click(window, recall);
    await flush();
    click(window, window.document.getElementById("recallCancelBtn"));
    await flush();

    const patch = window.fetch.mock.calls.find(
      ([url, init]) => String(url) === "/api/orders/3/status" && init && init.method === "PATCH"
    );
    expect(patch).toBeUndefined();
    expect(window.document.getElementById("recallDialog")).toBeNull();
  });

  it("takes the reason and the note when recalling a served order", async () => {
    const window = await loadKds([order(5, "served", "kitchen", "Soup")]);
    await flush();

    const recall = Array.from(window.document.querySelectorAll("#ordersList button")).find(
      (button) => button.textContent === "Recall"
    );
    click(window, recall);
    await flush();

    const chip = Array.from(window.document.querySelectorAll("#recallDialog button")).find(
      (button) => button.textContent === "شكوى زبون"
    );
    click(window, chip);
    const reason = window.document.getElementById("recallReason");
    expect(reason).toBeTruthy();
    reason.value = "Too salty";
    click(window, window.document.getElementById("recallConfirmBtn"));
    await flush();
    await flush();

    const patch = window.fetch.mock.calls.find(
      ([url, init]) => String(url) === "/api/orders/5/status" && init && init.method === "PATCH"
    );
    expect(patch).toBeDefined();
    expect(JSON.parse(patch[1].body)).toEqual({
      status: "preparing",
      source: "kds_recall",
      scope: "order",
      reason_code: "recall_complaint",
      reason: "Too salty",
    });
  });

  it("hides the recall button when the order has a payment", async () => {
    const paid = { ...order(6, "served", "kitchen", "Soup"), payment_status: "paid" };
    const window = await loadKds([paid]);
    await flush();

    const recall = Array.from(window.document.querySelectorAll("#ordersList button")).find(
      (button) => button.textContent === "Recall"
    );
    expect(recall).toBeUndefined();
  });

  it("shows a specific message when the server refuses a recall", async () => {
    const window = await loadKds([order(7, "ready", "kitchen", "Soup")]);
    await flush();

    const baseFetch = window.fetch;
    window.fetch = jest.fn((url, init) => {
      if (String(url) === "/api/orders/7/status" && init && init.method === "PATCH") {
        return Promise.resolve({
          ok: false,
          status: 409,
          json: () => Promise.resolve({ error: { code: "order_paid", message: "paid" } }),
        });
      }
      return baseFetch(url, init);
    });

    const recall = Array.from(window.document.querySelectorAll("#ordersList button")).find(
      (button) => button.textContent === "Recall"
    );
    click(window, recall);
    await flush();
    // A reason is required, so pick one before the server sees the request.
    const chip = Array.from(window.document.querySelectorAll("#recallDialog button")).find(
      (button) => button.textContent === "بارد"
    );
    click(window, chip);
    await flush();
    click(window, window.document.getElementById("recallConfirmBtn"));
    await flush();
    await flush();
    await flush();

    const msg = window.document.getElementById("kdsMsg");
    expect(msg.textContent).toContain("paid and cannot be recalled");
    expect(msg.style.display).toBe("block");
  });

  it("advances a pending ticket to confirmed from the board", async () => {
    const window = await loadKds([order(4, "pending", "kitchen", "Fries")]);
    await flush();

    const confirm = Array.from(window.document.querySelectorAll("#ordersList button")).find(
      (button) => button.textContent === "Confirm order"
    );
    expect(confirm).toBeTruthy();
    click(window, confirm);
    await flush();

    const patch = window.fetch.mock.calls.find(
      ([url, init]) => String(url) === "/api/orders/4/status" && init && init.method === "PATCH"
    );
    expect(patch).toBeDefined();
    expect(JSON.parse(patch[1].body)).toEqual({ status: "confirmed", source: "kds" });
  });

  it("moves a ticket between status groups from a WebSocket payload", async () => {
    const window = await loadKds([
      order(1, "pending", "kitchen", "Burger"),
      order(2, "preparing", "kitchen", "Fries"),
    ]);
    await flush();

    const socket = window.__kdsSocket;
    expect(socket).toBeTruthy();
    socket.onmessage({
      data: JSON.stringify({ type: "order:status", orderId: 1, status: "preparing" }),
    });
    await flush();

    const card = window.document.querySelector('.order-card[data-order-id="1"]');
    expect(card).toBeTruthy();
    expect(card.closest(".status-group").getAttribute("data-status")).toBe("preparing");
    expect(window.document.querySelector('.status-group[data-status="pending"]')).toBeNull();
    expect(window.document.querySelectorAll("#ordersList .order-card")).toHaveLength(2);
  });

  it("shows a cancelled badge on a cancelled order line", async () => {
    const cancelledOrder = {
      id: 8,
      status: "preparing",
      created_at: new Date().toISOString(),
      items: [
        { name: "Soup", quantity: 1, station: "kitchen", status: "cancelled" },
        { name: "Fries", quantity: 1, station: "kitchen", status: "pending" },
      ],
    };
    const window = await loadKds([cancelledOrder]);
    await flush();
    const doc = window.document;
    const badge = doc.querySelector("#ordersList .item-badge.cancelled");
    expect(badge).toBeTruthy();
    expect(badge.textContent).toBe("Cancelled");
    expect(doc.querySelector("#ordersList .order-item.item-cancelled")).toBeTruthy();
    // Only the cancelled line carries the badge.
    expect(doc.querySelectorAll("#ordersList .item-badge.cancelled")).toHaveLength(1);
  });

  it("reloads the service-request panel when the socket announces a request", async () => {
    const window = await loadKds([order(1, "pending", "kitchen", "Burger")]);
    await flush();
    const calls = () =>
      window.fetch.mock.calls.filter(([url]) =>
        String(url).startsWith("/api/service-requests?status=open")
      ).length;
    const before = calls();
    expect(before).toBeGreaterThanOrEqual(1);

    window.__kdsSocket.onmessage({
      data: JSON.stringify({ type: "service:request", restaurant_id: "r1" }),
    });
    await flush();
    expect(calls()).toBe(before + 1);
  });
});

async function loadReservationsPage(report) {
  const window = makeWindow(read("frontend/reservations.html"), "http://localhost/reservations.html");
  window.fetch = jest.fn((url) => {
    const path = String(url);
    const ok = (data) =>
      Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(data) });
    if (path.startsWith("/api/tables")) return ok({ tables: [] });
    if (path.startsWith("/api/reservations/no-show-report")) return ok(report);
    if (path.startsWith("/api/reservations?")) return ok({ reservations: [] });
    if (path.startsWith("/api/service-requests")) return ok({ requests: [] });
    return ok({});
  });
  window.eval(read("frontend/js/reservations.js"));
  await whenLoaded(window);
  await flush();
  await flush();
  return window;
}

describe("Reservations follow-ups (Phases 15 and 17)", () => {
  it("renders the no-show summary, day list and branch list without HTML injection", async () => {
    const window = await loadReservationsPage({
      total: 5,
      no_show: 2,
      rate: 0.4,
      by_day: [{ day: "2031-05-01", total: 5, no_show: 2 }],
      by_branch: [{ branch_id: "b1", branch_name: "Main <script>", total: 5, no_show: 2 }],
    });
    const box = window.document.getElementById("noShowReport");
    expect(box.textContent).toContain("No-shows: 2/5 (40%)");
    expect(box.textContent).toContain("2031-05-01: 2/5");
    expect(box.textContent).toContain("Main <script>: 2/5");
    expect(box.querySelector("script")).toBeNull();
  });

  it("sends the optional guest email with a new reservation", async () => {
    const window = await loadReservationsPage({ total: 0, no_show: 0, rate: 0 });
    const doc = window.document;
    doc.getElementById("resName").value = "Guest";
    doc.getElementById("resParty").value = "2";
    doc.getElementById("resWhen").value = "2031-05-01T12:00";
    doc.getElementById("resEmail").value = "guest@example.com";
    click(window, doc.getElementById("resAddBtn"));
    await flush();
    await flush();

    const post = window.fetch.mock.calls.find(
      ([url, init]) => String(url) === "/api/reservations" && init && init.method === "POST"
    );
    expect(post).toBeDefined();
    expect(JSON.parse(post[1].body).guest_email).toBe("guest@example.com");
  });
});

function queuedKdsAction(id, orderId, status) {
  return {
    id,
    client_uuid: id,
    timestamp: new Date().toISOString(),
    payload: { orderId, status, source: "kds", version: 1 },
    attempts: 0,
    next_attempt_at: 0,
    status: "pending",
  };
}

function rejectedKdsAction(id, orderId, status, reason) {
  return { ...queuedKdsAction(id, orderId, status), attempts: 1, last_error: reason };
}

describe("KDS offline sync visibility", () => {
  it("shows the sync chip and lists a rejected kitchen action with its reason", async () => {
    const window = await loadKds([order(1, "pending", "kitchen", "Burger")], {
      queue: { failed: [rejectedKdsAction("f1", 8, "ready", "order changed on another device")] },
    });
    await flush();

    const doc = window.document;
    expect(doc.getElementById("kdsSyncChip").style.display).toBe("block");
    expect(doc.getElementById("kdsSyncChip").textContent).toContain("Rejected, needs review: 1");
    expect(doc.getElementById("kdsSyncPanel").style.display).toBe("block");
    const item = doc.querySelector("#kdsFailedList li");
    expect(item.textContent).toContain("#8");
    expect(item.textContent).toContain("ready");
    expect(item.textContent).toContain("order changed on another device");
  });

  it("shows the offline state and the waiting count from the queue", async () => {
    const window = await loadKds([], {
      queue: { pending: [queuedKdsAction("p1", 9, "preparing")] },
      offline: true,
    });
    await flush();

    const chip = window.document.getElementById("kdsSyncChip");
    expect(chip.style.display).toBe("block");
    expect(chip.textContent).toContain("Offline");
    expect(chip.textContent).toContain("Waiting to send: 1");
    Object.defineProperty(window.navigator, "onLine", { configurable: true, value: true });
  });

  it("retries a rejected kitchen action and hides the panel when it succeeds", async () => {
    const window = await loadKds([], {
      queue: { failed: [rejectedKdsAction("f1", 8, "ready", "status failed")] },
    });
    await flush();

    const retry = Array.from(window.document.querySelectorAll("#kdsFailedList button")).find(
      (button) => button.textContent === "Retry"
    );
    expect(retry).toBeTruthy();
    click(window, retry);
    await flush();
    await flush();

    const patch = window.fetch.mock.calls.find(
      ([url, init]) => String(url) === "/api/orders/8/status" && init && init.method === "PATCH"
    );
    expect(patch).toBeDefined();
    expect(JSON.parse(patch[1].body)).toMatchObject({ status: "ready", source: "kds" });
    expect(window.document.getElementById("kdsSyncPanel").style.display).toBe("none");
    expect(window.document.getElementById("kdsSyncChip").style.display).toBe("none");
    expect(JSON.parse(window.localStorage.getItem("rman-kds-queue:failed"))).toEqual([]);
  });

  it("asks before deleting a rejected kitchen action", async () => {
    const window = await loadKds([], {
      queue: { failed: [rejectedKdsAction("f1", 8, "ready", "bad payload")] },
    });
    await flush();

    const findRemove = () =>
      Array.from(window.document.querySelectorAll("#kdsFailedList button")).find(
        (button) => button.textContent === "Delete"
      );

    window.confirm = jest.fn(() => false);
    click(window, findRemove());
    await flush();
    expect(window.document.querySelectorAll("#kdsFailedList li")).toHaveLength(1);
    expect(window.confirm).toHaveBeenCalled();

    window.confirm = jest.fn(() => true);
    click(window, findRemove());
    await flush();
    expect(window.document.querySelectorAll("#kdsFailedList li")).toHaveLength(0);
    expect(window.document.getElementById("kdsSyncPanel").style.display).toBe("none");
    expect(JSON.parse(window.localStorage.getItem("rman-kds-queue:failed"))).toEqual([]);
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
    window.print = jest.fn();
    window.open = jest.fn();
    window.eval(read("frontend/js/print-a4.js"));
    window.eval(read("frontend/js/print-a4-page.js"));
    await whenLoaded(window);
    // Printing the invoice frame must not reach the real print dialog.
    const framePrint = jest.fn();
    const frame = window.document.getElementById("invoicePreview");
    frame.contentWindow.print = framePrint;
    return { window, framePrint };
  }

  it("does nothing until an order number is entered", async () => {
    const { window } = await loadPage();
    click(window, window.document.getElementById("printBtn"));
    expect(window.open).not.toHaveBeenCalled();
  });

  it("shows the invoice inside the page and prints it without a popup", async () => {
    const { window, framePrint } = await loadPage();
    window.fetchInvoice = jest.fn(() => Promise.resolve(invoice));
    window.document.getElementById("orderId").value = "77";

    click(window, window.document.getElementById("printBtn"));
    await flush();

    expect(window.fetchInvoice).toHaveBeenCalledWith("77");
    expect(window.open).not.toHaveBeenCalled();
    expect(window.document.getElementById("previewWrap").hidden).toBe(false);

    const html = window.document.getElementById("invoicePreview").getAttribute("srcdoc");
    expect(html).toContain("INV-77");
    // Item names are staff input and must be escaped, not injected.
    expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(html).not.toContain("<script>alert(1)</script>");

    expect(framePrint).toHaveBeenCalled();
  });

  it("still shows the invoice when the browser blocks popups", async () => {
    const { window } = await loadPage();
    window.open = jest.fn(() => null);
    window.fetchInvoice = jest.fn(() => Promise.resolve(invoice));
    window.document.getElementById("orderId").value = "77";

    click(window, window.document.getElementById("printBtn"));
    await flush();

    expect(window.document.getElementById("previewWrap").hidden).toBe(false);
    expect(window.document.getElementById("invoicePreview").getAttribute("srcdoc")).toContain("INV-77");
    expect(window.document.getElementById("printMsg").hidden).toBe(true);
  });

  it("reports a failed invoice fetch", async () => {
    const { window } = await loadPage();
    window.fetchInvoice = jest.fn(() => Promise.reject(new Error("nope")));
    window.document.getElementById("orderId").value = "77";

    click(window, window.document.getElementById("printBtn"));
    await flush();

    const msg = window.document.getElementById("printMsg");
    expect(msg.hidden).toBe(false);
    expect(msg.textContent).toBe(
      "Could not fetch the invoice. Check the order number and your connection, then try again."
    );
    expect(window.document.getElementById("previewWrap").hidden).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Signup verification: the email link opens /signup.html?verify=TOKEN. The page
// must send the token to the API, and a resend form must post the phone.

describe("signup page verification", () => {
  function loadSignup(url, fetchImpl) {
    const window = makeWindow(read("frontend/signup.html"), url);
    window.fetch = jest.fn(fetchImpl);
    window.eval(read("frontend/js/signup.js"));
    return window;
  }

  it("reads the token from the link and verifies it", async () => {
    const window = loadSignup("http://localhost/signup.html?verify=tok-123", () =>
      Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({ verified: true }) })
    );
    await flush();
    await flush();

    expect(window.fetch).toHaveBeenCalledTimes(1);
    const [url, init] = window.fetch.mock.calls[0];
    expect(url).toBe("/api/tenants/verify-email");
    expect(init.method).toBe("POST");
    expect(JSON.parse(init.body)).toEqual({ token: "tok-123" });
    expect(window.document.getElementById("verifyPanel").hidden).toBe(false);
    expect(window.document.getElementById("signupForm").hidden).toBe(true);
    expect(window.document.getElementById("verifyStatus").textContent).toContain("Email verified");
    // The one-time token is removed from the address bar after the call.
    expect(window.location.search).toBe("");
  });

  it("shows the resend form when the link is invalid or expired", async () => {
    const window = loadSignup("http://localhost/signup.html?verify=old-token", () =>
      Promise.resolve({
        ok: false,
        status: 400,
        json: () => Promise.resolve({ error: { code: "invalid_token", message: "invalid or expired token" } }),
      })
    );
    await flush();
    await flush();

    expect(window.document.getElementById("verifyStatus").textContent).toContain(
      "invalid or expired"
    );
    expect(window.document.getElementById("resendForm").hidden).toBe(false);
  });

  it("posts the phone from the resend form", async () => {
    const window = loadSignup("http://localhost/signup.html", () =>
      Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({ ok: true }) })
    );
    expect(window.fetch).not.toHaveBeenCalled();

    window.document.querySelector('#resendForm input[name="phone"]').value = "0500000000";
    window.document.getElementById("resendForm").dispatchEvent(
      new window.Event("submit", { bubbles: true, cancelable: true })
    );
    await flush();
    await flush();

    expect(window.fetch).toHaveBeenCalledTimes(1);
    const [url, init] = window.fetch.mock.calls[0];
    expect(url).toBe("/api/tenants/resend-verification");
    expect(JSON.parse(init.body)).toEqual({ phone: "0500000000" });
    expect(window.document.getElementById("resendStatus").textContent).toContain(
      "new verification email"
    );
  });
});

describe("login page verification help", () => {
  function loadLogin(fetchImpl) {
    const window = makeWindow(read("frontend/login.html"), "http://localhost/login.html");
    window.fetch = jest.fn(fetchImpl);
    window.eval(read("frontend/js/login.js"));
    return window;
  }

  it("shows the resend button when the admin must verify the email", async () => {
    const window = loadLogin((url) => {
      if (String(url) === "/api/version") {
        return Promise.resolve({ ok: true, json: () => Promise.resolve({ version: "0.0.0" }) });
      }
      if (String(url) === "/api/auth/login") {
        return Promise.resolve({
          ok: false,
          status: 403,
          json: () => Promise.resolve({ error: { code: "email_verification_required", message: "verify" } }),
        });
      }
      return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({ ok: true }) });
    });

    const doc = window.document;
    expect(doc.getElementById("verifyHelp").hidden).toBe(true);
    doc.getElementById("phone").value = "0500000000";
    doc.getElementById("password").value = "Password123!";
    doc.getElementById("loginForm").dispatchEvent(
      new window.Event("submit", { bubbles: true, cancelable: true })
    );
    await flush();
    await flush();

    expect(doc.getElementById("verifyHelp").hidden).toBe(false);
    expect(doc.getElementById("msg").textContent).toContain("Verify your email");

    click(window, doc.getElementById("resendVerifyBtn"));
    await flush();
    await flush();

    const resendCall = window.fetch.mock.calls.find(
      ([url]) => String(url) === "/api/tenants/resend-verification"
    );
    expect(resendCall).toBeTruthy();
    expect(resendCall[1].method).toBe("POST");
    expect(JSON.parse(resendCall[1].body)).toEqual({ phone: "0500000000" });
    expect(doc.getElementById("verifyHelpStatus").textContent).toContain(
      "new verification email"
    );
  });
});

// ---------------------------------------------------------------------------
// Every control on every page must have a script listener.
//
// The CSP fix deleted the inline on*="" handlers. A control whose only handler
// lived there keeps rendering but stops working (the KDS refresh button was
// one), and neither the parse guard nor an API test can see it. So each page is
// driven in jsdom, every addEventListener call is recorded, and any button or
// select left unwired fails the build.

const PAGE_FILES = fs
  .readdirSync(path.join(ROOT, "frontend"))
  .filter((name) => name.endsWith(".html"))
  .sort();

// A syntactically valid token: page guards read { sub, role, exp } from it.
function signedToken(payload) {
  const enc = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");
  return `${enc({ alg: "none", typ: "JWT" })}.${enc(payload)}.sig`;
}

async function loadPageForGuard(page) {
  const window = makeWindow(read(`frontend/${page}`), `http://localhost/${page}`);
  window.localStorage.setItem(
    "access_token",
    signedToken({ sub: "u1", role: "admin", exp: 4102444800 })
  );
  window.localStorage.setItem(
    "user",
    JSON.stringify({ id: "u1", role: "admin", branch_id: "b1" })
  );

  // Snapshot the controls in the served markup: those are the ones the CSP
  // rewrite touched. Dynamically built controls are covered by delegation.
  const controls = Array.from(window.document.querySelectorAll("button, select"));

  const wired = new WeakSet();
  const addListener = window.EventTarget.prototype.addEventListener;
  window.EventTarget.prototype.addEventListener = function (...args) {
    wired.add(this);
    return addListener.apply(this, args);
  };

  const body = {
    user: { id: "u1", role: "admin", restaurant: { id: "r1" } },
    orders: [],
    tables: [],
    branches: [],
    categories: [],
    metrics: {},
  };
  window.fetch = () =>
    Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(body) });
  window.WebSocket = class {
    constructor() {
      this.onmessage = null;
      this.onclose = null;
    }
  };
  window.alert = jest.fn();
  window.confirm = jest.fn(() => true);
  window.open = jest.fn();

  const scripts = Array.from(window.document.querySelectorAll("script[src]"))
    .map((script) => (script.getAttribute("src") || "").split("?")[0])
    .filter((src) => src.startsWith("/js/"));
  for (const src of scripts) {
    window.eval(read(`frontend${src}`));
  }

  window.document.dispatchEvent(new window.Event("DOMContentLoaded", { bubbles: true }));
  await flush();
  await flush();
  return { window, controls, wired };
}

describe("page controls are wired", () => {
  it("finds every page", () => {
    expect(PAGE_FILES).toEqual(
      expect.arrayContaining(["dashboard.html", "kds.html", "pos.html", "print-a4.html"])
    );
  });

  it.each(PAGE_FILES)("%s", async (page) => {
    const { controls, wired } = await loadPageForGuard(page);

    const dead = controls
      .filter((control) => {
        if (wired.has(control)) return false;
        // The i18n script toggles language through one delegated document
        // listener instead of a listener per button.
        if (control.hasAttribute("data-lang-toggle")) return false;
        // Modal open/close buttons are handled by one delegated document listener.
        if (control.hasAttribute("data-open-modal") || control.hasAttribute("data-close-modal")) return false;
        // Submit buttons are handled by their form's submit listener.
        const form = control.closest("form");
        return !(form && wired.has(form));
      })
      .map((control) => `${control.tagName.toLowerCase()}#${control.id || "(no id)"}`);

    expect(dead).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// POS: after the cashier takes the payment, the receipt action must print the
// invoice of that sale. This is the browser half of the A4 fallback; the print
// page itself is covered above, but the till's own path was not.

describe("POS A4 print after payment", () => {
  const invoice = {
    invoice_number: "INV-1001",
    issued_at: "2026-12-08T11:00:00Z",
    seller: { name: "RMan", vat_number: "300000000000003" },
    buyer: { name: "Consumer" },
    items: [{ name: "Cola", qty: 1, unit_price: 10, line_total: 10, line_tax_amount: 1.3 }],
    totals: { tax_exclusive: 8.7, tax_amount: 1.3, discount_total: 0, grand_total: 10 },
  };

  const ok = (data) =>
    Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(data) });

  async function loadPos(openOrders = []) {
    const window = makeWindow(read("frontend/pos.html"), "http://localhost/pos.html");
    window.localStorage.setItem(
      "user",
      JSON.stringify({
        id: "u1",
        role: "cashier",
        branch_id: "b1",
        restaurant: { tax_mode: "inclusive", tax_rate: 0.15 },
      })
    );

    let invoiceIssued = false;
    const invoiceRequests = [];
    window.fetch = jest.fn((url, init = {}) => {
      const path = String(url);
      const method = (init.method || "GET").toUpperCase();
      if (path === "/api/tables") {
        return ok({ tables: [{ id: "t1", table_number: 1, capacity: 4, status: "free" }] });
      }
      if (path.startsWith("/api/orders?table_id=")) {
        return ok({ orders: openOrders });
      }
      if (path === "/api/branches") {
        return ok({ branches: [{ id: "b1", name: "Main", is_active: true }] });
      }
      if (path === "/api/menu") {
        return ok({
          categories: [{ name: "Drinks", items: [{ id: "m1", name: "Cola", price: 10 }] }],
        });
      }
      if (path === "/api/auth/me") {
        return ok({ user: { id: "u1", role: "cashier", branch_id: "b1" } });
      }
      if (path === "/api/sync/orders") return ok({ results: [] });
      if (path === "/api/shifts/current") return ok({ shift: { id: "s1" }, drawer: { expected_cash: 0 } });
      if (path === "/api/orders" && method === "POST") return ok({ order: { id: "o1" } });
      if (path === "/api/orders/o9/items" && method === "POST") {
        return ok({
          order: {
            id: "o9",
            status: "pending",
            subtotal: 23.48,
            discount_total: 0,
            tax_amount: 3.52,
            grand_total: 27,
          },
        });
      }
      if (path === "/api/orders/o1/payments") return ok({ ok: true });
      if (path === "/api/tables/t1") return ok({ ok: true });
      if (path === "/api/orders/o1/invoice/issue") {
        invoiceIssued = true;
        return ok({ ok: true });
      }
      if (path === "/api/orders/o1/invoice") {
        invoiceRequests.push(method);
        return invoiceIssued
          ? ok({ invoice })
          : { ok: false, status: 404, json: () => Promise.resolve({}) };
      }
      return ok({});
    });
    window.WebSocket = class {
      constructor() {
        this.onmessage = null;
        this.onclose = null;
      }
    };

    window.eval(read("frontend/js/offline-queue.js"));
    window.eval(read("frontend/js/print-a4.js"));
    window.eval(read("frontend/js/pos.js"));
    await whenLoaded(window);
    await flush();
    await flush();
    return { window, invoiceRequests };
  }

  // Table -> menu item -> pay, leaving the receipt action on screen.
  async function sellOneCola(window) {
    const doc = window.document;
    const table = doc.querySelector("#tableList .table-btn");
    expect(table).not.toBeNull();
    click(window, table);
    await flush();

    const item = doc.querySelector("#menuList .menu-item");
    expect(item).not.toBeNull();
    click(window, item);
    expect(doc.getElementById("payBtn").disabled).toBe(false);

    click(window, doc.getElementById("payBtn"));
    await flush();
    await flush();
    await flush();

    expect(doc.getElementById("receiptActions").style.display).toBe("block");
    expect(doc.getElementById("printA4Btn").disabled).toBe(false);
  }

  it("prints the invoice of the order that was just paid", async () => {
    const { window, invoiceRequests } = await loadPos();
    const doc = window.document;
    await sellOneCola(window);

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
    // The shared writer is covered elsewhere; here the question is whether the
    // till asks for the right invoice and hands it to the print window.
    window.writeA4Document = jest.fn();

    click(window, doc.getElementById("printA4Btn"));
    await flush();
    await flush();

    expect(window.open).toHaveBeenCalledTimes(1);
    expect(window.writeA4Document).toHaveBeenCalledWith(printWindow, invoice);
    // 404 first, then the issue call, then the invoice is fetched again.
    expect(invoiceRequests).toEqual(["GET", "GET"]);

    const payment = window.fetch.mock.calls.find(
      ([url, init]) => String(url) === "/api/orders/o1/payments" && init.method === "POST"
    );
    expect(payment).toBeDefined();
    expect(JSON.parse(payment[1].body).amount).toBe(10);
  });

  it("loads a table's unpaid order and pays it without creating a new one", async () => {
    const openOrder = {
      id: "o9",
      status: "pending",
      payment_status: "unpaid",
      table_id: "t1",
      subtotal: 15.65,
      discount_total: 0,
      tax_amount: 2.35,
      grand_total: 18,
      items: [
        { id: "l1", name: "Cola", quantity: 2, unit_price: 9, line_total: 18 },
      ],
    };
    const { window } = await loadPos([openOrder]);
    const doc = window.document;

    click(window, doc.querySelector("#tableList .table-btn"));
    await flush();
    await flush();

    // The kitchen's ticket is on screen, and the menu stays open for more items.
    expect(doc.getElementById("menuSection").style.display).toBe("block");
    expect(doc.getElementById("orderList").textContent).toContain("Cola");
    expect(doc.getElementById("grandTotal").textContent).toBe("18.00");
    expect(doc.getElementById("subtotal").textContent).toBe("15.65");
    expect(doc.getElementById("tax").textContent).toBe("2.35");
    expect(doc.getElementById("orderTag").hidden).toBe(false);
    const payBtn = doc.getElementById("payBtn");
    expect(payBtn.disabled).toBe(false);
    expect(doc.getElementById("addOrderBtn").disabled).toBe(true);
    expect(doc.getElementById("discountCode").disabled).toBe(false);

    click(window, payBtn);
    await flush();
    await flush();
    await flush();

    const payment = window.fetch.mock.calls.find(
      ([url, init]) => String(url) === "/api/orders/o9/payments" && init.method === "POST"
    );
    expect(payment).toBeDefined();
    expect(JSON.parse(payment[1].body).amount).toBe(18);
    // Paying an existing order must not create a second one.
    const create = window.fetch.mock.calls.find(
      ([url, init]) => String(url) === "/api/orders" && init.method === "POST"
    );
    expect(create).toBeUndefined();
  });

  it("adds new items to a loaded order and pays the server total", async () => {
    const openOrder = {
      id: "o9",
      status: "pending",
      payment_status: "unpaid",
      table_id: "t1",
      subtotal: 15.65,
      discount_total: 0,
      tax_amount: 2.35,
      grand_total: 18,
      items: [{ id: "l1", name: "Cola", quantity: 2, unit_price: 9, line_total: 18 }],
    };
    const { window } = await loadPos([openOrder]);
    const doc = window.document;

    click(window, doc.querySelector("#tableList .table-btn"));
    await flush();
    await flush();

    // Add one more Cola from the menu to the loaded order.
    click(window, doc.querySelector("#menuList .menu-item"));
    const lines = doc.querySelectorAll("#orderList .menu-item");
    expect(lines).toHaveLength(2);
    expect(doc.getElementById("grandTotal").textContent).toBe("28.00");

    click(window, doc.getElementById("payBtn"));
    await flush();
    await flush();
    await flush();

    const append = window.fetch.mock.calls.find(
      ([url, init]) => String(url) === "/api/orders/o9/items" && init.method === "POST"
    );
    expect(append).toBeDefined();
    const body = JSON.parse(append[1].body);
    expect(body.items).toHaveLength(1);
    expect(body.items[0].menu_item_id).toBe("m1");
    expect(body.items[0].quantity).toBe(1);

    // The payment uses the re-stored total, not the till's local sum.
    const payment = window.fetch.mock.calls.find(
      ([url, init]) => String(url) === "/api/orders/o9/payments" && init.method === "POST"
    );
    expect(JSON.parse(payment[1].body).amount).toBe(27);
    // No second order was created for the same table.
    const create = window.fetch.mock.calls.find(
      ([url, init]) => String(url) === "/api/orders" && init.method === "POST"
    );
    expect(create).toBeUndefined();
  });

  it("sends the order to the kitchen without taking payment", async () => {
    const { window } = await loadPos();
    const doc = window.document;

    click(window, doc.querySelector("#tableList .table-btn"));
    await flush();
    click(window, doc.querySelector("#menuList .menu-item"));

    const addBtn = doc.getElementById("addOrderBtn");
    expect(addBtn.disabled).toBe(false);
    click(window, addBtn);
    await flush();
    await flush();

    const create = window.fetch.mock.calls.find(
      ([url, init]) => String(url) === "/api/orders" && init.method === "POST"
    );
    expect(create).toBeDefined();
    const body = JSON.parse(create[1].body);
    expect(body.table_id).toBe("t1");
    expect(body.items).toHaveLength(1);
    expect(body.items[0].menu_item_id).toBe("m1");

    // The kitchen has the order, but no money was taken.
    const payment = window.fetch.mock.calls.find(([url]) => String(url).includes("/payments"));
    expect(payment).toBeUndefined();

    // The ticket stays on screen so the cashier can take payment next.
    expect(doc.getElementById("posStatus").textContent).toBe(
      "Order sent. Take payment now, or start a new order."
    );
    expect(doc.getElementById("orderSection").style.display).toBe("block");
    expect(doc.getElementById("newOrderBtn").hidden).toBe(false);
    expect(addBtn.disabled).toBe(true);
  });

  it("takes a takeaway order without a table", async () => {
    const { window } = await loadPos();
    const doc = window.document;

    click(window, doc.querySelector('[data-order-type="takeaway"]'));
    await flush();
    await flush();

    // No table: the menu opens and the payment is allowed.
    expect(doc.getElementById("menuSection").style.display).toBe("block");
    click(window, doc.querySelector("#menuList .menu-item"));
    expect(doc.getElementById("payBtn").disabled).toBe(false);

    click(window, doc.getElementById("payBtn"));
    await flush();
    await flush();
    await flush();

    const create = window.fetch.mock.calls.find(
      ([url, init]) => String(url) === "/api/orders" && init.method === "POST"
    );
    expect(create).toBeDefined();
    const body = JSON.parse(create[1].body);
    expect(body.order_type).toBe("takeaway");
    // No table key at all: the server reads a missing table as "none".
    expect(body.table_id).toBeUndefined();
    expect(body.items).toHaveLength(1);

    const payment = window.fetch.mock.calls.find(([url]) => String(url).includes("/payments"));
    expect(payment).toBeDefined();
  });

  it("asks for the delivery address before taking payment", async () => {
    const { window } = await loadPos();
    const doc = window.document;

    click(window, doc.querySelector('[data-order-type="delivery"]'));
    await flush();
    await flush();
    click(window, doc.querySelector("#menuList .menu-item"));

    click(window, doc.getElementById("payBtn"));
    await flush();

    expect(doc.getElementById("posStatus").textContent).toBe(
      "Enter the delivery address before taking payment."
    );
    const blocked = window.fetch.mock.calls.find(
      ([url, init]) => String(url) === "/api/orders" && init.method === "POST"
    );
    expect(blocked).toBeUndefined();

    doc.getElementById("deliveryAddress").value = "12 Nile St";
    click(window, doc.getElementById("payBtn"));
    await flush();
    await flush();
    await flush();

    const create = window.fetch.mock.calls.find(
      ([url, init]) => String(url) === "/api/orders" && init.method === "POST"
    );
    expect(create).toBeDefined();
    const body = JSON.parse(create[1].body);
    expect(body.order_type).toBe("delivery");
    expect(body.delivery_address).toBe("12 Nile St");
    // No table key at all: the server reads a missing table as "none".
    expect(body.table_id).toBeUndefined();
  });

  it("tells the cashier when the print window is blocked", async () => {
    const { window } = await loadPos();
    const doc = window.document;
    await sellOneCola(window);

    window.open = jest.fn(() => null);
    click(window, doc.getElementById("printA4Btn"));
    await flush();

    expect(window.open).toHaveBeenCalledTimes(1);
    expect(doc.getElementById("posStatus").textContent).toBe(
      "Could not open the print window — allow popups for this site."
    );
  });
});
