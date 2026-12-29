-- Bounded private diagnostic state; at most one row per known authenticated route.
-- No request/response contents, headers, object identifiers, names, or URLs.
CREATE TABLE IF NOT EXISTS archive_stage_status (
  route TEXT PRIMARY KEY CHECK(route IN ('/api/classify','/api/scan/classify','/api/archive/capacity','/api/scan/next','/api/scan/complete','/api/uploads/init','/api/uploads/status','/api/uploads/download','/api/uploads/confirm-recovery')),
  http_status INTEGER NOT NULL CHECK(http_status BETWEEN 100 AND 599),
  result TEXT NOT NULL CHECK(length(result)<=64),
  invalid_fields TEXT NOT NULL CHECK(length(invalid_fields)<=128),
  updated_at INTEGER NOT NULL
);
