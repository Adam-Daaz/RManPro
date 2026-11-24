"use strict";

const { pool } = require("./pool");

/** ينفّذ fn(client) داخل معاملة واحدة: COMMIT عند النجاح، ROLLBACK عند أي خطأ. */
async function withTransaction(fn) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const result = await fn(client);
    await client.query("COMMIT");
    return result;
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

module.exports = { withTransaction };
