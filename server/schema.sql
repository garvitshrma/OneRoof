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

-- How many people use oneroof: one row per computer per day. `install` is a
-- random number made by oneroof on that computer; nothing else is kept.
CREATE TABLE IF NOT EXISTS hellos (
  day TEXT NOT NULL,      -- 2026-12-31 (UTC)
  install TEXT NOT NULL,
  version TEXT NOT NULL,  -- 1.4.1
  PRIMARY KEY (day, install)
);

-- The first day each computer said hello (new people per day)
CREATE TABLE IF NOT EXISTS installs (
  install TEXT PRIMARY KEY,
  first_day TEXT NOT NULL
);
