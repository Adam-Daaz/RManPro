"use strict";

/**
 * Real browser check for the verification link page: the browser opens
 * /signup.html?verify=TOKEN, the page calls the API, shows the Arabic success
 * text, takes the token out of the address bar, and the database row is
 * verified. Runs only when the Playwright Chromium binary is installed and
 * its shared libraries are present (for example after `playwright install
 * --with-deps chromium`). Otherwise the suite reports it as skipped.
 */

/* global document */
const crypto = require("node:crypto");
const fs = require("node:fs");
const http = require("node:http");
const { execFileSync } = require("node:child_process");
const { chromium } = require("playwright");
const app = require("../src/app");
const { adminPool } = require("./helpers/db");

function browserUsable() {
  const exe = chromium.executablePath();
  if (!fs.existsSync(exe)) return false;
  try {
    const libs = execFileSync("ldd", [exe], { encoding: "utf8" });
    return !/not found/.test(libs);
  } catch (err) {
    return false;
  }
}

const maybe = browserUsable() ? describe : describe.skip;

maybe("verify page in a real browser", () => {
  let server;
  let browser;
  let baseUrl;
  let restaurantId;
  let phone;
  const token = crypto.randomBytes(32).toString("hex");
  const email = `browser-${Date.now()}@example.com`;

  beforeAll(async () => {
    const restaurant = await adminPool.query(
      "INSERT INTO restaurants (name, phone) VALUES ($1, $2) RETURNING id",
      ["Browser Verify Cafe", "0500000000"]
    );
    restaurantId = restaurant.rows[0].id;
    phone = "05" + String(Date.now()).slice(-8);
    await adminPool.query(
      `INSERT INTO staff (restaurant_id, name, phone, role, password_hash, is_active,
                          email, email_verified, email_verification_token,
                          email_verification_expires, verification_sent_at)
       VALUES ($1, 'Browser Admin', $2, 'admin', 'x', TRUE, $3, FALSE, $4,
               now() + interval '1 hour', now())`,
      [
        restaurantId,
        phone,
        email,
        crypto.createHash("sha256").update(token).digest("hex"),
      ]
    );
    server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    baseUrl = `http://127.0.0.1:${server.address().port}`;
    browser = await chromium.launch({ headless: true, args: ["--no-sandbox"] });
  });

  afterAll(async () => {
    if (browser) await browser.close().catch(() => {});
    if (server) await new Promise((resolve) => server.close(resolve));
    if (restaurantId) {
      await adminPool.query("DELETE FROM restaurants WHERE id = $1", [restaurantId]).catch(() => {});
    }
    await adminPool.end();
  });

  it("verifies the email from the link and removes the token from the URL", async () => {
    const page = await browser.newPage();
    await page.goto(`${baseUrl}/signup.html?verify=${token}`, { waitUntil: "domcontentloaded" });
    await page.waitForFunction(
      () => {
        const el = document.getElementById("verifyStatus");
        return el && el.textContent.includes("تم تأكيد البريد الإلكتروني");
      },
      { timeout: 10000 }
    );

    expect(page.url()).toBe(`${baseUrl}/signup.html`);
    expect(await page.locator("#signupForm").isHidden()).toBe(true);
    expect(await page.locator("#verifyPanel").isVisible()).toBe(true);
    expect(await page.locator("#verifyStatus").textContent()).toContain(
      "يمكنك تسجيل الدخول الآن"
    );

    const row = await adminPool.query(
      "SELECT email_verified, email_verification_token, email_verification_expires FROM staff WHERE restaurant_id = $1 AND phone = $2",
      [restaurantId, phone]
    );
    expect(row.rows[0].email_verified).toBe(true);
    expect(row.rows[0].email_verification_token).toBeNull();
    expect(row.rows[0].email_verification_expires).toBeNull();
    await page.close();
  });
});
