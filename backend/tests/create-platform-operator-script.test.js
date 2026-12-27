"use strict";

const path = require("node:path");
const { execFileSync } = require("node:child_process");
const { adminPool } = require("./helpers/db");

const PHONE = "0500000787";
const PASSWORD = "Password@1234";
const SCRIPT = path.join(__dirname, "..", "scripts", "create-platform-operator.js");

function run(args = []) {
  return execFileSync(process.execPath, [SCRIPT, ...args], {
    cwd: path.join(__dirname, ".."),
    env: { ...process.env, OPERATOR_PHONE: PHONE, OPERATOR_PASSWORD: PASSWORD },
    encoding: "utf8",
  });
}

async function activeState() {
  const { rows } = await adminPool.query(
    "SELECT is_active FROM platform_operators WHERE phone = $1",
    [PHONE]
  );
  return rows[0] ? rows[0].is_active : undefined;
}

describe("create-platform-operator script", () => {
  beforeAll(async () => {
    await adminPool.query("DELETE FROM platform_operators WHERE phone = $1", [PHONE]);
  });

  afterAll(async () => {
    await adminPool.query("DELETE FROM platform_operators WHERE phone = $1", [PHONE]);
    await adminPool.end();
  });

  it("creates, disables and re-enables a platform operator", async () => {
    expect(run()).toMatch(/created account/);
    expect(await activeState()).toBe(true);

    expect(run(["--disable"])).toMatch(/disabled/);
    expect(await activeState()).toBe(false);

    expect(run(["--enable"])).toMatch(/active/);
    expect(await activeState()).toBe(true);
  });

  it("rejects conflicting flags", () => {
    expect(() => run(["--enable", "--disable"])).toThrow();
  });
});
