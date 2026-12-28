"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { JSDOM } = require("jsdom");

const ROOT = path.join(__dirname, "..", "..");
const read = (relativePath) => fs.readFileSync(path.join(ROOT, relativePath), "utf8");

function makeWindow() {
  const html = '<!doctype html><html lang="en" dir="ltr"><body><div id="status"></div><button id="btn">Save</button></body></html>';
  const dom = new JSDOM(html, { url: "http://localhost/admin.html", runScripts: "outside-only" });
  const { window } = dom;
  window.setInterval = () => 0;
  window.localStorage.setItem("access_token", "t");
  window.localStorage.setItem("rman-lang", "en");
  window.eval(read("frontend/js/i18n.js"));
  window.eval(read("frontend/js/admin-common.js"));
  return window;
}

describe("AdminUI.saveStatus", () => {
  it("shows saving state with neutral class", () => {
    const window = makeWindow();
    const el = window.document.getElementById("status");
    window.AdminUI.saveStatus(el, "saving");
    expect(el.textContent).toBe("Saving...");
    expect(el.className).toBe("alert show");
  });

  it("shows saved state with success class", () => {
    const window = makeWindow();
    const el = window.document.getElementById("status");
    window.AdminUI.saveStatus(el, "saved");
    expect(el.textContent).toBe("Saved");
    expect(el.className).toBe("alert show alert-success");
  });

  it("shows failed state with error class", () => {
    const window = makeWindow();
    const el = window.document.getElementById("status");
    window.AdminUI.saveStatus(el, "failed");
    expect(el.textContent).toBe("Save failed");
    expect(el.className).toBe("alert show alert-error");
  });

  it("accepts an element id string", () => {
    const window = makeWindow();
    const el = window.AdminUI.saveStatus("status", "error", "Custom message");
    expect(el.textContent).toBe("Custom message");
    expect(el.className).toBe("alert show alert-error");
  });

  it("uses a custom message when provided", () => {
    const window = makeWindow();
    const el = window.document.getElementById("status");
    window.AdminUI.saveStatus(el, "saved", "All good");
    expect(el.textContent).toBe("All good");
  });
});

describe("AdminUI.setBusy", () => {
  it("disables a button and marks it busy", () => {
    const window = makeWindow();
    const btn = window.document.getElementById("btn");
    window.AdminUI.setBusy(btn, true);
    expect(btn.disabled).toBe(true);
    expect(btn.classList.contains("is-busy")).toBe(true);
    expect(btn.getAttribute("aria-busy")).toBe("true");
  });

  it("restores the previous disabled state when released", () => {
    const window = makeWindow();
    const btn = window.document.getElementById("btn");
    window.AdminUI.setBusy(btn, true);
    window.AdminUI.setBusy(btn, false);
    expect(btn.disabled).toBe(false);
    expect(btn.classList.contains("is-busy")).toBe(false);
    expect(btn.getAttribute("aria-busy")).toBeNull();
  });

  it("keeps a previously disabled button disabled after release", () => {
    const window = makeWindow();
    const btn = window.document.getElementById("btn");
    btn.disabled = true;
    window.AdminUI.setBusy(btn, true);
    window.AdminUI.setBusy(btn, false);
    expect(btn.disabled).toBe(true);
  });

  it("accepts an element id string", () => {
    const window = makeWindow();
    const btn = window.AdminUI.setBusy("btn", true);
    expect(btn.disabled).toBe(true);
  });
});
