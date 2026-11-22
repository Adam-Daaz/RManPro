"use strict";

/**
 * إنشاء أول مطعم + مدير (admin) في قاعدة الإنتاج — الـ seed لا يُطبَّق هناك عمدًا.
 * يُشغَّل مرة واحدة من Coolify → Application → Terminal:
 *
 *   ADMIN_PHONE=05xxxxxxxx ADMIN_PASSWORD='كلمة-سر-قوية' RESTAURANT_NAME='اسم المطعم' \
 *     node scripts/create-admin.js
 *
 * آمن لإعادة التشغيل: إن وُجد المطعم يُستخدم، وإن وُجد المدير بنفس الرقم تُحدَّث كلمة سره.
 */
const bcrypt = require("bcryptjs");
const { pool, closePool } = require("../src/db/pool");

async function main() {
  const phone = (process.env.ADMIN_PHONE || "").trim();
  const password = process.env.ADMIN_PASSWORD || "";
  const adminName = (process.env.ADMIN_NAME || "Admin").trim();
  const restaurantName = (process.env.RESTAURANT_NAME || "").trim();

  if (!phone || password.length < 10) {
    throw new Error("ADMIN_PHONE and ADMIN_PASSWORD (min 10 chars) are required");
  }

  const passwordHash = await bcrypt.hash(password, 12);
  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    let { rows } = await client.query("SELECT id FROM restaurants ORDER BY created_at LIMIT 1");
    if (rows.length === 0) {
      if (!restaurantName) throw new Error("No restaurant exists yet: set RESTAURANT_NAME");
      ({ rows } = await client.query(
        "INSERT INTO restaurants (name) VALUES ($1) RETURNING id",
        [restaurantName]
      ));
      console.log(`created restaurant "${restaurantName}"`);
    }
    const restaurantId = rows[0].id;

    const existing = await client.query(
      "SELECT id FROM staff WHERE restaurant_id = $1 AND phone = $2",
      [restaurantId, phone]
    );
    if (existing.rows.length > 0) {
      await client.query(
        "UPDATE staff SET password_hash = $2, role = 'admin', is_active = true, updated_at = now() WHERE id = $1",
        [existing.rows[0].id, passwordHash]
      );
      console.log(`updated admin ${phone}`);
    } else {
      await client.query(
        `INSERT INTO staff (restaurant_id, name, phone, role, password_hash)
         VALUES ($1, $2, $3, 'admin', $4)`,
        [restaurantId, adminName, phone, passwordHash]
      );
      console.log(`created admin ${phone}`);
    }

    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

main()
  .catch((err) => {
    console.error(`create-admin failed: ${err.message}`);
    process.exitCode = 1;
  })
  .finally(() => closePool());
