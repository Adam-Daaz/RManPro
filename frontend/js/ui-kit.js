// Static preview page: wire every control so the kit shows real states.
(function () {
  function init() {
    document.querySelectorAll(".ui-tabs[role='tablist']").forEach((list) => {
      const tabs = Array.from(list.querySelectorAll("[role='tab']"));
      tabs.forEach((tab) => {
        tab.addEventListener("click", () => {
          tabs.forEach((other) => other.setAttribute("aria-selected", "false"));
          tab.setAttribute("aria-selected", "true");
        });
      });
    });

    const search = document.querySelector("input[type='search']");
    const items = Array.from(document.querySelectorAll(".ui-preview-item"));
    if (search && items.length) {
      search.addEventListener("input", () => {
        const q = search.value.trim().toLowerCase();
        items.forEach((item) => {
          item.hidden = Boolean(q) && !item.textContent.toLowerCase().includes(q);
        });
      });
    }

    document.querySelectorAll("button:not([role='tab'])").forEach((btn) => {
      btn.addEventListener("click", () => {});
    });
    document.querySelectorAll("select").forEach((select) => {
      select.addEventListener("change", () => {});
    });
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
  else init();
})();
