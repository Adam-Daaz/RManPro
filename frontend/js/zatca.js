"use strict";

const UI = window.AdminUI;

async function loadStatus() {
  const result = await UI.api("GET", "/api/invoices/zatca/status");
  if (!result.ok) return UI.showMsg("msg", result.error, true);
  const status = result.data || {};
  UI.text("stEnv", status.environment || "—");
  UI.text("stMode", status.mode || "—");
  UI.text("stConfigured", status.configured ? t("zatca_yes") : t("zatca_no"));
  UI.text(
    "stExpires",
    status.credential && status.credential.expires_at
      ? String(status.credential.expires_at).slice(0, 10)
      : "—"
  );
  UI.text("stLive", status.live_ready ? t("zatca_yes") : t("zatca_no"));
}

document.getElementById("csrForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  const data = Object.fromEntries(new FormData(event.target).entries());
  const result = await UI.api("POST", "/api/invoices/zatca/csr", {
    commonName: data.commonName || undefined,
    organizationIdentifier: data.organizationIdentifier || undefined,
  });
  if (!result.ok) return UI.showMsg("msg", result.error, true);

  const csr = result.data.csr || "";
  const output = document.getElementById("csrOutput");
  output.style.display = "block";
  output.textContent = `${csr}\n\n${result.data.privateKey || ""}`;
  document.getElementById("keyWarning").style.display = "block";

  // Pre-fill the onboarding step so the operator does not copy by hand.
  const textarea = document.querySelector('#onboardForm textarea[name="csr"]');
  if (textarea) textarea.value = csr;
  UI.showMsg("msg", t("zatca_csr_ready"));
});

document.getElementById("onboardForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  const data = Object.fromEntries(new FormData(event.target).entries());
  const result = await UI.api("POST", "/api/invoices/zatca/onboard", {
    otp: data.otp,
    csr: data.csr,
  });
  if (!result.ok) return UI.showMsg("msg", result.error, true);
  UI.text("onboardResult", (result.data && result.data.note) || "");
  UI.showMsg("msg", t("zatca_onboarded"));
  loadStatus();
});

document.getElementById("csidForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  const data = Object.fromEntries(new FormData(event.target).entries());
  const result = await UI.api("POST", "/api/invoices/zatca/onboard", {
    csid: data.csid,
    certificate: data.certificate || undefined,
  });
  if (!result.ok) return UI.showMsg("msg", result.error, true);
  UI.showMsg("msg", t("zatca_stored"));
  event.target.reset();
  loadStatus();
});

document.getElementById("productionForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  const data = Object.fromEntries(new FormData(event.target).entries());
  const result = await UI.api("POST", "/api/invoices/zatca/onboard/production", {
    compliance_request_id: data.compliance_request_id || undefined,
  });
  if (!result.ok) return UI.showMsg("msg", result.error, true);
  UI.text("productionResult", (result.data && result.data.note) || "");
  UI.showMsg("msg", t("zatca_production_done"));
  loadStatus();
});

if (!UI.currentUser()) {
  window.location.href = "/login.html";
} else {
  loadStatus();
}

if (window.RManI18n && window.RManI18n.onChange) {
  window.RManI18n.onChange(loadStatus);
}
