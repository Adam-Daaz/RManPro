"use strict";

const { conflict } = require("./http-error");

/** يحوّل تعارض UNIQUE (23505) إلى 409 برسالة مفهومة، ويُمرّر باقي الأخطاء كما هي. */
async function onDuplicate(promise, message) {
  try {
    return await promise;
  } catch (err) {
    if (err.code === "23505") throw conflict(message, "duplicate");
    throw err;
  }
}

module.exports = { onDuplicate };
