"use strict";

const UI = window.AdminUI;

let lastQuery = "";

function queryFromForm() {
  const form = document.getElementById("filterForm");
  const data = Object.fromEntries(new FormData(form).entries());
  const params = new URLSearchParams();
  for (const key of ["action", "entity_type", "entity_id", "actor_id", "actor_role", "search", "from", "to", "limit"]) {
    if (data[key]) params.set(key, data[key]);
  }
  return params.toString();
}

function formatDateTime(value) {
  if (window.RManUI && window.RManUI.formatDateTime) return window.RManUI.formatDateTime(value);
  return String(value || "").slice(0, 16).replace("T", " ");
}

function render(entries) {
  const body = document.getElementById("auditBody");
  if (!body) return;
  body.innerHTML = entries.length
    ? entries
        .map(
          (entry) => `<tr>
            <td data-label="${escapeHtml(t("date"))}">${escapeHtml(formatDateTime(entry.created_at))}</td>
            <td data-label="${escapeHtml(t("audit_actor"))}">${escapeHtml(entry.actor_name || entry.actor_role || "—")}</td>
            <td data-label="${escapeHtml(t("audit_action"))}"><code>${escapeHtml(entry.action)}</code></td>
            <td data-label="${escapeHtml(t("audit_entity"))}">${escapeHtml(entry.entity_type || "")}<br><code>${escapeHtml(entry.entity_id || "")}</code></td>
            <td data-label="${escapeHtml(t("audit_details"))}"><code>${escapeHtml(entry.details ? JSON.stringify(entry.details) : "")}</code></td>
          </tr>`
        )
        .join("")
    : `<tr><td colspan="5" class="empty">${escapeHtml(t("no_data"))}</td></tr>`;
}

async function loadAudit() {
  lastQuery = queryFromForm();
  const result = await UI.api("GET", `/api/audit?${lastQuery}`);
  if (!result.ok) return UI.showMsg("msg", result.error, true);
  render(result.data.entries || []);
}

document.getElementById("filterForm").addEventListener("submit", (event) => {
  event.preventDefault();
  loadAudit();
});

document.getElementById("clearBtn").addEventListener("click", () => {
  const form = document.getElementById("filterForm");
  for (const el of form.elements) {
    if (el.name === "limit") el.value = "100";
    else if (el.type !== "submit" && el.type !== "button") el.value = "";
  }
  loadAudit();
});

document.getElementById("exportBtn").addEventListener("click", async () => {
  const params = new URLSearchParams(lastQuery || queryFromForm());
  params.set("format", "csv");
  try {
    const res = await fetch(`/api/audit?${params.toString()}`, { headers: UI.authHeaders() });
    if (UI.handleUnauthorized(res)) return;
    if (!res.ok) {
      const text = res.status === 429 ? UI.rateLimitError(res) : t("audit_export_fail");
      return UI.showMsg("msg", text, true);
    }
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = "audit-export.csv";
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
  } catch (err) {
    UI.showMsg("msg", err.message, true);
  }
});

if (!UI.currentUser()) {
  window.location.href = "/login.html";
} else {
  loadAudit();
}

if (window.RManI18n && window.RManI18n.onChange) {
  window.RManI18n.onChange(loadAudit);
}
