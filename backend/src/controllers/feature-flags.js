"use strict";

const { getFlag, setFlag, listFlags } = require("../services/feature-flags");

async function list(req, res) {
  const rows = await listFlags(req.restaurant_id);
  return res.json({ flags: rows });
}

async function get(req, res) {
  const enabled = await getFlag(req.restaurant_id, req.params.key, false);
  return res.json({ key: req.params.key, enabled });
}

async function put(req, res) {
  const { enabled } = req.body || {};
  if (typeof enabled !== "boolean") {
    return res.status(400).json({ error: { code: "validation_error", message: "enabled must be boolean" } });
  }
  const row = await setFlag(req.restaurant_id, req.params.key, enabled);
  return res.json(row);
}

module.exports = { list, get, put };