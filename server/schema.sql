-- One row per GitHub user per day (user 0 = everyone together)
CREATE TABLE IF NOT EXISTS usage (
  day TEXT NOT NULL,      -- 2026-12-29 (UTC)
  user_id INTEGER NOT NULL,
  notes INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (day, user_id)
);
