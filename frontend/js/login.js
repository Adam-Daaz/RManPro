"use strict";

const form = document.getElementById("loginForm");
const msg = document.getElementById("msg");

function t(key, params) {
  return window.RManI18n && window.RManI18n.t ? window.RManI18n.t(key, params) : key;
}

const langToggle = document.getElementById("langToggle");
if (langToggle) {
  langToggle.addEventListener("click", () => {
    if (window.RManI18n && window.RManI18n.toggleLanguage) window.RManI18n.toggleLanguage();
  });
}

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
