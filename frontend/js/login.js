"use strict";

const form = document.getElementById("loginForm");
const msg = document.getElementById("msg");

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
      msg.className = "error";
      msg.textContent = data.error?.message || t("login_failed");
    }
  } catch (err) {
    msg.className = "error";
    msg.textContent = t("conn_error");
    console.error(err);
  }
});
