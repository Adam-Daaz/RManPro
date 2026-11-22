"use strict";

const { pool } = require("../db/pool");

/**
 * GET /api/menu - List categories and items (read-only for POS/kitchen)
 */
async function listMenu(req, res) {
  // Fetch categories with their items
  const catsResult = await pool.query(
    `SELECT c.id, c.name AS category_name, m.id AS item_id, m.name AS item_name, m.price, m.inventory_item_id
       FROM categories c
       LEFT JOIN menu_items m ON m.category_id = c.id
       ORDER BY c.id, m.id`
  );

  // Group into categories
  const grouped = {};
  for (const row of catsResult.rows) {
    if (!grouped[row.category_name]) {
      grouped[row.category_name] = [];
    }
    if (row.item_id) {
      grouped[row.category_name].push({
        id: row.item_id,
        name: row.item_name,
        price: row.price,
        inventory_item_id: row.inventory_item_id,
      });
    }
  }

  const categories = Object.keys(grouped).map((name) => ({
    name,
    items: grouped[name],
  }));

  res.json({ categories });
}

module.exports = { listMenu };