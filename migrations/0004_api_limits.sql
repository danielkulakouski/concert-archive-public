-- Bound authenticated application API traffic, independent of upload and AI budgets.
CREATE TABLE IF NOT EXISTS archive_api_requests (
  utc_day TEXT PRIMARY KEY,
  count INTEGER NOT NULL CHECK(count BETWEEN 1 AND 500)
);

