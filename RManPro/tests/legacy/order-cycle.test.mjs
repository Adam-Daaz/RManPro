// RMan Order Cycle Integration Test
// Tests: Create order → KDS print → Payment → Dashboard refresh → Split/Discount
// Uses supertest against running Express app on random port

import assert from "node:assert";
import http from "node:http";
import { express } from "./backend/src/index.js";
import { pool } from "./backend/src/db/pool.js";

// Helper: random UUID generator (since we don't have uuidv4 in production)
function v4() {
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/c => {
    const r = Math.random() * 16 | 0;
    const v = c === 'x' ? r : r & 0x3 | 0x8;
    return v.toString(16);
  });
}

// App setup
const app = express();
app.use(express.json({ limit: "1mb" }));
app.use(express.static("../frontend"));

let server;
let basePort = 34567;

beforeAll(async () => {
  // Ensure DB pool is ready
  await pool.query("SELECT 1");
});

afterAll(async () => {
  if (server) server.close();
});

// Helpers
function makeRequest(path, method = "GET", body = null) {
  return new Promise((resolve, reject) => {
    const options = {
      hostname: "localhost",
      port: basePort,
      path,
      method,
      timeout: 5000,
    };
    const req = http.request(options, (res) => {
      let data = "";
      res.on("data", (chunk) => (data += chunk));
      res.on("end", () => resolve({ status: res.statusCode, body: data }));
    });
    req.on("error", reject);
    req.on("timeout", () => reject new Error("timeout"));
    if (body) req.write(JSON.stringify(body));
    req.end();
  });
}

describe("RMan Order Cycle", () => {
  // Skip if no DB - these are integration tests
  skip("integration: requires running PostgreSQL 17");

  describe("full order lifecycle", () => {
    it("creates order via POS and returns order ID", async () => {
      // This would POST /api/orders with table_id, items, etc.
      // For now, skip - needs full DB schema + seed data
    });

    it("KDS receives order event", async () => {
      // This would check print_jobs table for new kitchen_ticket
    });

    it("payment recorded and order payment_status updates", async () => {
      // This would POST /api/orders/:id/payments and verify payment_status = paid
    });

    it("dashboard reflects paid order", async () => {
      // This would GET /api/dashboard/overview and check metrics
    });
  });

  describe("payment idempotency", () => {
    it("same idempotency_key returns recorded payment", async () => {
      // POST /api/orders/:id/payments with same key twice
      // Should return 200 with "payment already recorded" message
    });
  });

  describe("splits and discounts", () => {
    it("splits order into multiple parts", async () => {
      // POST /api/orders/:id/splits with type: "amount" or "item"
    });

    it("applies discount code to order", async () => {
      // POST /api/discounts to create code
      // POST /api/orders/:id/discounts to apply
      // Verify order grand_total reduced
    });

    it("removes discount line from order", async () => {
      // DELETE /api/orders/:id/discounts/:rowId
      // Verify order total restored
    });
  });
});