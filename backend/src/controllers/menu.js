"use strict";

const { pool } = require("../db/pool");

/**
 * GET /api/menu — الفئات مع أصنافها للمطعم الحالي (للـ POS والمطبخ).
 * الأصناف غير المتاحة تظهر بـ is_available=false ليعرضها الـ POS معطّلة؛ غير الفعّالة تُخفى.
 */
async function listMenu(req, res) {
  const { rows } = await pool.query(
    `SELECT c.id, c.name, c.name_en, c.station,
            COALESCE(json_agg(
              json_build_object(
                'id', m.id, 'code', m.code, 'name', m.name, 'name_en', m.name_en,
                'description', m.description, 'price', m.price,
                'is_available', m.is_available, 'image_url', m.image_url
              ) ORDER BY m.sort_order, m.name
            ) FILTER (WHERE m.id IS NOT NULL), '[]') AS menu_items
       FROM categories c
       LEFT JOIN menu_items m ON m.category_id = c.id AND m.is_active = true
      WHERE c.restaurant_id = $1 AND c.is_active = true
      GROUP BY c.id
      ORDER BY c.sort_order, c.name`,
    [req.restaurant_id]
  );
  res.json({ categories: rows });
}

module.exports = { listMenu };
