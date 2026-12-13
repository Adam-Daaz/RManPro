"use strict";

/*
 * Demo shortcuts on the login page.
 * The server says whether this copy is a demo; a production login shows none.
 * Buttons are built here, not in the markup, so a non-demo page has no dead
 * controls.
 */
(function () {
  const form = document.getElementById("loginForm");
  const box = document.getElementById("demoShortcuts");
  if (!form || !box) return;

  const accounts = [
    { roleKey: "demo_admin", phone: "0501111111", password: "Admin@1234" },
    { roleKey: "demo_cashier", phone: "0503333333", password: "123456" },
    { roleKey: "demo_chef", phone: "0506666666", password: "123456" },
  ];

  function signIn(account) {
    document.getElementById("phone").value = account.phone;
    document.getElementById("password").value = account.password;
    if (typeof form.requestSubmit === "function") {
      form.requestSubmit();
    } else {
      form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    }
  }

  fetch("/api/demo/status")
    .then((res) => (res.ok ? res.json() : null))
    .then((data) => {
      if (!data || !data.demo_mode) return;
      accounts.forEach((account) => {
        const button = document.createElement("button");
        button.type = "button";
        button.className = "btn btn-secondary";
        button.style.marginInlineEnd = "0.4rem";
        button.textContent = t(account.roleKey);
        button.addEventListener("click", () => signIn(account));
        box.appendChild(button);
      });
      box.hidden = false;
    })
    .catch(() => {});
})();
