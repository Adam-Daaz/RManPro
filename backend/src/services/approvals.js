"use strict";

const bcrypt = require("bcryptjs");

const { HttpError } = require("../lib/http-error");

/**
 * اعتماد مدير لإجراء حساس (خصم فوق السقف، إلغاء فاتورة مقسّمة…).
 * المدير يدخل جواله وكلمة سره/PIN في نموذج الاعتماد؛ لا يكفي إرسال معرّفه لأنه قابل للتزوير.
 * @returns {{id: string, role: string}} المعتمِد
 */
async function verifyApprover(client, restaurantId, phone, secret, errorCode = "approval_required") {
  if (!phone || !secret) {
    throw new HttpError(403, errorCode, "manager approval required: send approver_phone and approver_secret");
  }
  const { rows } = await client.query(
    `SELECT id, role, password_hash, pin_hash FROM staff
      WHERE restaurant_id = $1 AND phone = $2 AND is_active = true AND role IN ('manager', 'admin')`,
    [restaurantId, phone]
  );
  for (const staff of rows) {
    for (const hash of [staff.password_hash, staff.pin_hash].filter(Boolean)) {
      if (await bcrypt.compare(secret, hash)) return { id: staff.id, role: staff.role };
    }
  }
  throw new HttpError(403, errorCode, "invalid approver credentials");
}

module.exports = { verifyApprover };
