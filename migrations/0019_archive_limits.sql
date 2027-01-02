-- Apply once before deploying the higher Worker cap. Keep the old counters for rollback.
ALTER TABLE archive_api_requests RENAME TO archive_api_requests_before_0019;
CREATE TABLE archive_api_requests (
  utc_day TEXT PRIMARY KEY,
  count INTEGER NOT NULL CHECK(count BETWEEN 1 AND 5000)
);
INSERT INTO archive_api_requests SELECT utc_day,count FROM archive_api_requests_before_0019;

-- Existing installations keep their old estimate until explicitly changed.
ALTER TABLE archive_controls ADD COLUMN preview_estimate INTEGER NOT NULL DEFAULT 20 CHECK(preview_estimate IN (5,20));
DROP TRIGGER enforce_ai_budget;
CREATE TRIGGER enforce_ai_budget BEFORE INSERT ON archive_ai_claims
WHEN NOT EXISTS(SELECT 1 FROM archive_ai_claims WHERE frame_sha256=NEW.frame_sha256 AND model_revision=NEW.model_revision)
BEGIN
  SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM archive_controls WHERE id=1 AND ai_enabled=1)
    THEN RAISE(ABORT,'ai_disabled') END;
  SELECT CASE WHEN (SELECT COUNT(*) FROM archive_ai_claims WHERE utc_day=NEW.utc_day)
    >= (SELECT ai_daily_neurons / preview_estimate FROM archive_controls WHERE id=1)
    THEN RAISE(ABORT,'daily_ai_budget_exceeded') END;
END;
