-- Incremental PvP statistics migration. Safe to run on existing deployments.
ALTER TABLE players
  ADD COLUMN IF NOT EXISTS losses INTEGER NOT NULL DEFAULT 0 CHECK (losses >= 0);

CREATE INDEX IF NOT EXISTS idx_matches_room_code_created_at
  ON matches(room_code, created_at DESC);
