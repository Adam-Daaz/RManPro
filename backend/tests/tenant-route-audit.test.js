"use strict";

// The route audit is a security reference. It must show the real guard for
// platform, tenant admin and metrics routes, and the committed document must
// match what the generator writes today.

const fs = require("node:fs");
const path = require("node:path");
const { collectRoutes, buildReport } = require("../scripts/tenant-routes");

const REPORT_PATH = path.join(__dirname, "..", "..", "docs", "tenant-route-audit.md");

describe("tenant route audit", () => {
  const { rows } = collectRoutes();
  const byRoute = (mount, method = "GET") => rows.find((r) => r.mount === mount && r.method === method);

  it("resolves handlers and guards for the tenant, platform and metrics routes", () => {
    expect(rows.some((r) => r.handler === "(handler not found)" || r.handlerFile === "")).toBe(false);

    expect(byRoute("/api/tenants", "POST").authType).toBe("platform_operator");
    expect(byRoute("/api/tenants/:id/archive", "POST").authType).toBe("platform_operator");
    expect(byRoute("/api/tenants/:id/restore", "POST").authType).toBe("platform_operator");
    expect(byRoute("/api/tenants/:id/export").authType).toBe("platform_operator");

    expect(byRoute("/api/platform/login", "POST").authType).toBe("public");
    expect(byRoute("/api/platform/mfa/enroll", "POST").authType).toBe("platform_setup");
    expect(byRoute("/api/platform/mfa/verify", "POST").authType).toBe("platform_setup");
    expect(byRoute("/api/platform/impersonate", "POST").authType).toBe("platform_operator");
    expect(byRoute("/api/internal/metrics").authType).toBe("metrics_secret");

    // Staff login and platform login are different handlers in different files.
    expect(byRoute("/api/auth/login", "POST").handlerFile).toMatch(/controllers\/auth\.js$/);
    expect(byRoute("/api/platform/login", "POST").handlerFile).toMatch(/controllers\/platform\.js$/);
  });

  it("keeps the committed audit document in sync", () => {
    const current = fs.readFileSync(REPORT_PATH, "utf8");
    expect(current).toBe(buildReport());
    expect(current).not.toContain("handler not found");
  });
});
