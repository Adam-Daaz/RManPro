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
  let quote = null;
  for (let i = openIndex; i < text.length; i++) {
    const c = text[i];
    if (quote) {
      if (c === quote && text[i - 1] !== "\\") quote = null;
      continue;
    }
    if (c === "\"" || c === "'" || c === "`") {
      quote = c;
      continue;
    }
    if (c === "(") depth++;
    else if (c === ")") {
      depth--;
      if (depth === 0) return text.slice(openIndex + 1, i);
    }
  }
  return text.slice(openIndex + 1);
}

// Split router.get("/x", mw, handler) arguments on top-level commas only.
function splitTopLevel(text) {
  const parts = [];
  let cur = "";
  let depth = 0;
  let quote = null;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quote) {
      cur += c;
      if (c === quote && text[i - 1] !== "\\") quote = null;
      continue;
    }
    if (c === "\"" || c === "'" || c === "`") {
      quote = c;
      cur += c;
      continue;
    }
    if (c === "(" || c === "[" || c === "{") depth++;
    else if (c === ")" || c === "]" || c === "}") depth--;
    if (c === "," && depth === 0) {
      parts.push(cur.trim());
      cur = "";
      continue;
    }
    cur += c;
  }
  if (cur.trim()) parts.push(cur.trim());
  return parts;
}

function lineAt(text, index) {
  return text.slice(0, index).split("\n").length;
}

const AUTH_MARKERS = [
  ["authenticatePlatformOperator", "platform_operator"],
  ["authenticatePlatformSetup", "platform_setup"],
  ["authenticateMetrics", "metrics_secret"],
  ["authenticateToken", "token"],
];

function authTypeOf(args, usesRouterAuth) {
  for (const [marker, type] of AUTH_MARKERS) {
    if (new RegExp(`\\b${marker}\\b`).test(args)) return type;
  }
  if (/authenticatePlatformOperator|authenticatePlatformSetup|authenticateMetrics/.test(args)) {
    return "platform_operator";
  }
  if (usesRouterAuth) return "token";
  return "public";
}

// Map handler names imported from controllers to their controller file, so two
// controllers with a function called `login` do not overwrite each other.
function controllerRequires(text) {
  const map = new Map();
  for (const m of text.matchAll(
    /const\s*\{([\s\S]*?)\}\s*=\s*require\(\s*["'](\.\.\/controllers\/[^"']+)["']\s*\)/g
  )) {
    const file = m[2].replace("../controllers/", "src/controllers/") + ".js";
    for (const raw of m[1].split(",")) {
      const name = raw.trim().split(":")[0].trim();
      if (/^[A-Za-z_$][\w$]*$/.test(name)) map.set(name, file);
    }
  }
  return map;
}

function parseRoutes(file) {
  const text = read(file);
  const routes = [];

  // Middleware is often kept in a constant, for example
  // `const guard = [authenticateToken, authorizeRoles("admin", "manager")]`.
  // Expand those names for auth/roles checks, but keep the original args for
  // handler discovery.
  const consts = new Map();
  for (const m of text.matchAll(
    /const\s+([A-Za-z0-9_$]+)\s*=\s*(authorizeRoles\([^;]*?\)|\[[^\]]*\]|authenticateToken|authenticatePlatformOperator|authenticatePlatformSetup|authenticateMetrics)/g
  )) {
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
  const requires = controllerRequires(text);

  for (const m of text.matchAll(/router\.(get|post|put|patch|delete)\s*\(/g)) {
    const args = balanced(text, m.index + m[0].length - 1);
    const expanded = expand(args);
    const parts = splitTopLevel(args);
    const pathMatch = (parts[0] || "").match(/^["'`]([^"'`]+)["'`]/);
    if (!pathMatch) continue;

    const last = parts.length > 1 ? parts[parts.length - 1] : "";
    let handler = "";
    let inlineBody = "";
    const inlineFn = /=>|function\s*\(/.test(last);
    if (inlineFn) {
      const arrowAt = last.indexOf("=>");
      const bodyPart = arrowAt >= 0 ? last.slice(arrowAt + 2) : last;
      const call = bodyPart.match(/(?:await\s+)?([A-Za-z_$][\w$]*)\s*\(\s*req\s*,\s*res\s*\)/);
      const onlyCall =
        call &&
        !/res\.\w+\s*\(/.test(bodyPart.replace(call[0], "")) &&
        !/\b(SELECT|INSERT|UPDATE|DELETE)\b/i.test(bodyPart);
      if (onlyCall) {
        handler = call[1];
      } else {
        handler = "(inline)";
        inlineBody = last;
      }
    } else if (/^[A-Za-z_$][\w$]*$/.test(last)) {
      handler = last;
    } else if (last) {
      handler = "(inline)";
      inlineBody = last;
    }

    const rolesMatch = expanded.match(/authorizeRoles\(\s*([^)]*)\)/);
    const validateMatch = expanded.match(/validate\(\s*([^),]+)/);
    const routeLine = lineAt(text, m.index);
    routes.push({
      method: m[1].toUpperCase(),
      path: pathMatch[1],
      authType: authTypeOf(expanded, usesRouterAuth),
      auth: authTypeOf(expanded, usesRouterAuth) !== "public",
      roles: rolesMatch
        ? rolesMatch[1]
            .split(",")
            .map((r) => r.trim().replace(/["']/g, ""))
            .filter(Boolean)
        : [],
      validate: validateMatch ? validateMatch[1].trim() : "",
      handler,
      inlineBody,
      routeLine,
      handlerFile: requires.get(handler) || "",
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
        index.set(`${rel}:${m[1]}`, current);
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
      let fn = null;
      if (route.handler && route.handler !== "(inline)") {
        const expectedFile = route.handlerFile || "";
        if (expectedFile && index.has(`${expectedFile}:${route.handler}`)) {
          fn = index.get(`${expectedFile}:${route.handler}`);
        } else {
          // Fallback: look up by name when the route file imports the handler
          // from a helper module, not directly from src/controllers.
          for (const value of index.values()) {
            if (value.name === route.handler) {
              fn = value;
              break;
            }
          }
        }
      }
      const body = fn ? fn.lines.join("\n") : route.inlineBody;
      const ids = body ? idsFromBody(body) : [];
      const tenantMention = /restaurant_id|restaurantId/.test(body || "");
      rows.push({
        ...route,
        mount: `${mount.prefix}${route.path === "/" ? "" : route.path}`,
        file: `src/routes/${mount.module}.js`,
        handlerFile: fn ? fn.file : route.handlerFile || `src/routes/${mount.module}.js`,
        handlerLine: fn ? fn.line : route.handler === "(inline)" ? route.routeLine : 0,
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

function buildReport() {
  const { rows, mountList, unmounted } = collectRoutes();
  const publicRoutes = rows.filter((r) => r.authType === "public");
  const withIds = rows.filter((r) => r.ids.length > 0);
  const noTenant = rows.filter((r) => !r.tenantMention);

  const md = [];
  md.push("# Tenant route audit (generated)");
  md.push("");
  md.push("Run `npm run audit:routes` in `backend/` to rebuild. Surfaces that are");
  md.push("not HTTP routes are in `docs/tenant-surfaces.md`.");
  md.push("");
  md.push(`Across ${mountList.length} mounted routers: **${rows.length} handlers**.`);
  md.push("");
  md.push("Auth types: `token` = restaurant staff JWT, `platform_operator` = platform");
  md.push("operator token, `platform_setup` = short-lived MFA setup token,");
  md.push("`metrics_secret` = metrics secret header or platform operator, `public` =");
  md.push("no auth middleware.");
  md.push("");
  md.push("| Fact | Count |");
  md.push("|---|---|");
  md.push(`| Routes without authentication | ${publicRoutes.length} |`);
  md.push(`| Routes that read an id from params, query or body | ${withIds.length} |`);
  md.push(`| Handlers with no mention of \`restaurant_id\`/\`restaurantId\` | ${noTenant.length} |`);
  md.push("");
  md.push("A handler with no mention of the tenant id is not automatically wrong: it may");
  md.push("call a helper that scopes, or work only on the signed-in user.");
  md.push("");
  md.push("## Routes without authentication");
  md.push("");
  md.push("| Method | Path | Handler | Tenant source |");
  md.push("|---|---|---|---|");
  for (const r of publicRoutes) {
    md.push(`| ${r.method} | \`${r.mount}\` | ${r.handler} | ${r.ids.join(", ") || "none"} |`);
  }
  md.push("");
  md.push("## Handlers with no tenant id");
  md.push("");
  md.push("| Method | Path | Auth | Roles | Handler | Input ids |");
  md.push("|---|---|---|---|---|---|");
  for (const r of noTenant) {
    md.push(
      `| ${r.method} | \`${r.mount}\` | ${r.authType} | ${r.roles.join(", ") || "any signed-in"} | ${r.handler} \`${r.handlerFile}:${r.handlerLine}\` | ${r.ids.join(", ") || "none"} |`
    );
  }
  md.push("");
  md.push("## Every route");
  md.push("");
  md.push("| # | Method | Path | Auth | Roles | Input ids | Handler | Tenant id |");
  md.push("|---|---|---|---|---|---|---|---|");
  rows.forEach((r, i) => {
    md.push(
      `| ${i + 1} | ${r.method} | \`${r.mount}\` | ${r.authType === "public" ? "**public**" : r.authType} | ${r.roles.join(", ") || "any signed-in"} | ${r.ids.join(", ") || "—"} | ${r.handler} \`${r.handlerFile}:${r.handlerLine}\` | ${r.tenantMention ? "yes" : "**no**"} |`
    );
  });
  md.push("");
  if (unmounted.length) {
    md.push("## Route files not mounted in app.js");
    md.push("");
    for (const f of unmounted) md.push(`- \`${f}\``);
    md.push("");
  }
  return md.join("\n");
}

function run() {
  const { rows } = collectRoutes();
  const md = buildReport();
  fs.writeFileSync(OUT, md);
  console.log(
    `routes ${rows.length}, public ${rows.filter((r) => r.authType === "public").length}, no-tenant ${
      rows.filter((r) => !r.tenantMention).length
    }`
  );
  console.log(`wrote ${path.relative(path.join(ROOT, ".."), OUT)}`);
}

if (require.main === module) {
  run();
}

module.exports = { mounts, parseRoutes, collectRoutes, buildReport };
