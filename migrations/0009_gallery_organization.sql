-- Organize existing verified objects without renaming or moving R2 keys.
-- Owner-editable presentation metadata is separate from integrity/recovery evidence.
CREATE TABLE IF NOT EXISTS archive_concert_folders (
  id TEXT PRIMARY KEY CHECK(length(id)=36),
  name TEXT NOT NULL CHECK(length(name) BETWEEN 1 AND 80),
  artist TEXT NOT NULL DEFAULT '' CHECK(length(artist)<=80),
  auto_day TEXT UNIQUE CHECK(auto_day IS NULL OR (length(auto_day)=10 AND auto_day GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]')),
  created_at INTEGER NOT NULL DEFAULT(unixepoch())
);
CREATE TABLE IF NOT EXISTS archive_gallery_info (
  sha256 TEXT PRIMARY KEY REFERENCES archive_media(sha256),
  capture_day TEXT CHECK(capture_day IS NULL OR (length(capture_day)=10 AND capture_day GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]')),
  override_day TEXT CHECK(override_day IS NULL OR (length(override_day)=10 AND override_day GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]')),
  folder_id TEXT REFERENCES archive_concert_folders(id)
);
CREATE INDEX IF NOT EXISTS gallery_info_folder ON archive_gallery_info(folder_id);
CREATE INDEX IF NOT EXISTS gallery_info_capture_day ON archive_gallery_info(capture_day);
CREATE INDEX IF NOT EXISTS gallery_scan_media ON archive_scan_items(media_sha256) WHERE outcome='archived';
CREATE VIEW IF NOT EXISTS archive_gallery_index AS
WITH dated AS (
  SELECT m.sha256,m.filename,m.size,m.md5,m.recorded_at,m.mime,m.state,m.created_at,
    g.folder_id AS manual_folder_id,g.override_day,
    COALESCE(g.capture_day,NULLIF(substr(m.recorded_at,1,10),''),
      (SELECT substr(s.recorded_at,1,10) FROM archive_scan_items s WHERE s.media_sha256=m.sha256 AND s.outcome='archived' ORDER BY s.recorded_at LIMIT 1)) AS source_day,
    (SELECT method FROM archive_recovery_receipts r WHERE r.sha256=m.sha256 ORDER BY confirmed_at DESC LIMIT 1) AS recovery_method
  FROM archive_media m LEFT JOIN archive_gallery_info g ON g.sha256=m.sha256
  WHERE m.state IN ('md5_verified','sha256_verified')
), effective AS (
  SELECT *,COALESCE(override_day,source_day) AS capture_day FROM dated
)
SELECT e.*,f.id AS folder_id,f.name AS folder_name,f.artist AS artist
FROM effective e LEFT JOIN archive_concert_folders f
  ON f.id=COALESCE(e.manual_folder_id,(SELECT af.id FROM archive_concert_folders af WHERE af.auto_day=e.capture_day));
