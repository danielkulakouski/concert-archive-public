-- Non-destructive migration progress. Capture-date cursor is only valid for
-- chronological batches; a short overlap is handled by source-key deduplication.
CREATE TABLE IF NOT EXISTS archive_scan_items (
  source_key TEXT PRIMARY KEY CHECK(length(source_key)=64 AND source_key NOT GLOB '*[^0-9a-f]*'),
  recorded_at TEXT NOT NULL,
  frame_sha256 TEXT NOT NULL,
  model_revision TEXT NOT NULL,
  outcome TEXT NOT NULL CHECK(outcome IN ('pending','non_concert','uncertain','failed','archived','oversized')),
  media_sha256 TEXT REFERENCES archive_media(sha256),
  completed_at INTEGER,
  FOREIGN KEY(frame_sha256,model_revision) REFERENCES archive_ai_claims(frame_sha256,model_revision),
  CHECK((outcome='pending' AND completed_at IS NULL) OR (outcome<>'pending' AND completed_at IS NOT NULL)),
  CHECK((outcome='archived' AND media_sha256 IS NOT NULL) OR (outcome<>'archived' AND media_sha256 IS NULL))
);
CREATE INDEX IF NOT EXISTS archive_scan_cursor ON archive_scan_items(outcome,recorded_at);
CREATE TRIGGER IF NOT EXISTS scan_evidence_insert
BEFORE INSERT ON archive_scan_items
BEGIN
  SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM archive_ai_claims a WHERE a.frame_sha256=NEW.frame_sha256 AND a.model_revision=NEW.model_revision AND ((NEW.outcome='pending' AND a.decision='concert') OR NEW.outcome=a.decision)) THEN RAISE(ABORT,'scan_evidence_required') END;
END;
CREATE TRIGGER IF NOT EXISTS scan_transition
BEFORE UPDATE ON archive_scan_items
BEGIN
  SELECT CASE WHEN OLD.outcome<>'pending' OR NEW.outcome NOT IN ('archived','oversized') OR OLD.source_key<>NEW.source_key OR OLD.recorded_at<>NEW.recorded_at OR OLD.frame_sha256<>NEW.frame_sha256 OR OLD.model_revision<>NEW.model_revision THEN RAISE(ABORT,'immutable_scan_checkpoint') END;
  SELECT CASE WHEN NEW.outcome='archived' AND NOT EXISTS(
    SELECT 1 FROM archive_media m JOIN archive_recovery_receipts r ON r.sha256=m.sha256
    WHERE m.sha256=NEW.media_sha256 AND m.state IN ('md5_verified','sha256_verified')) THEN RAISE(ABORT,'recovery_confirmation_required') END;
END;
CREATE TRIGGER IF NOT EXISTS retain_scan_checkpoint
BEFORE DELETE ON archive_scan_items BEGIN SELECT RAISE(ABORT,'immutable_scan_checkpoint'); END;
