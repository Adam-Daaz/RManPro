"use strict";

const { adminPool } = require("./helpers/db");
const pool = adminPool; // fixture queries use the owner role; the app uses rman_app
const {
  generateRefreshToken,
  parseRefreshToken,
  revokeRefreshToken,
} = require("../src/services/auth-session");

let staffId;
let restaurantId;

async function activeTokens() {
  const { rows } = await pool.query(
    "SELECT family_id, revoked_at FROM refresh_tokens WHERE staff_id = $1 ORDER BY created_at",
    [staffId]
  );
  return rows;
}

beforeAll(async () => {
  const { rows } = await pool.query(
    "SELECT id, restaurant_id FROM staff WHERE is_active = TRUE ORDER BY created_at LIMIT 1"
  );
  if (rows.length === 0) throw new Error("no seeded staff to test with");
  staffId = rows[0].id;
  restaurantId = rows[0].restaurant_id;
});

beforeEach(async () => {
  await pool.query("DELETE FROM refresh_tokens WHERE staff_id = $1", [staffId]);
});

afterAll(async () => {
  await pool.query("DELETE FROM refresh_tokens WHERE staff_id = $1", [staffId]);
  await pool.end();
});

describe("refresh token families", () => {
  it("starts a separate family per login and keeps other devices signed in", async () => {
    await generateRefreshToken(staffId, restaurantId);
    await generateRefreshToken(staffId, restaurantId);

    const rows = await activeTokens();
    expect(rows).toHaveLength(2);
    expect(rows.every((r) => r.revoked_at === null)).toBe(true);
    expect(rows[0].family_id).not.toBe(rows[1].family_id);
  });

  it("rotates inside one family and revokes only the token that was used", async () => {
    const first = await generateRefreshToken(staffId, restaurantId);
    const rotated = await parseRefreshToken(first.refresh_token);

    const rows = await activeTokens();
    expect(rows).toHaveLength(2);
    expect(new Set(rows.map((r) => r.family_id)).size).toBe(1);
    expect(rows.filter((r) => r.revoked_at === null)).toHaveLength(1);

    // The fresh token works, the rotated-away one does not.
    await expect(parseRefreshToken(first.refresh_token)).rejects.toThrow(/revoked/);
    await expect(parseRefreshToken(rotated.refresh_token)).resolves.toHaveProperty("access_token");
  });

  it("revokes the whole family on logout after a rotation", async () => {
    const first = await generateRefreshToken(staffId, restaurantId);
    const rotated = await parseRefreshToken(first.refresh_token);

    await revokeRefreshToken(rotated.refresh_token);

    const rows = await activeTokens();
    expect(rows.every((r) => r.revoked_at !== null)).toBe(true);
  });
});
