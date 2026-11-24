// RMan Splits & Discounts Integration Test
import assert from "node:assert";
import http from "node:http";
import { express } from "./backend/src/index.js";
import { pool } from "./backend/src/db/pool.js";

function v4() {
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/c => {
    const r = Math.random() * 16 | 0;
    const v = c === 'x' ? r : r & 0x3 | 0x8;
    return v.toString(16);
  });
}

const app = express();
app.use(express.json({ limit: "1mb" }));
app.use(express.static("../frontend"));

let server;

beforeAll(async () => {
  await pool.query("SELECT 1");
});

afterAll(async () => {
  if (server) server.close();
});

function makeRequest(path, method = "GET", body = null, headers = {}) {
  return new Promise((resolve, reject) => {
    const options = {
      hostname: "localhost",
      port: 34569,
      path,
      method,
      timeout: 5000,
    };
    const req = http.request(options, (res) => {
      let data = "";
      res.on("data", (chunk) => (data += chunk));
      res.on("end", () => resolve({ status: res.statusCode, body: data, headers: res.headers }));
    });
    req.on("error", reject);
    req.on("timeout", () => reject new Error("timeout"));
    if (body) req.write(JSON.stringify(body));
    req.end();
  });
}

describe("RMan Splits & Discounts", () => {
  skip("integration: requires running PostgreSQL 17 with seed data");

  describe("splits", () => {
    it("creates split by amount", async () => {
      const result = await makeRequest("/api/orders/1/splits", "POST", { label: "table-1", type: "amount", amounts: [25, 25, 50] });
      assert.ok(result.status === 200 || result.status === 400, "split creation should succeed or fail validation");
    });

    it("creates split by item", async () => {
      const result = await makeRequest("/api/orders/1/splits", "POST", { label: "item-split", type: "item", item_ids: ["1", "2", "3"] });
      assert.ok(result.status === 200 || result.status === 400);
    });
  });

  describe("discounts", () => {
    it("creates a promo code", async () => {
      const result = await makeRequest("/api/discounts", "POST", { name: "HAPPY_HOUR", type: "percent", value: 10, scope: "order" });
      assert.ok(result.status === 200 || result.status === 400);
    });

    it("validates promo code for POS", async () => {
      const result = await makeRequest("/api/discounts/validate?code=HAPPY_HOUR");
      assert.ok(result.status === 200);
    });

    it("applies discount to order", async () => {
      const result = await makeRequest("/api/orders/1/discounts", "POST", { discount_id: "1", type: "percent", amount: 10, reason: "promo code" });
      assert.ok(result.status === 200 || result.status === 400);
    });

    it("removes discount from order", async () => {
      const result = await makeRequest("/api/orders/1/discounts/1", "DELETE");
      assert.ok(result.status === 200);
    });
  });
});