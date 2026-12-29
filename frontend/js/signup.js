(function () {
  "use strict";
  const form = document.getElementById("signupForm");
  const status = document.getElementById("status");
  const verifyPanel = document.getElementById("verifyPanel");
  const verifyStatus = document.getElementById("verifyStatus");
  const resendForm = document.getElementById("resendForm");
  const resendStatus = document.getElementById("resendStatus");
  if (!form) return;

  function showResend() {
    if (resendForm) resendForm.hidden = false;
  }

  // The verification link is /signup.html?verify=TOKEN. The token is sent to
  // the API; the page never needs the token again after it is accepted.
  async function verifyFromLink() {
    const token = new URLSearchParams(window.location.search).get("verify");
    if (!token) return;
    if (verifyPanel) verifyPanel.hidden = false;
    form.hidden = true;
    if (verifyStatus) verifyStatus.textContent = "Verifying your email...";
    try {
      const res = await fetch("/api/tenants/verify-email", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data?.error?.message || "verification failed");
      if (verifyStatus) verifyStatus.textContent = "Email verified. You can sign in now.";
    } catch (err) {
      if (verifyStatus) {
        verifyStatus.textContent =
          "This verification link is invalid or expired. Request a new email below.";
      }
      showResend();
    }
  }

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
      if (data.verification_required) {
        status.textContent =
          "Account created. Check your email to verify it, then sign in. If the email does not arrive, check the spam folder or resend it below.";
        showResend();
      } else {
        status.textContent = "Account created. You can sign in now.";
      }
    } catch (err) {
      status.textContent = err.message;
    }
  });

  if (resendForm) {
    resendForm.addEventListener("submit", async (e) => {
      e.preventDefault();
      const phone = new FormData(resendForm).get("phone");
      if (resendStatus) resendStatus.textContent = "Sending...";
      try {
        const res = await fetch("/api/tenants/resend-verification", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ phone }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data?.error?.message || "request failed");
        if (resendStatus) {
          resendStatus.textContent =
            "If this phone has an unverified account, a new verification email is on its way.";
        }
      } catch (err) {
        if (resendStatus) resendStatus.textContent = err.message;
      }
    });
  }

  verifyFromLink();
})();
