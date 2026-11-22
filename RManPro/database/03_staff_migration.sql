-- ============================================================================
-- RMan — 03_staff_migration.sql
-- ورديات الموظفين (الجَدولة) وسجل الحضور والانصراف.
-- يعتمد على 01_schema.sql (staff, restaurants).
-- ============================================================================

-- ----------------------------------------------------------------------------
-- schedules — جدول ورديات الأسبوع
-- ----------------------------------------------------------------------------
CREATE TABLE schedules (
    id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    restaurant_id UUID        NOT NULL REFERENCES restaurants (id) ON DELETE CASCADE,
    staff_id      UUID        NOT NULL REFERENCES staff (id) ON DELETE CASCADE,
    work_date     DATE        NOT NULL,
    start_time    TIME        NOT NULL,
    end_time      TIME        NOT NULL,
    role          TEXT,
    notes         TEXT,
    created_by    UUID        REFERENCES staff (id) ON DELETE SET NULL,
    created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT schedules_time_range CHECK (end_time > start_time),
    CONSTRAINT schedules_unique_slot UNIQUE (staff_id, work_date, start_time)
);

CREATE INDEX idx_schedules_restaurant_date ON schedules (restaurant_id, work_date);
CREATE INDEX idx_schedules_staff_date ON schedules (staff_id, work_date);

CREATE TRIGGER trg_schedules_updated_at BEFORE UPDATE ON schedules
    FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- ----------------------------------------------------------------------------
-- attendance — الحضور والانصراف (سجل شهري للرواتب)
-- ----------------------------------------------------------------------------
CREATE TABLE attendance (
    id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    restaurant_id UUID        NOT NULL REFERENCES restaurants (id) ON DELETE CASCADE,
    staff_id      UUID        NOT NULL REFERENCES staff (id) ON DELETE CASCADE,
    schedule_id   UUID        REFERENCES schedules (id) ON DELETE SET NULL,
    work_date     DATE        NOT NULL DEFAULT CURRENT_DATE,
    check_in      TIMESTAMPTZ NOT NULL DEFAULT now(),
    check_out     TIMESTAMPTZ,
    status        TEXT        NOT NULL DEFAULT 'present'
                  CHECK (status IN ('present', 'late', 'absent', 'leave')),
    minutes_late  INTEGER     NOT NULL DEFAULT 0 CHECK (minutes_late >= 0),
    notes         TEXT,
    created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT attendance_checkout_after_checkin
        CHECK (check_out IS NULL OR check_out > check_in)
);

CREATE INDEX idx_attendance_restaurant_date ON attendance (restaurant_id, work_date);
CREATE INDEX idx_attendance_staff_date ON attendance (staff_id, work_date);
-- حضور واحد غير مُغلق لكل موظف (يسدّد خطأ تسجيل حضور مزدوج).
CREATE UNIQUE INDEX uq_attendance_open_per_staff
    ON attendance (staff_id) WHERE check_out IS NULL;

CREATE TRIGGER trg_attendance_updated_at BEFORE UPDATE ON attendance
    FOR EACH ROW EXECUTE FUNCTION set_updated_at();
