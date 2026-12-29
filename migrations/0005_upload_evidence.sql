-- Tie reservations to an actual affirmative classification; keep evidence immutable.
CREATE TABLE IF NOT EXISTS archive_media_evidence (
  sha256 TEXT PRIMARY KEY REFERENCES archive_media(sha256),
  frame_sha256 TEXT NOT NULL,
  model_revision TEXT NOT NULL,
  FOREIGN KEY(frame_sha256,model_revision) REFERENCES archive_ai_claims(frame_sha256,model_revision)
);
CREATE TRIGGER IF NOT EXISTS require_concert_evidence
BEFORE INSERT ON archive_media_evidence
BEGIN
  SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM archive_ai_claims WHERE frame_sha256=NEW.frame_sha256 AND model_revision=NEW.model_revision AND decision='concert' AND probability>=0.95) THEN RAISE(ABORT,'concert_evidence_required') END;
END;
CREATE TRIGGER IF NOT EXISTS require_upload_evidence
BEFORE INSERT ON archive_upload_attempts
BEGIN
  SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM archive_media_evidence WHERE sha256=NEW.sha256) THEN RAISE(ABORT,'concert_evidence_required') END;
END;
CREATE TRIGGER IF NOT EXISTS immutable_media_evidence
BEFORE UPDATE ON archive_media_evidence
BEGIN SELECT RAISE(ABORT,'immutable_evidence'); END;
CREATE TRIGGER IF NOT EXISTS retain_media_evidence
BEFORE DELETE ON archive_media_evidence
BEGIN SELECT RAISE(ABORT,'immutable_evidence'); END;
-- Signed GET is only for retrieval verification; rate limit requests for URLs.
CREATE TABLE IF NOT EXISTS archive_download_requests (
  utc_day TEXT PRIMARY KEY,
  count INTEGER NOT NULL CHECK(count BETWEEN 1 AND 10)
);
