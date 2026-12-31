CREATE TABLE archive_gallery_requests_v2 (
  utc_day TEXT PRIMARY KEY,
  count INTEGER NOT NULL CHECK(count BETWEEN 1 AND 5000)
);
INSERT INTO archive_gallery_requests_v2(utc_day,count)
SELECT utc_day,count FROM archive_gallery_requests;

