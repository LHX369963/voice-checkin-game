-- AI-created: company=OpenAI; model=GPT-6; agent=Codex; date=2026-10-04
CREATE TABLE IF NOT EXISTS dashboard_snapshot (
  repository TEXT PRIMARY KEY,
  payload TEXT NOT NULL,
  synced_at TEXT NOT NULL
);
