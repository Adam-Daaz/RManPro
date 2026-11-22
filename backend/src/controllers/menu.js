"use strict";

const { pool } = require("../db/pool");

/**
 * GET /api/menu - List categories and items (read-only for POS/kitchen)
 */
async function listMenu(req, res) {
  const restaurantId = req.restaurant_id;

  const result = await pool.query(
    `SELECT c.id AS category_id, c.name AS category_name, c.name_en AS category_name_en,
            c.station, c.sort_order AS category_sort,
            m.id AS item_id, m.name AS item_name, m.name_en AS item_name_en,
            m.price, m.is_available, m.sort_order AS item_sort
       FROM categories c
       LEFT JOIN menu_items m
         ON m.category_id = c.id
        AND m.restaurant_id = c.restaurant_id
        AND m.is_active = TRUE
      WHERE c.restaurant_id = $1 AND c.is_active = TRUE
      ORDER BY c.sort_order, c.id, m.sort_order, m.id`,
    [restaurantId]
  );

  const grouped = {};
  for (const row of result.rows) {
    if (!grouped[row.category_id]) {
      grouped[row.category_id] = {
        id: row.category_id,
        name: row.category_name,
        name_en: row.category_name_en,
        station: row.station,
        sort_order: row.category_sort,
        items: [],
      };
    }
    if (row.item_id) {
      grouped[row.category_id].items.push({
        id: row.item_id,
        name: row.item_name,
        name_en: row.item_name_en,
        price: row.price,
        is_available: row.is_available,
        sort_order: row.item_sort,
      });
    }
  }

  res.json({ categories: Object.values(grouped) });
}

module.exports = { listMenu };