-- A batch start closes the previous read window. Only its final unpaired
-- preview is a candidate. A cancellation or lost response can look identical.
CREATE TABLE IF NOT EXISTS archive_read_windows (
  model_revision TEXT PRIMARY KEY,
  last_trace INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS archive_read_holds (
  source_key TEXT PRIMARY KEY REFERENCES archive_scan_items(source_key),
  retry_after INTEGER NOT NULL,
  reason TEXT NOT NULL CHECK(reason IN ('confirmed_unreadable','interrupted_read'))
);
CREATE TRIGGER IF NOT EXISTS close_read_window AFTER UPDATE ON archive_read_windows
WHEN NEW.last_trace>OLD.last_trace
BEGIN
  INSERT INTO archive_read_holds(source_key,retry_after,reason)
  SELECT t.source_key,unixepoch()+86400,'interrupted_read'
  FROM archive_scan_trace t JOIN archive_scan_items s ON s.source_key=t.source_key
  WHERE t.id=NEW.last_trace AND s.model_revision=NEW.model_revision
    AND t.stage='preview_ready' AND s.outcome='pending'
  ON CONFLICT(source_key) DO UPDATE SET retry_after=excluded.retry_after,reason=excluded.reason
    WHERE archive_read_holds.retry_after<=unixepoch();
END;
CREATE TRIGGER IF NOT EXISTS release_read_hold AFTER INSERT ON archive_scan_trace
WHEN NEW.stage='init_received'
BEGIN
  DELETE FROM archive_read_holds WHERE source_key=NEW.source_key;
END;
CREATE TRIGGER IF NOT EXISTS finish_read_hold AFTER UPDATE OF outcome ON archive_scan_items
WHEN NEW.outcome<>'pending'
BEGIN
  DELETE FROM archive_read_holds WHERE source_key=NEW.source_key;
END;
