-- ============================================================================
-- RMan — 17_audit_log.sql
-- سجل تدقيق للأفعال الحساسة: من فعل ماذا، على أي شيء، وبأي تفاصيل.
-- الجدول إضافي فقط (append-only): لا يوجد أي تحديث أو حذف من التطبيق.
-- يعتمد على 01_schema.sql و06_shifts_migration.sql.
-- ============================================================================

CREATE TABLE audit_log (
    id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    restaurant_id UUID        NOT NULL REFERENCES restaurants (id) ON DELETE CASCADE,
    -- الفاعل من التوكن دائمًا؛ لا يقبله الخادم من جسم الطلب.
    actor_id      UUID        REFERENCES staff (id) ON DELETE SET NULL,
    actor_role    TEXT,
    -- نمط ثابت: shift.opened, shift.closed, discount.applied, discount.removed,
    -- refund.created, refund.approved, refund.rejected, cash_movement.created
    action        TEXT        NOT NULL,
    entity_type   TEXT        NOT NULL,
    entity_id     UUID,
    -- لقطة وقت الفعل: المبالغ والرموز كما كانت، لا كما أصبحت لاحقًا.
    details       JSONB       NOT NULL DEFAULT '{}'::jsonb,
    created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_audit_log_restaurant_time ON audit_log (restaurant_id, created_at DESC);
CREATE INDEX idx_audit_log_entity ON audit_log (entity_type, entity_id);
CREATE INDEX idx_audit_log_action ON audit_log (restaurant_id, action, created_at DESC);
