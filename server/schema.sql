-- One row per GitHub user per day (user 0 = everyone together)
CREATE TABLE IF NOT EXISTS usage (
  day TEXT NOT NULL,      -- 2026-12-29 (UTC)
  user_id INTEGER NOT NULL,
  notes INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (day, user_id)
);

-- Vercel: a connection started in oneroof, waiting to be claimed (15 minutes)
CREATE TABLE IF NOT EXISTS vercel_pending (
  state TEXT PRIMARY KEY,
  installation_id TEXT NOT NULL,
  team_id TEXT,
  created_at INTEGER NOT NULL
);

-- Vercel: which installation belongs to which GitHub user (no tokens stored)
CREATE TABLE IF NOT EXISTS vercel_installs (
  user_id INTEGER PRIMARY KEY,
  installation_id TEXT NOT NULL,
  team_id TEXT
);
