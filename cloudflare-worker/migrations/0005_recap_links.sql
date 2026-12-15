-- Migration 0005: Interactive Public Trip Recap Links (Strict Whitelist + Revocable Token)
CREATE TABLE IF NOT EXISTS trip_recap_links (
  token TEXT PRIMARY KEY,
  channel TEXT NOT NULL,
  owner_user_id TEXT NOT NULL,
  title TEXT NOT NULL DEFAULT '',
  allowed_journal_ids TEXT NOT NULL DEFAULT '[]',
  allowed_media_ids TEXT NOT NULL DEFAULT '[]',
  show_flight_map INTEGER NOT NULL DEFAULT 1,
  show_place_timeline INTEGER NOT NULL DEFAULT 1,
  revoked INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_trip_recap_channel ON trip_recap_links (channel);
