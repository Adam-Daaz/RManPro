"use strict";

// Route audit: every Express handler with its auth, roles, client-supplied ids
// and whether the handler touches restaurant_id at all.
//
// Writes docs/tenant-route-audit.md. Read it together with
// docs/tenant-surfaces.md, which covers WebSocket, public flows, sync, the
// print agent, schedulers and exports.
//
// Run: npm run audit:routes

const fs = require("fs");
const path = require("path");

const ROOT = path.join(__dirname, "..");
const SRC = path.join(ROOT, "src");
const OUT = path.join(ROOT, "..", "docs", "tenant-route-audit.md");

function read(file) {
  return fs.readFileSync(file, "utf8");
}

// ---- mounts ---------------------------------------------------------------

function mounts() {
  const app = read(path.join(SRC, "app.js"));
  const vars = new Map();
  for (const m of app.matchAll(/const\s+(\w+)\s*=\s*require\("(\.\/routes\/[^"]+)"\)/g)) {
    vars.set(m[1], m[2]);
  }
  for (const m of app.matchAll(/const\s+\{\s*(\w+)\s*\}\s*=\s*require\("(\.\/routes\/[^"]+)"\)/g)) {
    vars.set(m[1], m[2]);
  }
  const out = [];
  for (const m of app.matchAll(/app\.use\(\s*"([^"]+)"\s*,\s*([\w.]+)\s*\)/g)) {
    const [, prefix, name] = m;
    const base = name.split(".")[0];
    const mod = vars.get(base);
    if (!mod) continue;
    out.push({ prefix, name, module: mod.replace("./routes/", "") });
  }
  return out;
}

// ---- route parsing --------------------------------------------------------

function balanced(text, openIndex) {
  let depth = 0;
  for (let i = openIndex; i < text.length; i++) {
    const c = text[i];
    if (c === "(") depth++;
    else if (c === ")") {
      depth--;
      if (depth === 0) return text.slice(openIndex + 1, i);
    }
  }
  return text.slice(openIndex + 1);
}

function parseRoutes(file) {
  const text = read(file);
  const routes = [];

  // Middleware is often kept in a constant, for example
  // `const guard = [authenticateToken, authorizeRoles("admin", "manager")]`.
  // Expand those names so the auth and role columns are real.
  const consts = new Map();
  for (const m of text.matchAll(/const\s+([A-Za-z0-9_$]+)\s*=\s*(authorizeRoles\([^;]*?\)|\[[^\]]*\])/g)) {
    consts.set(m[1], m[2]);
  }
  const expand = (args, depth = 0) => {
    if (depth > 2) return args;
    let out = args;
    for (const [name, value] of consts) {
      if (new RegExp(`\\b${name}\\b`).test(args) && !out.includes(value)) {
        out += `, ${expand(value, depth + 1)}`;
      }
    }
    return out;
  };
  const usesRouterAuth = /router\.use\([^)]*authenticateToken/.test(text);

  for (const m of text.matchAll(/router\.(get|post|put|patch|delete)\s*\(/g)) {
    const args = expand(balanced(text, m.index + m[0].length - 1));
    const pathMatch = args.match(/^\s*(["'`])([^"'`]+)\1/);
    if (!pathMatch) continue;
    const rolesMatch = args.match(/authorizeRoles\(\s*([^)]*)\)/);
    const validateMatch = args.match(/validate\(\s*([^),]+)/);
    const handlers = [...args.matchAll(/(?:await\s+)?([A-Za-z_$][\w$]*)\s*\(\s*req\s*,\s*res\s*\)/g)];
    const inline = /\(req,\s*res\)\s*=>|function\s*\(\s*req\s*,\s*res/.test(args);
    routes.push({
      method: m[1].toUpperCase(),
      path: pathMatch[2],
      auth:
        usesRouterAuth ||
        /authenticateToken|authenticatePlatformOperator|authenticatePlatformSetup|authenticateMetrics/.test(args),
      roles: rolesMatch
        ? rolesMatch[1]
            .split(",")
            .map((r) => r.trim().replace(/["']/g, ""))
            .filter(Boolean)
        : [],
      validate: validateMatch ? validateMatch[1].trim() : "",
      handler: handlers.length ? handlers[handlers.length - 1][1] : inline ? "(inline)" : "",
    });
  }
  return routes;
}

// ---- handler bodies -------------------------------------------------------

function handlerIndex() {
  const index = new Map();
  const dir = path.join(SRC, "controllers");
  for (const file of fs.readdirSync(dir)) {
    if (!file.endsWith(".js")) continue;
    const rel = path.join("src", "controllers", file);
    const lines = read(path.join(dir, file)).split("\n");
    let current = null;
    lines.forEach((line, i) => {
      let m = line.match(/^(?:async\s+)?function\s+([A-Za-z0-9_$]+)\s*\(/);
      if (!m) m = line.match(/^const\s+([A-Za-z0-9_$]+)\s*=\s*(?:async\s*)?\(/);
      if (!m) m = line.match(/^const\s+([A-Za-z0-9_$]+)\s*=\s*(?:async\s*)?function/);
      if (m) {
        current = { name: m[1], file: rel, line: i + 1, lines: [] };
        index.set(m[1], current);
      }
      if (current) current.lines.push(line);
    });
  }
  return index;
}

function idsFromBody(body) {
  const out = new Set();
  for (const m of body.matchAll(/req\.(params|query|body)\.([A-Za-z0-9_]+)/g)) {
    out.add(`${m[1]}.${m[2]}`);
  }
  for (const m of body.matchAll(/req\.(params|query|body)\[/g)) out.add(`${m[1]}[...]`);
  return [...out].sort();
}

function collectRoutes() {
  const index = handlerIndex();
  const rows = [];
  const unmounted = [];
  const mountList = mounts();
  const seenModules = new Set();

  for (const mount of mountList) {
    seenModules.add(mount.module);
    const file = path.join(SRC, "routes", `${mount.module}.js`);
    if (!fs.existsSync(file)) continue;
    for (const route of parseRoutes(file)) {
      const fn = index.get(route.handler);
      const body = fn ? fn.lines.join("\n") : "";
      const ids = fn ? idsFromBody(body) : ["(handler not found)"];
      const tenantMention = /restaurant_id|restaurantId/.test(body);
      rows.push({
        ...route,
        mount: `${mount.prefix}${route.path === "/" ? "" : route.path}`,
        file: `src/routes/${mount.module}.js`,
        handlerFile: fn ? fn.file : "",
        handlerLine: fn ? fn.line : 0,
        ids,
        tenantMention,
      });
    }
  }

  // Routers never mounted: report them instead of hiding them.
  for (const file of fs.readdirSync(path.join(SRC, "routes"))) {
    if (!file.endsWith(".js")) continue;
    const mod = file.replace(/\.js$/, "");
    if (!seenModules.has(mod)) unmounted.push(`src/routes/${file}`);
  }

  return { rows, mountList, unmounted };
}

function run() {
  const { rows, mountList, unmounted } = collectRoutes();
  const publicRoutes = rows.filter((r) => !r.auth);
  const withIds = rows.filter((r) => r.ids.some((id) => id !== "(handler not found)"));
  const noTenant = rows.filter((r) => !r.tenantMention);

  const md = [];
  md.push("# Tenant route audit (generated)");
  md.push("");
  md.push("Run `npm run audit:routes` in `backend/` to rebuild. Phase 4 of");
  md.push("`plan-tenant-isolation.md`. Surfaces that are not HTTP routes are in");
  md.push("`docs/tenant-surfaces.md`.");
  md.push("");
  md.push(`Across ${mountList.length} mounted routers: **${rows.length} handlers**.`);
  md.push("");
  md.push("| Fact | Count |");
  md.push("|---|---|");
  md.push(`| Routes without \`authenticateToken\` | ${publicRoutes.length} |`);
  md.push(`| Routes that read an id from params, query or body | ${withIds.length} |`);
  md.push(`| Handlers with no mention of \`restaurant_id\`/\`restaurantId\` | ${noTenant.length} |`);
  md.push("");
  md.push("A handler with no mention of the tenant id is not automatically wrong: it may");
  md.push("call a helper that scopes, or work only on the signed-in user. It is the first");
  md.push("list to read in Phase 4 and the first to test in Stage B.");
  md.push("");
  md.push("## Routes without authentication");
  md.push("");
  md.push("| Method | Path | Handler | Tenant source |");
  md.push("|---|---|---|---|");
  for (const r of publicRoutes) {
    md.push(`| ${r.method} | \`${r.mount}\` | ${r.handler || "(inline)"} | ${r.ids.join(", ") || "none"} |`);
  }
  md.push("");
  md.push("## Handlers with no tenant id");
  md.push("");
  md.push("| Method | Path | Roles | Handler | Input ids |");
  md.push("|---|---|---|---|---|");
  for (const r of noTenant) {
    md.push(
      `| ${r.method} | \`${r.mount}\` | ${r.roles.join(", ") || "any signed-in"} | ${r.handler || "(inline)"} \`${r.handlerFile}:${r.handlerLine}\` | ${r.ids.join(", ") || "none"} |`
    );
  }
  md.push("");
  md.push("## Every route");
  md.push("");
  md.push("| # | Method | Path | Auth | Roles | Input ids | Handler | Tenant id |");
  md.push("|---|---|---|---|---|---|---|---|");
  rows.forEach((r, i) => {
    md.push(
      `| ${i + 1} | ${r.method} | \`${r.mount}\` | ${r.auth ? "token" : "**public**"} | ${r.roles.join(", ") || "any signed-in"} | ${r.ids.join(", ") || "—"} | ${r.handler || "(inline)"} | ${r.tenantMention ? "yes" : "**no**"} |`
    );
  });
  md.push("");
  if (unmounted.length) {
    md.push("## Route files not mounted in app.js");
    md.push("");
    for (const f of unmounted) md.push(`- \`${f}\``);
    md.push("");
  }
  fs.writeFileSync(OUT, md.join("\n"));
  console.log(`routes ${rows.length}, public ${publicRoutes.length}, no-tenant ${noTenant.length}`);
  console.log(`wrote ${path.relative(path.join(ROOT, ".."), OUT)}`);
}

if (require.main === module) {
  run();
}

module.exports = { mounts, parseRoutes, collectRoutes };
