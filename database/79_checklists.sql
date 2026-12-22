-- ============================================================================
-- RMan — 79_checklists.sql
-- قوائم الافتتاح والإغلاق (borrowed from URY's POS checklist).
--
-- القواعد:
--   * قالب واحد لكل نوع لكل مطعم (opening / closing)، وبنوده في checklist_items.
--   * كل وردية لها تشغيل (run) لكل نوع: checklist_runs، ونسخة من البنود في
--     checklist_run_items. النسخة لقطة: تعديل القالب لاحقًا لا يغيّر سجلًا قديمًا.
--   * is_mandatory يُتحقَّق منه في الخادم: إغلاق الوردية يُرفض إذا بقي بند
--     إلزامي غير معلَّم في قائمة الإغلاق.
--   * لا مطعم بلا قوالب: القالبان يُنشآن عند أول قراءة، وبنود فارغة = لا بوابة.
-- ============================================================================

CREATE TABLE IF NOT EXISTS checklists (
    id            UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
    restaurant_id UUID        NOT NULL REFERENCES restaurants (id) ON DELETE CASCADE,
    kind          TEXT        NOT NULL CHECK (kind IN ('opening', 'closing')),
    is_active     BOOLEAN     NOT NULL DEFAULT TRUE,
    created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_checklists_kind
    ON checklists (restaurant_id, kind);

CREATE TABLE IF NOT EXISTS checklist_items (
    id           UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
    checklist_id UUID        NOT NULL REFERENCES checklists (id) ON DELETE CASCADE,
    label        TEXT        NOT NULL CHECK (length(btrim(label)) > 0),
    label_en     TEXT,
    is_mandatory BOOLEAN     NOT NULL DEFAULT FALSE,
    is_active    BOOLEAN     NOT NULL DEFAULT TRUE,
    sort_order   INTEGER     NOT NULL DEFAULT 0,
    created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_checklist_items_list
    ON checklist_items (checklist_id, is_active, sort_order);

CREATE TABLE IF NOT EXISTS checklist_runs (
    id            UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
    restaurant_id UUID        NOT NULL REFERENCES restaurants (id) ON DELETE CASCADE,
    shift_id      UUID        NOT NULL REFERENCES shifts (id) ON DELETE CASCADE,
    checklist_id  UUID        REFERENCES checklists (id) ON DELETE SET NULL,
    kind          TEXT        NOT NULL CHECK (kind IN ('opening', 'closing')),
    status        TEXT        NOT NULL DEFAULT 'open'
                  CHECK (status IN ('open', 'complete')),
    started_by    UUID        REFERENCES staff (id) ON DELETE SET NULL,
    completed_by  UUID        REFERENCES staff (id) ON DELETE SET NULL,
    completed_at  TIMESTAMPTZ,
    created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- وردية واحدة لها تشغيل واحد لكل نوع: إعادة الطلب تُرجع نفس السجل.
CREATE UNIQUE INDEX IF NOT EXISTS uq_checklist_runs_shift_kind
    ON checklist_runs (shift_id, kind);

CREATE INDEX IF NOT EXISTS idx_checklist_runs_restaurant
    ON checklist_runs (restaurant_id, created_at DESC);

CREATE TABLE IF NOT EXISTS checklist_run_items (
    id           UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
    run_id       UUID        NOT NULL REFERENCES checklist_runs (id) ON DELETE CASCADE,
    item_id      UUID        REFERENCES checklist_items (id) ON DELETE SET NULL,
    label        TEXT        NOT NULL CHECK (length(btrim(label)) > 0),
    is_mandatory BOOLEAN     NOT NULL DEFAULT FALSE,
    is_checked   BOOLEAN     NOT NULL DEFAULT FALSE,
    remarks      TEXT,
    checked_by   UUID        REFERENCES staff (id) ON DELETE SET NULL,
    checked_at   TIMESTAMPTZ,
    sort_order   INTEGER     NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_checklist_run_items_run
    ON checklist_run_items (run_id, sort_order);

DROP TRIGGER IF EXISTS trg_checklists_updated_at ON checklists;
CREATE TRIGGER trg_checklists_updated_at BEFORE UPDATE ON checklists
    FOR EACH ROW EXECUTE FUNCTION set_updated_at();

DROP TRIGGER IF EXISTS trg_checklist_items_updated_at ON checklist_items;
CREATE TRIGGER trg_checklist_items_updated_at BEFORE UPDATE ON checklist_items
    FOR EACH ROW EXECUTE FUNCTION set_updated_at();

DROP TRIGGER IF EXISTS trg_checklist_runs_updated_at ON checklist_runs;
CREATE TRIGGER trg_checklist_runs_updated_at BEFORE UPDATE ON checklist_runs
    FOR EACH ROW EXECUTE FUNCTION set_updated_at();
