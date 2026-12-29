-- A user-facing label, not a file rename. Keep original filename, hash, and bytes immutable.
ALTER TABLE archive_gallery_info ADD COLUMN display_name TEXT CHECK(display_name IS NULL OR length(display_name) BETWEEN 1 AND 120);
CREATE VIEW IF NOT EXISTS archive_gallery_display AS
SELECT v.*,g.display_name,COALESCE(g.display_name,v.filename) AS title
FROM archive_gallery_index v LEFT JOIN archive_gallery_info g ON g.sha256=v.sha256;
