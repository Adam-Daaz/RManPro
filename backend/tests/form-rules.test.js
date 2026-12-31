"use strict";

/**
 * Guards the shared form rules in frontend/js/form-rules.js:
 * side panel, Enter saves, Esc closes, numeric keyboard + Arabic digits,
 * field-level errors, preserved input and a locked save button.
 */

const fs = require("node:fs");
const path = require("node:path");
const { JSDOM } = require("jsdom");

const ROOT = path.join(__dirname, "..", "..");
const read = (relativePath) => fs.readFileSync(path.join(ROOT, relativePath), "utf8");

const HTML = `<!doctype html><html lang="ar" dir="rtl"><body class="customers-page">
  <div class="section">
    <h2>إضافة عميل</h2>
    <form id="addForm" data-panel-form>
      <label class="field"><span>الاسم</span><input name="name" required></label>
      <label class="field"><span>السعر</span><input name="price" type="number" step="0.01"></label>
      <label class="field"><span>العدد</span><input name="party" type="number" step="1"></label>
      <button class="btn" type="submit">حفظ</button>
    </form>
  </div>
</body></html>`;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function load() {
  const dom = new JSDOM(HTML, { url: "http://localhost/customers.html", runScripts: "outside-only" });
  const { window } = dom;
  window.eval(read("frontend/js/i18n.js"));
  window.confirm = jest.fn(() => true);
  let resolveFetch;
  window.fetch = () =>
    new Promise((resolve) => {
      resolveFetch = () => resolve({ ok: true, status: 200, json: () => Promise.resolve({}) });
    });
  window.eval(read("frontend/js/form-rules.js"));
  window.document.dispatchEvent(new window.Event("DOMContentLoaded", { bubbles: true }));
  return { window, resolveFetch: () => resolveFetch && resolveFetch() };
}

describe("shared form rules", () => {
  it("opens add forms in a side panel and focuses the first field", async () => {
    const { window } = await load();
    const doc = window.document;
    const panel = doc.querySelector(".form-panel");
    expect(panel).toBeTruthy();
    expect(panel.hidden).toBe(true);
    const trigger = doc.querySelector(".form-panel-trigger");
    expect(trigger).toBeTruthy();
    expect(doc.getElementById("addForm").closest(".form-panel")).toBe(panel);

    trigger.click();
    expect(panel.hidden).toBe(false);
    expect(doc.activeElement).toBe(doc.querySelector('#addForm [name="name"]'));
  });

  it("asks for decimal/numeric keyboards and accepts Arabic digits", async () => {
    const { window } = await load();
    const doc = window.document;
    const price = doc.querySelector('[name="price"]');
    const party = doc.querySelector('[name="party"]');
    expect(price.getAttribute("inputmode")).toBe("decimal");
    expect(party.getAttribute("inputmode")).toBe("numeric");

    expect(window.RManForms._normalizeDigits("١٢٫٥٠")).toBe("12.50");
    expect(window.RManForms._normalizeDigits("۱۲٫۲۵")).toBe("12.25");
  });

  it("shows the error under the field and keeps what was typed", async () => {
    const { window } = await load();
    const doc = window.document;
    const name = doc.querySelector('#addForm [name="name"]');
    name.value = "أحمد";
    doc.getElementById("addForm").dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true }));
    const invalid = new window.Event("invalid", { bubbles: false, cancelable: true });
    name.dispatchEvent(invalid);
    const error = name.closest(".field").querySelector(".field-error");
    expect(error).toBeTruthy();
    expect(error.hidden).toBe(false);
    expect(error.textContent.length).toBeGreaterThan(0);
    expect(name.getAttribute("aria-invalid")).toBe("true");
    expect(name.value).toBe("أحمد");
  });

  it("Enter saves, locks the save button while sending, and unlocks on the reply", async () => {
    const { window, resolveFetch } = await load();
    const doc = window.document;
    const form = doc.getElementById("addForm");
    const button = form.querySelector('button[type="submit"]');
    const name = form.querySelector('[name="name"]');
    name.value = "أحمد";
    let submits = 0;
    form.addEventListener("submit", () => {
      submits += 1;
      window.fetch("/api/customers", { method: "POST" });
    });

    name.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    await sleep(10);
    expect(submits).toBe(1);
    expect(button.disabled).toBe(true);

    // A second enter while locked must not submit again.
    name.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    await sleep(10);
    expect(submits).toBe(1);

    resolveFetch();
    await sleep(200);
    expect(button.disabled).toBe(false);
  });

  it("Esc asks before closing a dirty panel and closes when confirmed", async () => {
    const { window } = await load();
    const doc = window.document;
    const trigger = doc.querySelector(".form-panel-trigger");
    trigger.click();
    const panel = doc.querySelector(".form-panel");
    const name = doc.querySelector('#addForm [name="name"]');
    name.value = "تغيير";
    name.dispatchEvent(new window.Event("input", { bubbles: true }));

    window.confirm.mockReturnValueOnce(false);
    doc.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(panel.hidden).toBe(false);

    window.confirm.mockReturnValueOnce(true);
    doc.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(panel.hidden).toBe(true);
    expect(window.confirm).toHaveBeenCalled();
  });
});
