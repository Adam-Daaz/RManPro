"use strict";

const form = document.getElementById("loginForm");
const msg = document.getElementById("msg");
const verifyHelp = document.getElementById("verifyHelp");
const resendVerifyBtn = document.getElementById("resendVerifyBtn");
const verifyHelpStatus = document.getElementById("verifyHelpStatus");

// The version lives in backend/package.json and is read from /api/version.
async function loadVersion() {
  try {
    const res = await fetch("/api/version");
    if (!res.ok) return;
    const data = await res.json();
    const el = document.getElementById("appVersion");
    if (el && data.version) el.textContent = `v${data.version}`;
  } catch (err) {
    /* the login form still works without the version label */
  }
}
loadVersion();


// Where each role lands after a successful login.
const HOME_BY_ROLE = {
  admin: "/dashboard.html",
  manager: "/dashboard.html",
  cashier: "/pos.html",
  waiter: "/pos.html",
  chef: "/kds.html",
  driver: "/driver.html",
};

form.addEventListener("submit", async (e) => {
  e.preventDefault();
  const submitBtn = document.getElementById("loginSubmitBtn");
  if (submitBtn) submitBtn.disabled = true;
  const formData = new FormData(form);
  const obj = Object.fromEntries(formData.entries());
  msg.textContent = "";
  msg.className = "";
  try {
    const res = await fetch("/api/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(obj),
    });
    const data = await res.json();
    if (res.status === 409 && data.error?.code === "restaurant_required") {
      const select = document.getElementById("restaurant_id");
      const field = document.getElementById("restaurantField");
      if (select && field) {
        select.innerHTML = "";
        (data.error.restaurants || []).forEach((r) => {
          const opt = document.createElement("option");
          opt.value = r.id;
          opt.textContent = r.name || r.id;
          select.appendChild(opt);
        });
        field.hidden = false;
        if (submitBtn) submitBtn.disabled = false;
        msg.className = "error";
        msg.textContent = data.error?.message || t("login_failed");
      }
      return;
    }
    if (res.ok) {
      localStorage.setItem("access_token", data.access_token);
      localStorage.setItem("refresh_token", data.refresh_token);
      localStorage.setItem("user", JSON.stringify(data.user || {}));
      if (data.user && data.user.restaurant && data.user.restaurant.currency && window.RManI18n && window.RManI18n.setCurrency) {
        window.RManI18n.setCurrency(data.user.restaurant.currency);
      }
      // The saved per-user theme wins over the device default.
      if (data.user && (data.user.theme === "light" || data.user.theme === "dark")) {
        localStorage.setItem("rman-theme", data.user.theme);
      }
      const role = data.user?.role;
      window.location.href = HOME_BY_ROLE[role] || "/pos.html";
    } else {
      if (submitBtn) submitBtn.disabled = false;
      msg.className = "error";
      msg.textContent = data.error?.message || t("login_failed");
      if (data.error?.code === "email_verification_required") {
        msg.textContent = t("verify_required_msg");
        if (verifyHelp) verifyHelp.hidden = false;
      }
    }
  } catch (err) {
    if (submitBtn) submitBtn.disabled = false;
    msg.className = "error";
    msg.textContent = t("conn_error");
    console.error(err);
  }
});

// Esc closes the verification help panel.
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && verifyHelp && !verifyHelp.hidden) {
    verifyHelp.hidden = true;
  }
});

// A locked admin can request a new verification mail without leaving the page.
if (resendVerifyBtn) {
  resendVerifyBtn.addEventListener("click", async () => {
    const phone = (document.getElementById("phone")?.value || "").trim();
    if (!phone) {
      if (verifyHelpStatus) verifyHelpStatus.textContent = t("verify_phone_required");
      return;
    }
    if (verifyHelpStatus) verifyHelpStatus.textContent = t("verify_resend_sending");
    try {
      const res = await fetch("/api/tenants/resend-verification", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ phone }),
      });
      if (!res.ok) throw new Error("request failed");
      if (verifyHelpStatus) verifyHelpStatus.textContent = t("verify_resend_sent");
    } catch (err) {
      if (verifyHelpStatus) verifyHelpStatus.textContent = t("verify_resend_failed");
    }
  });
}
