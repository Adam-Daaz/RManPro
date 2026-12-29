(function () {
  "use strict";
  const form = document.getElementById("signupForm");
  const status = document.getElementById("status");
  if (!form) return;
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const fd = new FormData(form);
    const body = {
      name: fd.get("name"),
      adminName: fd.get("adminName"),
      adminPhone: fd.get("adminPhone"),
      adminEmail: fd.get("adminEmail") || null,
      tablesCount: fd.get("tablesCount") || 5,
      taxRate: fd.get("taxRate") || 0.15,
      adminPassword: fd.get("adminPassword"),
    };
    status.textContent = "Creating...";
    try {
      const res = await fetch("/api/tenants/signup", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error?.message || "signup failed");
      status.textContent = data.verification_required
        ? "Account created. Check your email to verify it, then sign in."
        : "Account created: " + data.restaurant_id;
    } catch (err) {
      status.textContent = err.message;
    }
  });
})();
