"use strict";

const { adminPool } = require("./helpers/db");

describe("tenant role (Phase 17)", () => {
  afterAll(async () => {
    await adminPool.end();
  });

  it("rman_app is not a superuser and does not bypass RLS", async () => {
    const result = await adminPool.query(
      "SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = 'rman_app'"
    );
    expect(result.rows).toHaveLength(1);
    expect(result.rows[0].rolsuper).toBe(false);
    expect(result.rows[0].rolbypassrls).toBe(false);
  });
});
