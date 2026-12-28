"use strict";

document.addEventListener("click", function (e) {
  var o = e.target.closest && e.target.closest("[data-open-modal]");
  if (o) {
    var m = document.getElementById(o.getAttribute("data-open-modal"));
    if (m) m.classList.remove("hidden");
  }
  var c = e.target.closest && e.target.closest("[data-close-modal]");
  if (c) {
    var m2 = document.getElementById(c.getAttribute("data-close-modal"));
    if (m2) m2.classList.add("hidden");
  }
  if (e.target.classList && e.target.classList.contains("modal")) {
    e.target.classList.add("hidden");
  }
});

document.addEventListener("keydown", function (e) {
  if (e.key === "Escape") {
    document.querySelectorAll(".modal:not(.hidden)").forEach(function (m) {
      m.classList.add("hidden");
    });
  }
});
