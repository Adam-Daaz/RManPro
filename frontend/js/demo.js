"use strict";

const UI = window.AdminUI;

const CONFIRM_WORD = "WIPE";
let demoMode = false;

async function loadStatus() {
  const result = await UI.api("GET", "/api/demo/status");
  demoMode = !!(result.ok && result.data.demo_mode);
  const banner = document.getElementById("demoBanner");
  if (banner) banner.hidden = !demoMode;
  const button = document.getElementById("wipeBtn");
  if (button) button.disabled = !demoMode;
  if (!demoMode) {
    UI.showMsg("msg", t("demo_disabled"), true);
  }
}

// One click picks everything; the typed confirmation still stands between the
// click and the wipe.
document.getElementById("resetAllBtn").addEventListener("click", () => {
  document.querySelectorAll('#wipeForm input[name="scope"]').forEach((input) => {
    input.checked = true;
  });
  document.getElementById("resetStock").checked = true;
  const hint = document.getElementById("resetAllHint");
  if (hint) hint.style.display = "block";
  const confirmInput = document.getElementById("wipeConfirm");
  if (confirmInput) confirmInput.focus();
});

document.getElementById("wipeForm").addEventListener("submit", async (event) => {
  event.preventDefault();

  const form = event.target;
  const scopes = Array.from(form.querySelectorAll('input[name="scope"]:checked')).map(
    (input) => input.value
  );
  const resetStock = document.getElementById("resetStock").checked;
  const typed = (document.getElementById("wipeConfirm").value || "").trim();

  if (!demoMode) return UI.showMsg("msg", t("demo_disabled"), true);
  if (scopes.length === 0 && !resetStock) {
    return UI.showMsg("msg", t("demo_pick_one"), true);
  }
  if (typed !== CONFIRM_WORD) {
    return UI.showMsg("msg", t("demo_confirm_wrong"), true);
  }
  if (!confirm(t("demo_confirm_ask"))) return;

  const button = document.getElementById("wipeBtn");
  button.disabled = true;
  const result = await UI.api("POST", "/api/demo/wipe", {
    scopes,
    reset_stock: resetStock,
  });
  button.disabled = false;

  if (!result.ok) return UI.showMsg("msg", result.error, true);
  form.reset();
  UI.showMsg("msg", t("demo_wiped"));
});

if (!UI.currentUser()) {
  window.location.href = "/login.html";
} else {
  loadStatus();
}
