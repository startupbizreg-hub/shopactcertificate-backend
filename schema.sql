-- ════════════════════════════════════════════════════════════════
-- shopactcertificate.com — database schema
-- PostgreSQL 14+ recommended
-- ════════════════════════════════════════════════════════════════

-- ─── Applications ──────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS applications (
  id                  VARCHAR(20)  PRIMARY KEY,
  app_type            VARCHAR(50)  NOT NULL,
  business_name       VARCHAR(255) NOT NULL,
  state               VARCHAR(100),
  address             TEXT,
  city                VARCHAR(100),
  pincode             VARCHAR(6),
  org_type            VARCHAR(100),
  commence_date       DATE,
  ownership           VARCHAR(50),
  male_workers        INTEGER      DEFAULT 0,
  female_workers      INTEGER      DEFAULT 0,
  nature              TEXT,
  employer_name       VARCHAR(255),
  employer_address    TEXT,
  employer_city       VARCHAR(100),
  employer_pincode    VARCHAR(6),
  residence_since     DATE,
  dob                 DATE,
  email               VARCHAR(255),
  mobile              VARCHAR(15),
  alt_mobile          VARCHAR(15),
  services            JSONB        DEFAULT '[]'::jsonb,
  total_amount        INTEGER      NOT NULL,
  status              VARCHAR(20)  DEFAULT 'pending'
                                   CHECK (status IN ('pending','review','submitted','completed','rejected')),
  razorpay_order_id   VARCHAR(50),
  razorpay_payment_id VARCHAR(50),
  payment_status      VARCHAR(20)  DEFAULT 'created'
                                   CHECK (payment_status IN ('created','authorized','captured','failed','refunded')),
  created_at          TIMESTAMPTZ  DEFAULT NOW(),
  updated_at          TIMESTAMPTZ  DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_apps_status     ON applications(status);
CREATE INDEX IF NOT EXISTS idx_apps_created    ON applications(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_apps_email      ON applications(email);
CREATE INDEX IF NOT EXISTS idx_apps_mobile     ON applications(mobile);
CREATE INDEX IF NOT EXISTS idx_apps_order      ON applications(razorpay_order_id);
CREATE INDEX IF NOT EXISTS idx_apps_payment    ON applications(payment_status);

-- ─── Admin users ───────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS admin_users (
  id            SERIAL       PRIMARY KEY,
  email         VARCHAR(255) UNIQUE NOT NULL,
  password_hash VARCHAR(255) NOT NULL,
  name          VARCHAR(255),
  role          VARCHAR(20)  DEFAULT 'admin' CHECK (role IN ('admin','super_admin','staff')),
  is_active     BOOLEAN      DEFAULT TRUE,
  last_login    TIMESTAMPTZ,
  created_at    TIMESTAMPTZ  DEFAULT NOW()
);

-- ─── Audit: status change history ──────────────────────────────
CREATE TABLE IF NOT EXISTS status_history (
  id             SERIAL      PRIMARY KEY,
  application_id VARCHAR(20) REFERENCES applications(id) ON DELETE CASCADE,
  from_status    VARCHAR(20),
  to_status      VARCHAR(20),
  changed_by     INTEGER     REFERENCES admin_users(id),
  changed_at     TIMESTAMPTZ DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_history_app ON status_history(application_id);

-- ─── Internal staff notes ──────────────────────────────────────
CREATE TABLE IF NOT EXISTS notes (
  id             SERIAL      PRIMARY KEY,
  application_id VARCHAR(20) REFERENCES applications(id) ON DELETE CASCADE,
  text           TEXT        NOT NULL,
  added_by       INTEGER     REFERENCES admin_users(id),
  created_at     TIMESTAMPTZ DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_notes_app ON notes(application_id);

-- ─── Razorpay webhook log (for debugging & reconciliation) ─────
CREATE TABLE IF NOT EXISTS webhook_log (
  id          SERIAL       PRIMARY KEY,
  event       VARCHAR(50),
  payload     JSONB,
  signature   VARCHAR(255),
  verified    BOOLEAN,
  received_at TIMESTAMPTZ  DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_webhook_event ON webhook_log(event);
CREATE INDEX IF NOT EXISTS idx_webhook_received ON webhook_log(received_at DESC);

-- ─── Auto-update updated_at on applications ────────────────────
CREATE OR REPLACE FUNCTION trg_set_updated_at()
RETURNS TRIGGER AS $$
BEGIN
  NEW.updated_at = NOW();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS applications_updated_at ON applications;
CREATE TRIGGER applications_updated_at
  BEFORE UPDATE ON applications
  FOR EACH ROW
  EXECUTE FUNCTION trg_set_updated_at();
