-- Apply once with archive writes paused. Preserve usage and operator settings.
CREATE TABLE archive_api_requests_new (
  utc_day TEXT PRIMARY KEY,
  count INTEGER NOT NULL CHECK(count BETWEEN 1 AND 1500)
);
INSERT INTO archive_api_requests_new SELECT utc_day,count FROM archive_api_requests;
DROP TABLE archive_api_requests;
ALTER TABLE archive_api_requests_new RENAME TO archive_api_requests;

CREATE TABLE archive_download_requests_new (
  utc_day TEXT PRIMARY KEY,
  count INTEGER NOT NULL CHECK(count BETWEEN 1 AND 30)
);
INSERT INTO archive_download_requests_new SELECT utc_day,count FROM archive_download_requests;
DROP TABLE archive_download_requests;
ALTER TABLE archive_download_requests_new RENAME TO archive_download_requests;

-- The legacy reserved_neurons field is fixed at 100. Count claims instead.
DROP TRIGGER enforce_ai_budget;
CREATE TRIGGER enforce_ai_budget BEFORE INSERT ON archive_ai_claims
WHEN NOT EXISTS(SELECT 1 FROM archive_ai_claims WHERE frame_sha256=NEW.frame_sha256 AND model_revision=NEW.model_revision)
BEGIN
  SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM archive_controls WHERE id=1 AND ai_enabled=1)
    THEN RAISE(ABORT,'ai_disabled') END;
  SELECT CASE WHEN ((SELECT COUNT(*) FROM archive_ai_claims WHERE utc_day=NEW.utc_day)+1)*20
    > (SELECT ai_daily_neurons FROM archive_controls WHERE id=1)
    THEN RAISE(ABORT,'daily_ai_budget_exceeded') END;
END;
