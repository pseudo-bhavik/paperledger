-- PaperLedger Beta — Diagnostic Reports & Rate Limits (v2 Approved + 3 Conditions)
-- Privacy invariant: zero IP addresses, zero statement data, zero raw text stored in any table.

CREATE TABLE IF NOT EXISTS diagnostic_reports (
  report_id UUID NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('conversion_report', 'layout_skeleton', 'tally_feedback')),
  revision INTEGER NOT NULL DEFAULT 1 CHECK (revision >= 1),
  trigger TEXT,
  consent_version TEXT NOT NULL,
  app_version TEXT NOT NULL,
  parser_version TEXT,
  release_id TEXT,
  bank_id TEXT,
  layout_fingerprint TEXT,
  outcome TEXT CHECK (outcome IS NULL OR outcome IN ('success', 'failed', 'cancelled')),
  primary_error_code TEXT,
  verified_edited_total INTEGER NOT NULL DEFAULT 0 CHECK (verified_edited_total >= 0),
  auto_heals_reverted_total INTEGER NOT NULL DEFAULT 0 CHECK (auto_heals_reverted_total >= 0),
  all_flagged_confirmed BOOLEAN,
  payload JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at TIMESTAMPTZ NOT NULL DEFAULT (NOW() + INTERVAL '90 days'),
  PRIMARY KEY (report_id, kind)
);

CREATE INDEX IF NOT EXISTS idx_diag_expires
  ON diagnostic_reports (expires_at);

CREATE INDEX IF NOT EXISTS idx_diag_priority_failures
  ON diagnostic_reports (verified_edited_total DESC, auto_heals_reverted_total DESC, updated_at DESC)
  WHERE kind = 'conversion_report' AND (verified_edited_total > 0 OR auto_heals_reverted_total > 0);

CREATE INDEX IF NOT EXISTS idx_diag_group
  ON diagnostic_reports (kind, bank_id, app_version, primary_error_code);

CREATE INDEX IF NOT EXISTS idx_diag_fingerprint
  ON diagnostic_reports (layout_fingerprint)
  WHERE kind = 'layout_skeleton' AND layout_fingerprint IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_diag_created_day
  ON diagnostic_reports (created_at);

-- Ephemeral Postgres-backed rate limiting & admin login lockout (zero IP addresses stored).
-- Submission buckets use a daily-rotated HMAC key; purged after window expiry.
CREATE TABLE IF NOT EXISTS rate_limits (
  bucket_key TEXT PRIMARY KEY,
  hit_count INTEGER NOT NULL DEFAULT 0,
  window_reset_at TIMESTAMPTZ NOT NULL,
  locked_until TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_rate_limits_window
  ON rate_limits (window_reset_at);
