"use strict";

/**
 * The operating settings page owns the production units, the automatic kitchen
 * ticket switch and the cancel/recall reason list. The menu admin page keeps
 * only the unit choice per category and per item, so the two must not drift
 * back into one another.
 */

const fs = require("node:fs");
const path = require("node:path");
const { JSDOM } = require("jsdom");

const ROOT = path.join(__dirname, "..", "..");
const read = (relativePath) => fs.readFileSync(path.join(ROOT, relativePath), "utf8");
const flush = () => new Promise((resolve) => setImmediate(resolve));

function signedToken(payload) {
  const enc = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");
  return `${enc({ alg: "none", typ: "JWT" })}.${enc(payload)}.sig`;
}

function makeWindow(html, url) {
  const dom = new JSDOM(html, { url, runScripts: "outside-only" });
  const { window } = dom;
  window.setInterval = () => 0;
  window.localStorage.setItem("access_token", signedToken({ sub: "u1", role: "admin", exp: 4102444800 }));
  window.localStorage.setItem("user", JSON.stringify({ id: "u1", role: "admin", branch_id: "b1" }));
  window.localStorage.setItem("rman-lang", "en");
  window.confirm = jest.fn(() => true);
  window.eval(read("frontend/js/i18n.js"));
  return window;
}

const units = [
  { id: "unit-1", name: "المطبخ الساخن", name_en: "Hot kitchen", station_kind: "kitchen", print_enabled: true, kds_enabled: true },
];
const reasons = [
  { id: "r1", code: "kitchen_error", name: "خطأ في المطبخ", name_en: "Kitchen mistake", usage: "cancel", requires_manager: false, is_active: true },
];

function jsonBody(data) {
  return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(data) });
}

describe("operating settings page", () => {
  async function loadPage() {
    const window = makeWindow(read("frontend/settings-operations.html"), "http://localhost/settings-operations.html");
    const calls = [];
    window.fetch = jest.fn((url, init = {}) => {
      const target = String(url);
      const method = (init.method || "GET").toUpperCase();
      calls.push({ target, method, body: init.body ? JSON.parse(init.body) : null });
      if (target === "/api/production-units") return jsonBody({ units });
      if (target === "/api/production-units/settings") return jsonBody({ auto_kitchen_tickets: false });
      if (target.startsWith("/api/cancel-reasons")) return jsonBody({ reasons });
      if (target === "/api/aggregators" && method === "POST") {
        return jsonBody({ api_key: "rman_test_key", channel: { id: "ch1", provider: "jahez" } });
      }
      if (target === "/api/aggregators") return jsonBody({ channels: [] });
      if (target === "/api/menu") {
        return jsonBody({ categories: [{ name: "Food", items: [{ id: "item-1", name: "برجر" }] }] });
      }
      return jsonBody({});
    });
    window.eval(read("frontend/js/admin-common.js"));
    window.eval(read("frontend/js/settings-operations.js"));
    await flush();
    await flush();
    return { window, calls };
  }

  it("draws the units and the reasons from the API", async () => {
    const { window } = await loadPage();
    const doc = window.document;
    expect(doc.querySelectorAll("#unitsList .unit-row")).toHaveLength(1);
    expect(doc.querySelector("#unitsList .u-name").value).toBe("المطبخ الساخن");
    expect(doc.querySelectorAll("#cancelReasonsList .unit-row")).toHaveLength(1);
    expect(doc.querySelector("#cancelReasonsList .r-name").value).toBe("خطأ في المطبخ");
  });

  it("creates a delivery app channel and shows its key once", async () => {
    const { window, calls } = await loadPage();
    const form = window.document.getElementById("aggChannelForm");
    form.querySelector('[name="provider"]').value = "jahez";
    form.querySelector('[name="webhook_url"]').value = "https://example.com/hook";
    form.dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true }));
    await flush();
    await flush();

    const post = calls.find((c) => c.method === "POST" && c.target === "/api/aggregators");
    expect(post.body).toEqual({ provider: "jahez", webhook_url: "https://example.com/hook" });
    expect(window.document.getElementById("aggKeyBox").textContent).toContain("rman_test_key");
  });

  it("saves a unit, the auto ticket switch and a new reason", async () => {
    const { window, calls } = await loadPage();
    const doc = window.document;

    const save = doc.querySelector('#unitsList button[data-unit-action="save"]');
    save.dispatchEvent(new window.MouseEvent("click", { bubbles: true }));
    await flush();
    const unitPatch = calls.find((c) => c.method === "PATCH" && c.target === "/api/production-units/unit-1");
    expect(unitPatch).toBeTruthy();
    expect(unitPatch.body.station_kind).toBe("kitchen");

    const box = doc.getElementById("autoTickets");
    box.checked = true;
    box.dispatchEvent(new window.Event("change", { bubbles: true }));
    await flush();
    const settingsPatch = calls.find(
      (c) => c.method === "PATCH" && c.target === "/api/production-units/settings"
    );
    expect(settingsPatch.body).toEqual({ auto_kitchen_tickets: true });

    const form = doc.getElementById("cancelReasonForm");
    form.querySelector('[name="code"]').value = "late_order";
    form.querySelector('[name="name"]').value = "طلب متأخر";
    form.querySelector('[name="usage"]').value = "both";
    form.dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true }));
    await flush();
    const reasonPost = calls.find((c) => c.method === "POST" && c.target === "/api/cancel-reasons");
    expect(reasonPost.body).toEqual({ code: "late_order", name: "طلب متأخر", usage: "both", requires_manager: false });
  });
});

describe("menu admin page after the split", () => {
  it("no longer serves the units panel, the auto ticket switch or the reasons", () => {
    const html = read("frontend/menu-admin.html");
    expect(html).not.toContain('id="unitsList"');
    expect(html).not.toContain('id="autoTickets"');
    expect(html).not.toContain('id="cancelReasonsList"');
    expect(html).not.toContain('id="unitForm"');
    expect(html).not.toContain('id="cancelReasonForm"');
  });

  it("still offers the unit choice on every category and item", async () => {
    const window = makeWindow(read("frontend/menu-admin.html"), "http://localhost/menu-admin.html");
    const menu = {
      categories: [
        {
          id: "cat-1",
          name: "برجر",
          production_unit_id: "unit-1",
          items: [{ id: "item-1", name: "برجر لحم", price: 20, production_unit_id: "unit-1", is_available: true }],
        },
      ],
    };
    window.fetch = jest.fn((url) => {
      const target = String(url);
      if (target === "/api/production-units") return jsonBody({ units });
      if (target === "/api/menu") return jsonBody(menu);
      if (target.includes("modifier-groups")) return jsonBody({ groups: [] });
      return jsonBody({});
    });
    window.eval(read("frontend/js/menu-admin.js"));
    await flush();
    await flush();

    const doc = window.document;
    const categoryUnit = doc.querySelector(".category-header .cat-unit");
    const itemUnit = doc.querySelector(".item-row .item-unit");
    expect(categoryUnit).toBeTruthy();
    expect(itemUnit).toBeTruthy();
    expect(categoryUnit.textContent).toContain(units[0].name);
    expect(itemUnit.textContent).toContain(units[0].name);
  });
});
