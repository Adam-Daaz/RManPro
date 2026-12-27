"use strict";

// One place to compute the business day for tests. Reports cut days in the
// restaurant timezone (REPORT_TIME_ZONE, default Asia/Riyadh), so tests must
// use the Riyadh day too, not the machine day or the UTC day.

const REPORT_TIME_ZONE = "Asia/Riyadh";

function riyadhDay(date = new Date()) {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: REPORT_TIME_ZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(date);
}

module.exports = { REPORT_TIME_ZONE, riyadhDay };
