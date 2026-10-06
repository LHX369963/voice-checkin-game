-- AI-created: company=OpenAI; model=GPT-6; agent=Codex; date=2026-10-04
CREATE TABLE IF NOT EXISTS dashboard_snapshot (
  repository TEXT PRIMARY KEY,
  payload TEXT NOT NULL,
  synced_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS service_state (
  service_id TEXT PRIMARY KEY,
  status TEXT NOT NULL,
  first_checked_at TEXT NOT NULL,
  last_checked_at TEXT NOT NULL,
  last_ok INTEGER NOT NULL,
  last_status_code INTEGER,
  last_latency_ms INTEGER,
  last_error TEXT,
  total_checks INTEGER NOT NULL DEFAULT 0,
  ok_checks INTEGER NOT NULL DEFAULT 0,
  total_up_ms INTEGER NOT NULL DEFAULT 0,
  total_down_ms INTEGER NOT NULL DEFAULT 0,
  failure_count INTEGER NOT NULL DEFAULT 0,
  recovered_count INTEGER NOT NULL DEFAULT 0,
  open_incident_id INTEGER
);

CREATE TABLE IF NOT EXISTS service_daily (
  service_id TEXT NOT NULL,
  day TEXT NOT NULL,
  total_checks INTEGER NOT NULL DEFAULT 0,
  ok_checks INTEGER NOT NULL DEFAULT 0,
  total_latency_ms INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (service_id, day)
);

CREATE TABLE IF NOT EXISTS service_incidents (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  service_id TEXT NOT NULL,
  started_at TEXT NOT NULL,
  resolved_at TEXT,
  duration_ms INTEGER NOT NULL DEFAULT 0,
  reason TEXT
);

CREATE INDEX IF NOT EXISTS idx_service_incidents_started ON service_incidents (started_at DESC);
