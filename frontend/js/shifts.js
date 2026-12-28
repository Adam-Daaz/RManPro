"use strict";

// Shift page: the drawer in front of the cashier, and the Z figures a manager
// checks before the money leaves the till.
//
// All figures come from the API; the page never adds money itself. The only
// sum here is the live difference, so the person counting sees the gap before
// they confirm the close.

const REASONS = {
  paid_out: ["supplies", "maintenance", "transport", "staff_advance", "other"],
  cash_drop: ["mid_shift", "safe_deposit"],
};

// Written out, not built from the code: the i18n check reads literal keys.
const REASON_KEYS = {
  supplies: "shift_reason_supplies",
  maintenance: "shift_reason_maintenance",
  transport: "shift_reason_transport",
  staff_advance: "shift_reason_staff_advance",
  other: "shift_reason_other",
  mid_shift: "shift_reason_mid_shift",
  safe_deposit: "shift_reason_safe_deposit",
};

let drawer = null;
let currentShift = null;
let checklistRuns = [];
// True when the server hid the expected cash (blind count for a cashier).
let blindMode = false;

function t(key, vars) {
  return window.RManI18n.t(key, vars);
}

function token() {
  return localStorage.getItem("access_token");
}

function authHeaders(extra) {
  return Object.assign({ Authorization: "Bearer " + token() }, extra || {});
}

function money(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return "0.00";
  if (window.RManI18n && typeof window.RManI18n.formatMoney === "function") {
    return window.RManI18n.formatMoney(n);
  }
  return n.toFixed(2);
}

function when(value) {
  if (!value) return "—";
  return String(value).slice(0, 16).replace("T", " ");
}

function showMsg(text, kind) {
  const el = document.getElementById("msg");
  if (!el) return;
  el.textContent = text;
  el.className = "msg show" + (kind ? " " + kind : "");
  window.clearTimeout(showMsg.timer);
  showMsg.timer = window.setTimeout(() => {
    el.className = "msg";
    el.textContent = "";
  }, 6000);
}

async function api(method, path, body) {
  const res = await fetch(path, {
    method,
    headers: authHeaders(body ? { "Content-Type": "application/json" } : undefined),
    body: body ? JSON.stringify(body) : undefined,
  });
  if (res.status === 401) {
    localStorage.removeItem("access_token");
    location.href = "/login.html";
    throw new Error("unauthorized");
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error((data.error && data.error.message) || "HTTP " + res.status);
    err.code = data.error && data.error.code;
    err.missing = (data.error && data.error.missing_items) || [];
    throw err;
  }
  return data;
}

// One checklist panel per run: the opening list and the closing list. The tick
// saves at once, so a half-filled list is already on the server.
function renderChecklists() {
  const wrap = document.getElementById("checklistRuns");
  if (!wrap) return;
  wrap.innerHTML = "";
  if (checklistRuns.length === 0) {
    const empty = document.createElement("p");
    empty.className = "muted";
    empty.textContent = t("checklist_no_items");
    wrap.appendChild(empty);
    return;
  }
  checklistRuns.forEach((run) => {
    const box = document.createElement("div");
    box.className = "checklist-block";
    box.dataset.runId = run.id;

    const title = document.createElement("h4");
    const name = document.createElement("span");
    name.textContent = t(run.kind === "opening" ? "checklist_kind_opening" : "checklist_kind_closing");
    const status = document.createElement("span");
    status.className = "run-status" + (run.status === "complete" ? " complete" : "");
    status.textContent = t(
      run.status === "complete" ? "checklist_status_complete" : "checklist_status_open"
    );
    title.append(name, status);
    box.appendChild(title);

    run.items.forEach((item) => {
      const line = document.createElement("div");
      line.className = "checklist-line";
      line.dataset.itemId = item.id;

      const label = document.createElement("label");
      const cb = document.createElement("input");
      cb.type = "checkbox";
      cb.checked = Boolean(item.is_checked);
      cb.className = "c-check";
      const text = document.createElement("span");
      text.textContent = item.label;
      label.append(cb, text);
      if (item.is_mandatory) {
        const req = document.createElement("span");
        req.className = "req";
        req.textContent = "*";
        req.title = t("checklist_mandatory");
        label.appendChild(req);
      }

      const remarks = document.createElement("input");
      remarks.type = "text";
      remarks.maxLength = 300;
      remarks.className = "c-remarks";
      remarks.value = item.remarks || "";
      remarks.placeholder = t("shift_notes");
      remarks.setAttribute("aria-label", t("shift_notes"));

      line.append(label, remarks);
      box.appendChild(line);
    });

    wrap.appendChild(box);
  });
}

async function loadChecklists(shiftId) {
  if (!shiftId) {
    checklistRuns = [];
    renderChecklists();
    return;
  }
  const data = await api("GET", "/api/checklists/shift/" + shiftId);
  checklistRuns = data.runs || [];
  renderChecklists();
}

async function saveChecklistLine(line) {
  const runId = line.closest(".checklist-block").dataset.runId;
  const itemId = line.dataset.itemId;
  const isChecked = line.querySelector(".c-check").checked;
  const remarks = line.querySelector(".c-remarks").value.trim();
  try {
    await api("PATCH", "/api/checklists/runs/" + runId + "/items/" + itemId, {
      is_checked: isChecked,
      remarks: remarks || null,
    });
    await loadChecklists(currentShift && currentShift.id);
  } catch (err) {
    if (err.message !== "unauthorized") showMsg(err.message, "error");
  }
}

function stat(labelKey, value, cls) {
  const box = document.createElement("div");
  box.className = "stat";
  const label = document.createElement("div");
  label.className = "label";
  label.textContent = t(labelKey);
  const val = document.createElement("div");
  val.className = "value" + (cls ? " " + cls : "");
  val.textContent = value;
  box.append(label, val);
  return box;
}

function renderShift() {
  const closedBox = document.getElementById("noShift");
  const openBox = document.getElementById("openShift");
  const hasShift = Boolean(currentShift);
  closedBox.style.display = hasShift ? "none" : "block";
  openBox.style.display = hasShift ? "block" : "none";
  if (!hasShift) return;

  const info = document.getElementById("shiftInfo");
  info.innerHTML = "";
  info.append(
    stat("shift_staff", currentShift.staff_name || "—"),
    stat("shift_opened_at", when(currentShift.opened_at)),
    stat("shift_status", t("shift_status_open")),
    stat("shift_opening_cash", money(currentShift.opening_cash))
  );

  const grid = document.getElementById("drawerGrid");
  grid.innerHTML = "";
  const d = drawer || {};
  // Blind count: hide the expected cash and every sales/refund/drop line, so
  // the cashier cannot add them up. Only paid-outs (their own entries) stay.
  const tiles = blindMode
    ? [stat("shift_paid_out", money(d.paid_out))]
    : [
        stat("shift_cash_sales", money(d.cash_sales)),
        stat("shift_cash_refunds", money(d.cash_refunds)),
        stat("shift_paid_out", money(d.paid_out)),
        stat("shift_cash_drops", money(d.cash_drops)),
        stat("shift_expected_cash", money(d.expected_cash)),
      ];
  grid.append(...tiles);
  const blindNote = document.getElementById("blindNote");
  if (blindNote) blindNote.style.display = blindMode ? "block" : "none";

  renderDifference();
}

function renderDifference() {
  const input = document.getElementById("countedCash");
  const el = document.getElementById("closeDiff");
  if (!input || !el) return;
  // Blind count: the cashier never sees the expected cash or the difference.
  // The note stays visible so a difference can still be explained on close.
  if (blindMode) {
    el.textContent = "—";
    el.className = "value";
    const blindField = document.getElementById("differenceNoteField");
    if (blindField) blindField.style.display = "flex";
    return;
  }
  const expected = Number((drawer && drawer.expected_cash) || 0);
  const counted = Number(input.value);
  if (!input.value || !Number.isFinite(counted)) {
    el.textContent = "—";
    el.className = "value";
    return;
  }
  const diff = Number((counted - expected).toFixed(2));
  el.textContent = money(diff);
  el.className = "value " + (diff === 0 ? "diff-zero" : diff > 0 ? "diff-pos" : "diff-neg");

  // A difference must be explained, so the note appears with it.
  const field = document.getElementById("differenceNoteField");
  if (field) field.style.display = diff === 0 ? "none" : "flex";
}

function renderReasons() {
  const kindEl = document.getElementById("moveKind");
  const reasonEl = document.getElementById("moveReason");
  if (!kindEl || !reasonEl) return;
  const kinds = REASONS[kindEl.value] || [];
  reasonEl.innerHTML = "";
  kinds.forEach((code) => {
    const option = document.createElement("option");
    option.value = code;
    option.textContent = t(REASON_KEYS[code] || code);
    reasonEl.appendChild(option);
  });
  // "Other" cannot be recorded without a note; put the cursor there.
  reasonEl.addEventListener("change", () => {
    if (reasonEl.value === "other") {
      const notes = document.getElementById("moveNotes");
      if (notes) notes.focus();
    }
  });
}

function renderMovements(movements) {
  const list = document.getElementById("movementList");
  const empty = document.getElementById("noMovements");
  if (!list) return;
  list.innerHTML = "";
  const rows = Array.isArray(movements) ? movements : [];
  if (empty) empty.style.display = rows.length ? "none" : "block";
  rows.forEach((m) => {
    const li = document.createElement("li");
    const left = document.createElement("span");
    left.textContent =
      t(m.kind === "cash_drop" ? "shift_cash_drop_kind" : "shift_paid_out_kind") +
      " · " +
      t(REASON_KEYS[m.reason_code] || m.reason_code) +
      (m.notes ? " — " + m.notes : "");
    const right = document.createElement("span");
    right.textContent = money(m.amount);
    li.append(left, right);
    list.appendChild(li);
  });
}

async function loadHistory() {
  const body = document.getElementById("historyBody");
  const empty = document.getElementById("noHistory");
  if (!body) return;
  try {
    const data = await api("GET", "/api/shifts");
    const shifts = data.shifts || [];
    body.innerHTML = "";
    if (empty) empty.style.display = shifts.length ? "none" : "block";
    shifts.slice(0, 30).forEach((s) => {
      const tr = document.createElement("tr");
      const columns = [
        ["shift_staff", s.staff_name || "—"],
        ["shift_opened_at", when(s.opened_at)],
        ["shift_closed_at", when(s.closed_at)],
        ["shift_opening_cash", money(s.opening_cash)],
        [
          "shift_counted_cash",
          s.counted_cash === null || s.counted_cash === undefined ? "—" : money(s.counted_cash),
        ],
        [
          "shift_difference",
          s.difference === null || s.difference === undefined ? "—" : money(s.difference),
          s.difference_note || null,
        ],
        [
          "shift_status",
          t(s.status === "open" ? "shift_status_open" : "shift_status_closed"),
        ],
      ];
      columns.forEach(([labelKey, text, note]) => {
        const td = document.createElement("td");
        // Shown beside the value when the table stacks on a phone.
        td.setAttribute("data-label", t(labelKey));
        const bdi = document.createElement("bdi");
        bdi.textContent = text;
        td.appendChild(bdi);
        if (labelKey === "shift_difference" && s.needs_review) {
          const badge = document.createElement("span");
          badge.className = "badge-review";
          badge.textContent = t("shift_needs_review");
          td.appendChild(badge);
        }
        if (note) td.title = note;
        tr.appendChild(td);
      });
      body.appendChild(tr);
    });
    return true;
  } catch (err) {
    if (err.message !== "unauthorized") showMsg(err.message, "error");
    return false;
  }
}

// A blind drawer arrives without expected_cash: the server removed it.
function drawerIsBlind(d) {
  return Boolean(d) && !Object.prototype.hasOwnProperty.call(d, "expected_cash");
}

async function loadCurrent() {
  const data = await api("GET", "/api/shifts/current");
  currentShift = data.shift || null;
  drawer = data.drawer || null;
  blindMode = drawerIsBlind(drawer);
  renderShift();
  renderMovements(data.cash_movements);
  await loadChecklists(currentShift && currentShift.id);
}

async function refresh() {
  shiftsGeneration += 1;
  try {
    await loadCurrent();
    scheduleShiftsSection("history", document.getElementById("historyBody"));
  } catch (err) {
    if (err.message !== "unauthorized") showMsg(err.message, "error");
  }
}

const SHIFTS_SECTIONS = [["history", "historyBody", loadHistory]];
const loadedShiftsSections = new Set();
const shiftsSectionObserver =
  (typeof IntersectionObserver === "function")
    ? new IntersectionObserver((entries) => {
        entries.forEach((entry) => {
          if (!entry.isIntersecting) return;
          const key = entry.target.getAttribute("data-report-section");
          shiftsSectionObserver.unobserve(entry.target);
          if (key) { loadedShiftsSections.add(key); loadShiftsSection(key); }
        });
      }, { rootMargin: "120px" })
    : null;

let shiftsGeneration = 0;

function renderShiftsRetry(elId, key) {
  const el = document.getElementById(elId);
  if (!el) return;
  el.innerHTML = `<div class="ui-error-state" role="alert"><span>${escapeHtml(t("load_failed"))}</span> <button type="button" class="btn btn-sm" data-retry-section="${escapeHtml(key)}">${escapeHtml(t("retry"))}</button></div>`;
}

async function loadShiftsSection(key) {
  const entry = SHIFTS_SECTIONS.find(([k]) => k === key);
  if (!entry) return;
  const [, elId, loader] = entry;
  const gen = shiftsGeneration;
  const ok = await loader();
  if (gen !== shiftsGeneration) return;
  if (ok === false) renderShiftsRetry(elId, key);
}

function scheduleShiftsSection(key, el) {
  if (!el) return;
  if (loadedShiftsSections.has(key)) { loadShiftsSection(key); return; }
  if (!shiftsSectionObserver) {
    loadedShiftsSections.add(key);
    loadShiftsSection(key);
    return;
  }
  el.setAttribute("data-report-section", key);
  shiftsSectionObserver.observe(el);
}

shiftsGeneration = 0;
document.addEventListener("click", (event) => {
  const btn = event.target && event.target.closest && event.target.closest("[data-retry-section]");
  if (!btn) return;
  const key = btn.getAttribute("data-retry-section");
  if (!SHIFTS_SECTIONS.some(([k]) => k === key)) return;
  loadedShiftsSections.add(key);
  loadShiftsSection(key);
});

function esc(value) {
  return String(value == null ? "" : value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

// The printed summary shows exactly the figures the server returns: no
// duplicates, no empty rows, and on a blind count no expected cash, difference
// or counted cash that would give the difference away.
function buildShiftSummaryHtml(data) {
  const shift = (data && data.shift) || {};
  const d = (data && data.drawer) || {};
  const blind = Boolean(data && data.blind);
  const payLabel = (method) =>
    window.RManI18n && typeof window.RManI18n.paymentLabel === "function"
      ? window.RManI18n.paymentLabel(method)
      : method;
  const has = (v) => v !== null && v !== undefined && v !== "" && Number.isFinite(Number(v));
  const line = (label, value) =>
    `<div><span>${esc(label)}</span><span>${esc(value)}</span></div>`;
  const block = (title, lines) =>
    lines.length
      ? `<h2>${esc(title)}</h2><div class="totals">${lines.join("")}</div>`
      : "";

  const drawerLines = [
    line(t("shift_opening_cash"), money(has(d.opening_cash) ? d.opening_cash : shift.opening_cash)),
  ];
  if (!blind) {
    drawerLines.push(
      line(t("shift_cash_sales"), money(d.cash_sales)),
      line(t("shift_cash_refunds"), money(d.cash_refunds)),
      line(t("shift_paid_out"), money(d.paid_out)),
      line(t("shift_cash_drops"), money(d.cash_drops))
    );
    if (has(d.expected_cash)) {
      drawerLines.push(line(t("shift_expected_cash"), money(d.expected_cash)));
    }
  } else {
    drawerLines.push(line(t("shift_paid_out"), money(d.paid_out)));
  }

  const closeLines = [];
  if (!blind && has(shift.counted_cash)) {
    closeLines.push(line(t("shift_counted_cash"), money(shift.counted_cash)));
  }
  if (!blind && has(shift.difference)) {
    closeLines.push(line(t("shift_difference"), money(shift.difference)));
  }
  const closeNote =
    !blind && shift.difference_note
      ? `<p class="note">${esc(t("shift_difference_note"))}: ${esc(shift.difference_note)}</p>`
      : "";

  const methodLines = ((data && data.by_method) || [])
    .filter((m) => has(m.amount) && !(blind && m.method === "cash"))
    .map((m) => line(payLabel(m.method), money(m.amount)));

  const lang = getLang();
  return (
    `<!doctype html><html lang="${esc(lang)}" dir="${lang === "en" ? "ltr" : "rtl"}"><head><meta charset="utf-8"><title>${esc(t("shift_summary_title"))}</title>` +
    `<style>body{font-family:'Cairo',Tahoma,Arial,sans-serif;margin:0;padding:2rem;color:#111}` +
    `.sheet{max-width:180mm;margin:auto}h1{font-size:1.3rem;margin:0 0 .6rem}h2{font-size:1rem;margin:1rem 0 .3rem}` +
    `.meta{display:grid;grid-template-columns:1fr 1fr;gap:.2rem .6rem;font-size:.9rem;margin-bottom:.8rem}` +
    `.totals{display:flex;flex-direction:column;font-size:.95rem}.totals div{display:flex;justify-content:space-between;gap:1rem;padding:.2rem 0;border-bottom:1px solid #ddd}` +
    `.note{font-size:.8rem;color:#555;margin:.3rem 0 0}p.note{margin-top:1rem}@media print{body{padding:0}}</style></head><body><div class="sheet">` +
    `<h1>${esc(t("shift_summary_title"))}</h1>` +
    `<div class="meta"><span>${esc(t("shift_staff"))}: ${esc(shift.staff_name || "—")}</span><span>${esc(t("shift_opened_at"))}: ${esc(when(shift.opened_at))}</span>` +
    `<span>${esc(t("shift_status"))}: ${esc(t(shift.status === "open" ? "shift_status_open" : "shift_status_closed"))}</span><span>${esc(t("shift_closed_at"))}: ${esc(when(shift.closed_at))}</span></div>` +
    block(t("shift_drawer"), drawerLines) +
    block(t("shift_close_heading"), closeLines) +
    closeNote +
    block(t("shift_by_method"), methodLines) +
    `<div class="totals">${line(t("shift_refunds_total"), money(data && data.refunds_total))}</div>` +
    (blind ? `<p class="note">${esc(t("shift_blind_hidden"))}</p>` : "") +
    `</div></body></html>`
  );
}

function printShiftSummary(data) {
  const html = buildShiftSummaryHtml(data);
  const frame = document.createElement("iframe");
  frame.setAttribute("aria-hidden", "true");
  frame.style.cssText = "position:fixed;width:0;height:0;border:0;visibility:hidden";
  document.body.appendChild(frame);
  let started = false;
  const startPrint = () => {
    if (started) return;
    started = true;
    try {
      frame.contentWindow.focus();
      frame.contentWindow.print();
    } catch (err) {
      /* the browser blocked printing; the button can be pressed again */
    }
    window.setTimeout(() => frame.remove(), 60000);
  };
  frame.addEventListener("load", startPrint, { once: true });
  const doc = frame.contentWindow.document;
  doc.open();
  doc.write(html);
  doc.close();
  // Some browsers do not fire load for a written iframe.
  window.setTimeout(startPrint, 300);
}

function wire() {
  const openBtn = document.getElementById("openBtn");
  if (openBtn) {
    openBtn.addEventListener("click", async () => {
      const value = Number(document.getElementById("openingCash").value || 0);
      if (!Number.isFinite(value) || value < 0) {
        showMsg(t("shift_amount_invalid"), "error");
        return;
      }
      openBtn.disabled = true;
      try {
        await api("POST", "/api/shifts/open", { opening_cash: value });
        showMsg(t("shift_opened_ok"), "ok");
        await refresh();
      } catch (err) {
        showMsg(err.message, "error");
      } finally {
        openBtn.disabled = false;
      }
    });
  }

  const kindEl = document.getElementById("moveKind");
  if (kindEl) {
    kindEl.addEventListener("change", renderReasons);
    renderReasons();
  }

  const moveBtn = document.getElementById("moveBtn");
  if (moveBtn) {
    moveBtn.addEventListener("click", async () => {
      if (!currentShift) return;
      const kind = document.getElementById("moveKind").value;
      const amount = Number(document.getElementById("moveAmount").value);
      const reason = document.getElementById("moveReason").value;
      const notes = document.getElementById("moveNotes").value.trim();
      if (!Number.isFinite(amount) || amount <= 0) {
        showMsg(t("shift_amount_invalid"), "error");
        return;
      }
      if (reason === "other" && !notes) {
        showMsg(t("shift_notes_required"), "error");
        return;
      }
      moveBtn.disabled = true;
      try {
        const data = await api("POST", "/api/shifts/" + currentShift.id + "/cash-movements", {
          kind,
          amount,
          reason_code: reason,
          notes: notes || undefined,
        });
        if (data.drawer) {
          drawer = data.drawer;
          blindMode = drawerIsBlind(drawer);
        }
        document.getElementById("moveAmount").value = "";
        document.getElementById("moveNotes").value = "";
        showMsg(t("shift_move_added"), "ok");
        await refresh();
      } catch (err) {
        showMsg(err.message, "error");
      } finally {
        moveBtn.disabled = false;
      }
    });
  }

  const counted = document.getElementById("countedCash");
  if (counted) counted.addEventListener("input", renderDifference);

  const closeBtn = document.getElementById("closeBtn");
  if (closeBtn) {
    closeBtn.addEventListener("click", async () => {
      if (!currentShift) return;
      const counted = document.getElementById("countedCash").value;
      if (counted === "" || Number(counted) < 0) {
        showMsg(t("shift_amount_invalid"), "error");
        return;
      }
      const expected = Number((drawer && drawer.expected_cash) || 0);
      const note = document.getElementById("differenceNote").value.trim();
      if (!blindMode && Number(counted) !== Number(expected.toFixed(2)) && !note) {
        showMsg(t("shift_difference_note_required"), "error");
        document.getElementById("differenceNote").focus();
        return;
      }
      closeBtn.disabled = true;
      try {
        const data = await api("POST", "/api/shifts/" + currentShift.id + "/close", {
          counted_cash: Number(counted),
          difference_note: note || undefined,
        });
        const closedShift = data.shift || {};
        if (closedShift.difference === null || closedShift.difference === undefined) {
          showMsg(t("shift_closed_no_diff"), "ok");
        } else {
          const diff = Number(closedShift.difference || 0);
          showMsg(t("shift_closed_ok", { diff: money(diff) }), "ok");
        }
        await refresh();
      } catch (err) {
        if (err.code === "checklist_incomplete") {
          const missing = (err.missing || []).join(" / ");
          showMsg(t("shift_checklist_required") + (missing ? " " + missing : ""), "error");
        } else {
          showMsg(err.message, "error");
        }
      } finally {
        closeBtn.disabled = false;
      }
    });
  }

  const printBtn = document.getElementById("printSummaryBtn");
  if (printBtn) {
    printBtn.addEventListener("click", async () => {
      if (!currentShift) return;
      printBtn.disabled = true;
      try {
        const data = await api("GET", "/api/shifts/" + currentShift.id + "/summary");
        printShiftSummary(data);
      } catch (err) {
        if (err.message !== "unauthorized") showMsg(t("shift_print_failed"), "error");
      } finally {
        printBtn.disabled = false;
      }
    });
  }

  const runs = document.getElementById("checklistRuns");
  if (runs) {
    runs.addEventListener("change", async (event) => {
      const line = event.target.closest(".checklist-line");
      if (!line) return;
      if (event.target.classList.contains("c-check")) await saveChecklistLine(line);
    });
    runs.addEventListener("blur", async (event) => {
      if (!event.target.classList.contains("c-remarks")) return;
      const line = event.target.closest(".checklist-line");
      if (line) await saveChecklistLine(line);
    }, true);
  }

  if (window.RManI18n && window.RManI18n.onChange) {
    window.RManI18n.onChange(() => {
      renderShift();
      renderReasons();
      renderChecklists();
      scheduleShiftsSection("history", document.getElementById("historyBody"));
    });
  }

  refresh();
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", wire);
} else {
  wire();
}
