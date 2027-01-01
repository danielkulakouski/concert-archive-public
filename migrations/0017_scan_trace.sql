-- Keep only recent transitions. Join the private scan table for capture time and current outcome.
CREATE TABLE IF NOT EXISTS archive_scan_trace (
  id INTEGER PRIMARY KEY,
  source_key TEXT NOT NULL REFERENCES archive_scan_items(source_key),
  stage TEXT NOT NULL CHECK(stage IN ('preview_ready','init_received')),
  seen_at INTEGER NOT NULL DEFAULT (unixepoch())
);
CREATE TRIGGER IF NOT EXISTS trim_scan_trace AFTER INSERT ON archive_scan_trace
BEGIN
  DELETE FROM archive_scan_trace WHERE id<=NEW.id-64;
END;
