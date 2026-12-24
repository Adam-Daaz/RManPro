"use strict";

const { Pool } = require("pg");
const { seedBoth, TENANT_A, TENANT_B, STAFF_A, STAFF_B } = require("./helpers/seed-tenants");

jest.setTimeout(60000);

let appPool;

function appPoolUrl() {
  const u = new URL(process.env.DATABASE_URL_MIGRATE || "postgres://restaurant_user:local_dev_password@127.0.0.1:5433/restaurant");
  u.username = "rman_app";
  u.password = process.env.RMAN_APP_PASSWORD || "local_dev_password";
  return u.toString();
}

async function withTenantContext(tenantId, fn) {
  const client = await appPool.connect();
  try {
    await client.query("SELECT set_config('app.restaurant_id', $1, false)", [tenantId || ""]);
    return await fn(client);
  } finally {
    try {
      await client.query("SELECT set_config('app.restaurant_id', '', false)");
    } catch (e) {
      /* ignore */
    }
    client.release();
  }
}

beforeAll(async () => {
  await seedBoth();
  appPool = new Pool({ connectionString: appPoolUrl(), max: 2 });
  await appPool.query("SELECT 1");
}, 60000);

afterAll(async () => {
  if (appPool) await appPool.end();
  const { Pool: P } = require("pg");
  const admin = new P({
    connectionString: process.env.DATABASE_URL_MIGRATE || "postgres://restaurant_user:local_dev_password@127.0.0.1:5433/restaurant",
  });
  await admin.query("DELETE FROM mfa_recovery_codes WHERE staff_id IN ($1, $2)", [STAFF_A, STAFF_B]);
  await admin.query("DELETE FROM staff WHERE id IN ($1, $2)", [STAFF_A, STAFF_B]);
  await admin.query("DELETE FROM restaurants WHERE id IN ($1, $2)", [TENANT_A, TENANT_B]);
  await admin.end();
});

describe("RLS enforcement as rman_app", () => {
  it("tenant A cannot see tenant B staff", async () => {
    await withTenantContext(TENANT_A, async (client) => {
      const res = await client.query("SELECT id FROM staff WHERE id = $1", [STAFF_B]);
      expect(res.rows.length).toBe(0);
    });
  });

  it("tenant A can see its own staff", async () => {
    await withTenantContext(TENANT_A, async (client) => {
      const res = await client.query("SELECT id FROM staff WHERE id = $1", [STAFF_A]);
      expect(res.rows.length).toBe(1);
    });
  });

  it("tenant A cannot insert a row for tenant B", async () => {
    await withTenantContext(TENANT_A, async (client) => {
      let err = null;
      try {
        await client.query(
          "INSERT INTO categories (restaurant_id, name) VALUES ($1, $2)",
          [TENANT_B, "rls-cross-test"]
        );
      } catch (e) {
        err = e;
      }
      expect(err).not.toBeNull();
      expect(String(err.message).toLowerCase()).toMatch(/row-level security|policy/);
    });
  });

  it("missing tenant context yields no rows", async () => {
    await withTenantContext("", async (client) => {
      const res = await client.query("SELECT id FROM staff WHERE id = $1", [STAFF_A]);
      expect(res.rows.length).toBe(0);
    });
  });
});
