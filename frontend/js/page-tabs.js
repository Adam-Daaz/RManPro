"use strict";

function initPageTabs() {
  var tabs = Array.from(document.querySelectorAll(".page-tabs .ui-tab"));
  if (!tabs.length) return;
  var panels = Array.from(document.querySelectorAll("[data-tab]"));

  function activate(index) {
    tabs.forEach(function (t) {
      var on = t.getAttribute("data-tab-index") === String(index);
      t.setAttribute("aria-selected", on ? "true" : "false");
      t.classList.toggle("active", on);
    });
    panels.forEach(function (p) {
      var on = p.getAttribute("data-tab") === String(index);
      p.hidden = !on;
    });
  }

  tabs.forEach(function (t) {
    t.addEventListener("click", function () {
      activate(t.getAttribute("data-tab-index"));
    });
  });

  var initial = tabs.length ? tabs[0].getAttribute("data-tab-index") : "0";
  activate(initial);
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", initPageTabs);
} else {
  initPageTabs();
}
