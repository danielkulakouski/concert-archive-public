-- Scan progress is scoped to the configured visual classifier revision.
CREATE INDEX IF NOT EXISTS archive_scan_revision_progress
ON archive_scan_items(model_revision,outcome,recorded_at);
