-- Retry scheduling only. Never grants upload, completion or deletion rights.
CREATE TABLE IF NOT EXISTS archive_scan_retries (
  source_key TEXT PRIMARY KEY REFERENCES archive_scan_items(source_key) ON DELETE CASCADE,
  offered_at INTEGER NOT NULL
);
