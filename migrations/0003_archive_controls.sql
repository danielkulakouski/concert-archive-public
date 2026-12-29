-- Production controls: disabled by default. All reservations include both pilot slots.
-- No application route should mutate controls, release reserved bytes or delete data.
CREATE TABLE IF NOT EXISTS archive_controls (
  id INTEGER PRIMARY KEY CHECK(id=1),
  capacity_bytes INTEGER NOT NULL DEFAULT 100000000000 CHECK(capacity_bytes BETWEEN 1 AND 100000000000),
  uploads_enabled INTEGER NOT NULL DEFAULT 0 CHECK(uploads_enabled IN (0,1)),
  ai_enabled INTEGER NOT NULL DEFAULT 0 CHECK(ai_enabled IN (0,1)),
  -- 100 neurons per accepted inference, max 50/day. Conservative model-context bound.
  ai_daily_neurons INTEGER NOT NULL DEFAULT 1000 CHECK(ai_daily_neurons BETWEEN 0 AND 5000),
  upload_daily_requests INTEGER NOT NULL DEFAULT 3 CHECK(upload_daily_requests BETWEEN 0 AND 40),
  upload_daily_bytes INTEGER NOT NULL DEFAULT 2000000000 CHECK(upload_daily_bytes BETWEEN 0 AND 10000000000)
);
INSERT OR IGNORE INTO archive_controls(id) VALUES(1);

CREATE TABLE IF NOT EXISTS archive_media (
  sha256 TEXT PRIMARY KEY CHECK(length(sha256)=64 AND sha256 NOT GLOB '*[^0-9a-f]*'),
  md5 TEXT NOT NULL CHECK(length(md5)=32 AND md5 NOT GLOB '*[^0-9a-f]*'),
  size INTEGER NOT NULL CHECK(size BETWEEN 1 AND 5000000000),
  filename TEXT NOT NULL CHECK(length(filename) BETWEEN 1 AND 255),
  recorded_at TEXT NOT NULL,
  mime TEXT NOT NULL CHECK(mime IN ('video/quicktime','video/mp4','application/octet-stream')),
  -- Worker derives the R2 key archive/<sha256>; user never supplies an arbitrary key.
  state TEXT NOT NULL DEFAULT 'reserved' CHECK(state IN ('reserved','integrity_failed','md5_verified','sha256_verified')),
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  verified_at INTEGER
);
CREATE VIEW IF NOT EXISTS archive_capacity AS
SELECT c.capacity_bytes,
       COALESCE((SELECT SUM(size) FROM pilot_slot),0)+COALESCE((SELECT SUM(size) FROM pilot_local_slot),0) AS pilot_reserved_bytes,
       COALESCE((SELECT SUM(size) FROM archive_media),0) AS production_reserved_bytes,
       COALESCE((SELECT SUM(size) FROM archive_media WHERE state IN ('md5_verified','sha256_verified')),0) AS production_verified_bytes
FROM archive_controls c WHERE c.id=1;

CREATE TRIGGER IF NOT EXISTS reserve_archive_capacity
BEFORE INSERT ON archive_media
WHEN NOT EXISTS(SELECT 1 FROM archive_media WHERE sha256=NEW.sha256)
BEGIN
  SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM archive_controls WHERE id=1 AND uploads_enabled=1) THEN RAISE(ABORT,'uploads_disabled') END;
  SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM archive_capacity WHERE pilot_reserved_bytes + production_reserved_bytes + NEW.size <= capacity_bytes) THEN RAISE(ABORT,'archive_capacity_exceeded') END;
END;
CREATE TRIGGER IF NOT EXISTS immutable_archive_bytes
BEFORE UPDATE OF sha256,md5,size ON archive_media
WHEN OLD.sha256<>NEW.sha256 OR OLD.md5<>NEW.md5 OR OLD.size<>NEW.size
BEGIN SELECT RAISE(ABORT,'immutable_reservation'); END;
CREATE TRIGGER IF NOT EXISTS retain_archive_reservation
BEFORE DELETE ON archive_media
BEGIN SELECT RAISE(ABORT,'reservation_release_requires_admin_reconciliation'); END;

CREATE TABLE IF NOT EXISTS archive_upload_attempts (
  id TEXT PRIMARY KEY CHECK(length(id) BETWEEN 16 AND 64),
  sha256 TEXT NOT NULL REFERENCES archive_media(sha256),
  issued_at INTEGER NOT NULL DEFAULT (unixepoch()),
  utc_day TEXT GENERATED ALWAYS AS (date(issued_at,'unixepoch')) STORED
);
CREATE INDEX IF NOT EXISTS archive_attempts_day ON archive_upload_attempts(utc_day);
CREATE INDEX IF NOT EXISTS archive_attempts_media ON archive_upload_attempts(sha256,issued_at);
CREATE TRIGGER IF NOT EXISTS enforce_upload_attempt_budget
BEFORE INSERT ON archive_upload_attempts
BEGIN
  SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM archive_controls WHERE id=1 AND uploads_enabled=1) THEN RAISE(ABORT,'uploads_disabled') END;
  SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM archive_media WHERE sha256=NEW.sha256 AND state='reserved') THEN RAISE(ABORT,'not_uploadable') END;
  SELECT CASE WHEN (SELECT COUNT(*) FROM archive_upload_attempts WHERE utc_day=NEW.utc_day) >= (SELECT upload_daily_requests FROM archive_controls WHERE id=1) THEN RAISE(ABORT,'daily_upload_requests') END;
  SELECT CASE WHEN COALESCE((SELECT SUM(m.size) FROM archive_upload_attempts a JOIN archive_media m ON m.sha256=a.sha256 WHERE a.utc_day=NEW.utc_day),0) + (SELECT size FROM archive_media WHERE sha256=NEW.sha256) > (SELECT upload_daily_bytes FROM archive_controls WHERE id=1) THEN RAISE(ABORT,'daily_upload_bytes') END;
  SELECT CASE WHEN (SELECT COUNT(*) FROM archive_upload_attempts WHERE sha256=NEW.sha256 AND utc_day=NEW.utc_day)>=2 OR (SELECT COUNT(*) FROM archive_upload_attempts WHERE sha256=NEW.sha256)>=5 THEN RAISE(ABORT,'file_retry_limit') END;
  SELECT CASE WHEN EXISTS(SELECT 1 FROM archive_upload_attempts WHERE sha256=NEW.sha256 AND issued_at>=NEW.issued_at-900) THEN RAISE(ABORT,'upload_cooldown') END;
END;

-- Only thumbnail digests and decisions; do not store non-concert image bytes.
-- Claim before inference, never retry a pending claim automatically. Failed claims
-- count against daily budget; provider's Free plan also enforces account-wide limit.
CREATE TABLE IF NOT EXISTS archive_ai_claims (
  frame_sha256 TEXT NOT NULL CHECK(length(frame_sha256)=64 AND frame_sha256 NOT GLOB '*[^0-9a-f]*'),
  model_revision TEXT NOT NULL CHECK(length(model_revision) BETWEEN 1 AND 128),
  claimed_at INTEGER NOT NULL DEFAULT (unixepoch()),
  utc_day TEXT GENERATED ALWAYS AS (date(claimed_at,'unixepoch')) STORED,
  reserved_neurons INTEGER NOT NULL DEFAULT 100 CHECK(reserved_neurons=100),
  decision TEXT NOT NULL DEFAULT 'pending' CHECK(decision IN ('pending','concert','non_concert','uncertain','failed')),
  probability REAL CHECK(probability IS NULL OR probability BETWEEN 0 AND 1),
  PRIMARY KEY(frame_sha256,model_revision)
);
CREATE INDEX IF NOT EXISTS archive_ai_day ON archive_ai_claims(utc_day);
CREATE TRIGGER IF NOT EXISTS enforce_ai_budget
BEFORE INSERT ON archive_ai_claims
WHEN NOT EXISTS(SELECT 1 FROM archive_ai_claims WHERE frame_sha256=NEW.frame_sha256 AND model_revision=NEW.model_revision)
BEGIN
  SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM archive_controls WHERE id=1 AND ai_enabled=1) THEN RAISE(ABORT,'ai_disabled') END;
  SELECT CASE WHEN COALESCE((SELECT SUM(reserved_neurons) FROM archive_ai_claims WHERE utc_day=NEW.utc_day),0)+NEW.reserved_neurons > (SELECT ai_daily_neurons FROM archive_controls WHERE id=1) THEN RAISE(ABORT,'daily_ai_budget_exceeded') END;
END;

