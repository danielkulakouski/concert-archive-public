-- Client recovery attestations are separate from R2-native server checksum state.
CREATE TABLE IF NOT EXISTS archive_recovery_challenges (
  id TEXT PRIMARY KEY CHECK(length(id)=36),
  sha256 TEXT NOT NULL REFERENCES archive_media(sha256),
  object_version TEXT NOT NULL CHECK(length(object_version) BETWEEN 1 AND 128),
  issued_at INTEGER NOT NULL DEFAULT (unixepoch())
);
CREATE TABLE IF NOT EXISTS archive_recovery_receipts (
  id TEXT PRIMARY KEY,
  sha256 TEXT NOT NULL REFERENCES archive_media(sha256),
  recovered_sha256 TEXT NOT NULL CHECK(recovered_sha256=sha256),
  method TEXT NOT NULL CHECK(method IN ('owner_manual_confirmation','shortcut_download')),
  object_version TEXT,
  challenge_id TEXT UNIQUE REFERENCES archive_recovery_challenges(id),
  confirmed_at INTEGER NOT NULL DEFAULT (unixepoch()),
  CHECK((method='owner_manual_confirmation' AND challenge_id IS NULL) OR
    (method='shortcut_download' AND challenge_id IS NOT NULL AND object_version IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS recovery_receipts_sha ON archive_recovery_receipts(sha256,confirmed_at);
CREATE TRIGGER IF NOT EXISTS recovery_receipt_verified
BEFORE INSERT ON archive_recovery_receipts
BEGIN
  SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM archive_media WHERE sha256=NEW.sha256 AND state IN ('md5_verified','sha256_verified')) THEN RAISE(ABORT,'media_not_verified') END;
  SELECT CASE WHEN NEW.method='shortcut_download' AND NOT EXISTS(
    SELECT 1 FROM archive_recovery_challenges WHERE id=NEW.challenge_id AND sha256=NEW.sha256 AND object_version=NEW.object_version
    AND issued_at>=unixepoch()-3600) THEN RAISE(ABORT,'recovery_challenge_unavailable') END;
END;
-- These records are audit-only. No endpoint grants source deletion permission.
CREATE TRIGGER IF NOT EXISTS immutable_recovery_receipt_update
BEFORE UPDATE ON archive_recovery_receipts BEGIN SELECT RAISE(ABORT,'immutable_recovery_receipt'); END;
CREATE TRIGGER IF NOT EXISTS immutable_recovery_receipt_delete
BEFORE DELETE ON archive_recovery_receipts BEGIN SELECT RAISE(ABORT,'immutable_recovery_receipt'); END;
-- Future gallery request limits, independently of the Shortcut API.
CREATE TABLE IF NOT EXISTS archive_gallery_requests (
  utc_day TEXT PRIMARY KEY,
  count INTEGER NOT NULL CHECK(count BETWEEN 1 AND 600)
);
