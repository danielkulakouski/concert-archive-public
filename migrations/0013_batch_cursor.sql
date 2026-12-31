-- Only a chronological batch may acknowledge progress. Existing installations
-- start from the beginning unless seeded with a known safe batch position.
CREATE TABLE IF NOT EXISTS archive_batch_cursor (
 model_revision TEXT PRIMARY KEY,
 recorded_at TEXT NOT NULL
);
