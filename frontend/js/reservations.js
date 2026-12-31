"use strict";

// Reservations and service requests for the cashier (phase 6 of the URY plan).
// Both lists are plain server reads; the page keeps no state between loads.

let resDate = "";

function authHeaders(extra = {}) {
  const token = localStorage.getItem("access_token");
  return token ? { Authorization: "Bearer " + token, ...extra } : { ...extra };
}

function handleUnauthorized(res) {
  if (res && res.status === 401) {
    localStorage.removeItem("access_token");
    location.href = "/login.html";
    return true;
  }
  return false;
}

async function parseError(res) {
  try {
    const data = await res.json();
    return (data && data.error && data.error.message) || "HTTP " + res.status;
  } catch (err) {
    return "HTTP " + res.status;
  }
}

function showStatus(message, type) {
  const box = document.getElementById("resStatus");
  if (!box) return;
  box.textContent = message;
  box.className = type === "success" ? "alert alert-success" : "alert alert-error";
  box.style.display = "block";
  if (window.RManUI) window.RManUI.toast(message, type === "success" ? "success" : "error");
}

function showFieldError(input, message) {
  if (input && window.RManForms) window.RManForms.showFieldError(input, message);
}

function clearStatus() {
  const box = document.getElementById("resStatus");
  if (!box) return;
  box.style.display = "none";
  box.textContent = "";
}

function todayValue() {
  const now = new Date();
  const offset = now.getTimezoneOffset();
  return new Date(now.getTime() - offset * 60000).toISOString().slice(0, 10);
}

function localDateTimeValue(date) {
  const offset = date.getTimezoneOffset();
  return new Date(date.getTime() - offset * 60000).toISOString().slice(0, 16);
}

function statusKey(status) {
  if (status === "no_show") return "res_status_no_show";
  if (status === "requested") return "res_status_requested";
  if (status === "confirmed") return "res_status_confirmed";
  if (status === "completed") return "res_status_completed";
  return "res_status_cancelled";
}

function kindKey(kind) {
  if (kind === "bill") return "sr_kind_bill";
  if (kind === "water") return "sr_kind_water";
  if (kind === "help") return "sr_kind_help";
  return "sr_kind_waiter";
}

// One <select> of active tables, used by the booking form and the service form.
function fillTableSelect(select, tables) {
  if (!select) return;
  const previous = select.value;
  select.innerHTML = "";
  tables.forEach((table) => {
    const opt = document.createElement("option");
    opt.value = table.id;
    opt.textContent = t("table_option", { number: table.table_number, capacity: table.capacity });
    select.appendChild(opt);
  });
  if (tables.length === 0) {
    const opt = document.createElement("option");
    opt.value = "";
    opt.textContent = t("tables_empty");
    select.appendChild(opt);
  }
  if (previous && tables.some((table) => table.id === previous)) select.value = previous;
}

async function loadTables() {
  let res;
  try {
    res = await fetch("/api/tables", { headers: authHeaders() });
  } catch (err) {
    return;
  }
  if (handleUnauthorized(res)) return;
  if (!res.ok) return;
  const data = await res.json();
  const tables = Array.isArray(data.tables) ? data.tables : [];
  const booking = document.getElementById("resTable");
  if (booking) {
    const keep = booking.value;
    booking.innerHTML = "";
    const none = document.createElement("option");
    none.value = "";
    none.textContent = t("res_no_table");
    booking.appendChild(none);
    tables.forEach((table) => {
      const opt = document.createElement("option");
      opt.value = table.id;
      opt.textContent = t("table_option", { number: table.table_number, capacity: table.capacity });
      booking.appendChild(opt);
    });
    if (keep && tables.some((table) => table.id === keep)) booking.value = keep;
  }
  fillTableSelect(document.getElementById("srTable"), tables);
}

function reservationRow(reservation) {
  const row = document.createElement("div");
  row.className = "row";

  const main = document.createElement("div");
  main.className = "row-main";

  const title = document.createElement("span");
  title.className = "row-title";
  title.textContent = reservation.guest_name;
  const chip = document.createElement("span");
  chip.className = "chip " + reservation.status;
  chip.textContent = t(statusKey(reservation.status));
  title.appendChild(document.createTextNode(" "));
  title.appendChild(chip);
  main.appendChild(title);

  const when = new Date(reservation.reserved_at);
  const meta = document.createElement("span");
  meta.className = "row-meta";
  const time = Number.isNaN(when.getTime())
    ? ""
    : new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit" }).format(when);
  meta.textContent = t("res_party_label", {
    count: reservation.party_size,
    table: reservation.table_number
      ? t("sr_table_label", { number: reservation.table_number })
      : t("res_no_table"),
  }) + (time ? " — " + time : "");
  main.appendChild(meta);

  if (reservation.note) {
    const note = document.createElement("span");
    note.className = "row-meta";
    note.textContent = reservation.note;
    main.appendChild(note);
  }

  const actions = document.createElement("div");
  actions.className = "row-actions";
  // One tap seats the party: an empty order opens on its table and the table
  // turns busy. Only a booking with a table and an open state can do this.
  if (
    reservation.table_id &&
    !reservation.seated_at &&
    (reservation.status === "requested" || reservation.status === "confirmed")
  ) {
    const seat = document.createElement("button");
    seat.type = "button";
    seat.className = "btn-primary";
    seat.textContent = t("res_seat");
    seat.addEventListener("click", () => seatReservation(reservation, seat));
    actions.appendChild(seat);
  }
  const moves = [
    { status: "confirmed", key: "res_confirm", show: ["requested"] },
    { status: "completed", key: "res_complete", show: ["requested", "confirmed"] },
    { status: "no_show", key: "res_no_show", show: ["requested", "confirmed"] },
    { status: "cancelled", key: "res_cancel", show: ["requested", "confirmed"] },
  ];
  moves.forEach((move) => {
    if (!move.show.includes(reservation.status)) return;
    const button = document.createElement("button");
    button.type = "button";
    button.className = "btn-secondary";
    button.textContent = t(move.key);
    button.addEventListener("click", () => setReservationStatus(reservation.id, move.status));
    actions.appendChild(button);
  });

  row.appendChild(main);
  row.appendChild(actions);
  return row;
}

async function loadReservations() {
  const list = document.getElementById("resList");
  if (!list) return;
  if (!resDate) resDate = todayValue();
  const dateInput = document.getElementById("resDate");
  if (dateInput && dateInput.value) resDate = dateInput.value;
  if (dateInput && !dateInput.value) dateInput.value = resDate;

  let res;
  try {
    res = await fetch("/api/reservations?date=" + encodeURIComponent(resDate), {
      headers: authHeaders(),
    });
  } catch (err) {
    showStatus(t("res_load_fail"), "error");
    return;
  }
  if (handleUnauthorized(res)) return;
  if (!res.ok) {
    showStatus(t("res_load_fail"), "error");
    return;
  }
  const data = await res.json();
  const rows = Array.isArray(data.reservations) ? data.reservations : [];
  list.innerHTML = "";
  if (rows.length === 0) {
    const empty = document.createElement("p");
    empty.className = "muted";
    empty.textContent = t("res_list_empty");
    list.appendChild(empty);
    return;
  }
  rows.forEach((reservation) => list.appendChild(reservationRow(reservation)));
}

async function createReservation() {
  const name = document.getElementById("resName");
  const party = document.getElementById("resParty");
  const when = document.getElementById("resWhen");
  const phone = document.getElementById("resPhone");
  const email = document.getElementById("resEmail");
  const table = document.getElementById("resTable");
  const note = document.getElementById("resNote");

  const guest = name ? name.value.trim() : "";
  const count = party ? Number(party.value) : 0;
  if (!guest || !Number.isInteger(count) || count < 1) {
    showStatus(t("res_missing"), "error");
    if (name && !guest) {
      showFieldError(name, t("res_missing"));
      name.focus();
    } else if (party) {
      showFieldError(party, t("res_missing"));
      party.focus();
    }
    return;
  }
  if (!when || !when.value) {
    showStatus(t("res_missing"), "error");
    showFieldError(when, t("res_missing"));
    if (when) when.focus();
    return;
  }

  const body = {
    guest_name: guest,
    guest_phone: phone && phone.value.trim() ? phone.value.trim() : null,
    guest_email: email && email.value.trim() ? email.value.trim() : null,
    party_size: count,
    reserved_at: new Date(when.value).toISOString(),
    table_id: table && table.value ? table.value : null,
    note: note && note.value.trim() ? note.value.trim() : null,
  };

  const button = document.getElementById("resAddBtn");
  if (button) button.disabled = true;
  try {
    const res = await fetch("/api/reservations", {
      method: "POST",
      headers: authHeaders({ "Content-Type": "application/json" }),
      body: JSON.stringify(body),
    });
    if (handleUnauthorized(res)) return;
    if (!res.ok) {
      showStatus(t("res_add_fail") + " " + (await parseError(res)), "error");
      return;
    }
    if (name) name.value = "";
    if (phone) phone.value = "";
    if (email) email.value = "";
    if (note) note.value = "";
    showStatus(t("res_added"), "success");
    await loadReservations();
  } catch (err) {
    showStatus(t("res_add_fail"), "error");
  } finally {
    if (button) button.disabled = false;
  }
}

async function seatReservation(reservation, button) {
  if (button) button.disabled = true;
  try {
    const res = await fetch("/api/reservations/" + reservation.id + "/seat", {
      method: "POST",
      headers: authHeaders({ "Content-Type": "application/json" }),
    });
    if (handleUnauthorized(res)) return;
    if (!res.ok) {
      showStatus(t("res_seat_fail") + " " + (await parseError(res)), "error");
      return;
    }
    showStatus(t("res_seated"), "success");
    // The till opens the new bill on that table, ready for the first order.
    window.location.href = "/pos.html?table=" + encodeURIComponent(reservation.table_id);
  } catch (err) {
    showStatus(t("res_seat_fail"), "error");
  } finally {
    if (button) button.disabled = false;
  }
}

async function setReservationStatus(id, status) {
  try {
    const res = await fetch("/api/reservations/" + id, {
      method: "PATCH",
      headers: authHeaders({ "Content-Type": "application/json" }),
      body: JSON.stringify({ status }),
    });
    if (handleUnauthorized(res)) return;
    if (!res.ok) {
      showStatus(t("res_update_fail") + " " + (await parseError(res)), "error");
      return;
    }
    showStatus(t("res_updated"), "success");
    await loadReservations();
  } catch (err) {
    showStatus(t("res_update_fail"), "error");
  }
}

function serviceRow(request) {
  const row = document.createElement("div");
  row.className = "row";

  const main = document.createElement("div");
  main.className = "row-main";
  const title = document.createElement("span");
  title.className = "row-title";
  title.textContent = t("sr_table_label", { number: request.table_number }) + " — " + t(kindKey(request.kind));
  main.appendChild(title);
  const meta = document.createElement("span");
  meta.className = "row-meta";
  meta.textContent = t("sr_wait", { minutes: Number(request.open_minutes || 0) });
  main.appendChild(meta);

  const actions = document.createElement("div");
  actions.className = "row-actions";
  const done = document.createElement("button");
  done.type = "button";
  done.className = "btn-primary";
  done.textContent = t("sr_done");
  done.addEventListener("click", () => closeServiceRequest(request.id));
  actions.appendChild(done);

  row.appendChild(main);
  row.appendChild(actions);
  return row;
}

async function loadServiceRequests() {
  const list = document.getElementById("srList");
  if (!list) return;
  let res;
  try {
    res = await fetch("/api/service-requests", { headers: authHeaders() });
  } catch (err) {
    showStatus(t("sr_load_fail"), "error");
    return;
  }
  if (handleUnauthorized(res)) return;
  if (!res.ok) {
    showStatus(t("sr_load_fail"), "error");
    return;
  }
  const data = await res.json();
  const rows = Array.isArray(data.requests) ? data.requests : [];
  list.innerHTML = "";
  if (rows.length === 0) {
    const empty = document.createElement("p");
    empty.className = "muted";
    empty.textContent = t("sr_list_empty");
    list.appendChild(empty);
    return;
  }
  rows.forEach((request) => list.appendChild(serviceRow(request)));
}

async function loadNoShowReport() {
  const box = document.getElementById("noShowReport");
  if (!box) return;
  try {
    const res = await fetch("/api/reservations/no-show-report", { headers: authHeaders() });
    if (!res.ok) return;
    const data = await res.json();
    const total = data.total || 0;
    const noShow = data.no_show || 0;
    const rate = Math.round((data.rate || 0) * 100);
    const byDay = Array.isArray(data.by_day) ? data.by_day : [];
    const byBranch = Array.isArray(data.by_branch) ? data.by_branch : [];
    box.replaceChildren();
    const summary = document.createElement("strong");
    summary.textContent = `No-shows: ${noShow}/${total} (${rate}%)`;
    box.appendChild(summary);
    const appendList = (rows, label) => {
      if (!rows.length) return;
      const ul = document.createElement("ul");
      rows.forEach((row) => {
        const li = document.createElement("li");
        li.textContent = `${label(row)}: ${row.no_show || 0}/${row.total || 0}`;
        ul.appendChild(li);
      });
      box.appendChild(ul);
    };
    appendList(byDay, (d) => d.day || d.date);
    appendList(byBranch, (b) => b.branch_name || b.branch_id);
  } catch (e) {
    /* ignore */
  }
}

async function createServiceRequest() {
  const table = document.getElementById("srTable");
  const kind = document.getElementById("srKind");
  if (!table || !table.value) {
    showStatus(t("sr_pick_table"), "error");
    showFieldError(table, t("sr_pick_table"));
    return;
  }
  const button = document.getElementById("srAddBtn");
  if (button) button.disabled = true;
  try {
    const res = await fetch("/api/service-requests", {
      method: "POST",
      headers: authHeaders({ "Content-Type": "application/json" }),
      body: JSON.stringify({ table_id: table.value, kind: kind ? kind.value : "waiter" }),
    });
    if (handleUnauthorized(res)) return;
    if (!res.ok) {
      showStatus(t("sr_add_fail") + " " + (await parseError(res)), "error");
      return;
    }
    const data = await res.json();
    showStatus(data.duplicate ? t("sr_duplicate") : t("sr_added"), "success");
    await loadServiceRequests();
  } catch (err) {
    showStatus(t("sr_add_fail"), "error");
  } finally {
    if (button) button.disabled = false;
  }
}

async function closeServiceRequest(id) {
  try {
    const res = await fetch("/api/service-requests/" + id, {
      method: "PATCH",
      headers: authHeaders({ "Content-Type": "application/json" }),
      body: JSON.stringify({ status: "done" }),
    });
    if (handleUnauthorized(res)) return;
    if (!res.ok) {
      showStatus(t("sr_close_fail") + " " + (await parseError(res)), "error");
      return;
    }
    showStatus(t("sr_closed"), "success");
    await loadServiceRequests();
  } catch (err) {
    showStatus(t("sr_close_fail"), "error");
  }
}

function init() {
  const when = document.getElementById("resWhen");
  if (when && !when.value) when.value = localDateTimeValue(new Date(Date.now() + 3600000));
  const date = document.getElementById("resDate");
  if (date && !date.value) date.value = todayValue();
  resDate = date ? date.value : todayValue();

  const add = document.getElementById("resAddBtn");
  if (add) add.addEventListener("click", createReservation);
  const refresh = document.getElementById("resRefreshBtn");
  if (refresh) refresh.addEventListener("click", () => {
    clearStatus();
    loadTables().catch(() => {});
    loadReservations().catch(() => {});
  });
  const dateInput = document.getElementById("resDate");
  if (dateInput) dateInput.addEventListener("change", () => {
    resDate = dateInput.value || todayValue();
    loadReservations().catch(() => {});
  });

  const srAdd = document.getElementById("srAddBtn");
  if (srAdd) srAdd.addEventListener("click", createServiceRequest);
  const srRefresh = document.getElementById("srRefreshBtn");
  if (srRefresh) srRefresh.addEventListener("click", () => {
    clearStatus();
    loadServiceRequests().catch(() => {});
  });
  const srKind = document.getElementById("srKind");
  if (srKind) srKind.addEventListener("change", clearStatus);
  const resTable = document.getElementById("resTable");
  if (resTable) resTable.addEventListener("change", clearStatus);
  const srTable = document.getElementById("srTable");
  if (srTable) srTable.addEventListener("change", clearStatus);

  // The reservation and service blocks are not <form> elements; Enter saves.
  ["resName", "resPhone", "resEmail", "resParty", "resWhen", "resTable", "resNote"].forEach((id) => {
    const field = document.getElementById(id);
    if (field) {
      field.addEventListener("keydown", (event) => {
        if (event.key === "Enter" && !event.isComposing) {
          event.preventDefault();
          createReservation();
        }
      });
    }
  });
  ["srTable", "srKind"].forEach((id) => {
    const field = document.getElementById(id);
    if (field) {
      field.addEventListener("keydown", (event) => {
        if (event.key === "Enter" && !event.isComposing) {
          event.preventDefault();
          createServiceRequest();
        }
      });
    }
  });

  loadTables().catch(() => {});
  loadReservations().catch(() => {});
  loadServiceRequests().catch(() => {});
  loadNoShowReport().catch(() => {});

  // Calls still open from the tables must show up while the cashier watches.
  window.setInterval(() => {
    if (document.visibilityState === "visible") {
      loadServiceRequests().catch(() => {});
      loadReservations().catch(() => {});
    }
  }, 30000);

  if (window.RManI18n && window.RManI18n.onChange) {
    window.RManI18n.onChange(() => {
      loadTables().catch(() => {});
      loadReservations().catch(() => {});
      loadServiceRequests().catch(() => {});
    });
  }
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", init, { once: true });
} else {
  init();
}
