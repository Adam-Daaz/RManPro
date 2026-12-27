"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { JSDOM } = require("jsdom");

const ROOT = path.join(__dirname, "..", "..");
const read = (relativePath) => fs.readFileSync(path.join(ROOT, relativePath), "utf8");

const flush = () => new Promise((resolve) => setImmediate(resolve));

function makeMenu() {
  return {
    categories: [
      { id: "c1", name: "Main", items: [
        { id: "i1", name: "Burger", price: 10, is_available: true },
        { id: "i2", name: "Pizza", price: 12, is_available: true },
      ] },
      { id: "c2", name: "Drinks", items: [
        { id: "i3", name: "Cola", price: 3, is_available: true },
      ] },
    ],
  };
}

async function loadPos() {
  const html = read("frontend/pos.html");
  const dom = new JSDOM(html, { url: "http://localhost/pos.html", runScripts: "outside-only" });
  const { window } = dom;
  window.setInterval = () => 0;
  window.localStorage.setItem("access_token", "tok");
  window.localStorage.setItem("rman-lang", "en");
  window.localStorage.setItem("rman-branch", "b1");

  window.fetch = async (url) => {
    const u = String(url);
    if (u.includes("/api/tables")) {
      return { ok: true, json: async () => ({ tables: [{ id: "t1", table_number: 1, capacity: 4, status: "free" }] }) };
    }
    if (u.includes("/api/branches")) {
      return { ok: true, json: async () => ({ branches: [{ id: "b1", name: "Main", is_active: true, is_default: true }] }) };
    }
    if (u.includes("/api/menu")) {
      return { ok: true, json: async () => makeMenu() };
    }
    return { ok: false, json: async () => ({}) };
  };
  window.WebSocket = function () {
    const s = { onmessage: null, onclose: null };
    window.__socket = s;
    return s;
  };
  window.confirm = () => true;
  window.alert = () => {};

  window.eval(read("frontend/js/i18n.js"));
  window.eval(read("frontend/js/offline-queue.js"));
  window.eval(read("frontend/js/sync-client.js"));
  window.eval(read("frontend/js/pos.js"));

  // Let init fetches settle.
  await flush();
  await flush();
  await flush();
  return window;
}

describe("POS page", () => {
  it("shows the menu after a table is selected", async () => {
    const window = await loadPos();
    const tableBtn = window.document.querySelector('.table-btn[data-table-id="t1"]');
    expect(tableBtn).not.toBeNull();
    tableBtn.click();
    await flush();
    await flush();
    const menu = window.document.getElementById("menuSection");
    expect(menu.style.display).toBe("block");
    expect(window.document.getElementById("menuList").textContent).toContain("Burger");
  });

  it("filters menu items by search", async () => {
    const window = await loadPos();
    const tableBtn = window.document.querySelector('.table-btn[data-table-id="t1"]');
    tableBtn.click();
    await flush();
    await flush();
    const search = window.document.getElementById("menuSearch");
    search.value = "Burger";
    search.dispatchEvent(new window.Event("input", { bubbles: true }));
    await flush();
    const list = window.document.getElementById("menuList").textContent;
    expect(list).toContain("Burger");
    expect(list).not.toContain("Pizza");
  });

  it("switches items with category tabs", async () => {
    const window = await loadPos();
    const tableBtn = window.document.querySelector('.table-btn[data-table-id="t1"]');
    tableBtn.click();
    await flush();
    await flush();
    const tabs = Array.from(window.document.querySelectorAll("#menuTabs .ui-tab"));
    const drinksTab = tabs.find((t) => t.textContent === "Drinks");
    expect(drinksTab).not.toBeNull();
    drinksTab.click();
    await flush();
    const list = window.document.getElementById("menuList").textContent;
    expect(list).toContain("Cola");
    expect(list).not.toContain("Burger");
  });

  it("updates the mobile cart bar when an item is added", async () => {
    const window = await loadPos();
    const tableBtn = window.document.querySelector('.table-btn[data-table-id="t1"]');
    tableBtn.click();
    await flush();
    await flush();
    const burger = Array.from(window.document.querySelectorAll("#menuList .menu-item")).find((el) =>
      el.textContent.includes("Burger")
    );
    expect(burger).not.toBeNull();
    burger.click();
    await flush();
    const bar = window.document.getElementById("mobileCartBtn");
    expect(bar.hidden).toBe(false);
    expect(window.document.getElementById("mobileCartCount").textContent).toContain("1");
  });
});
