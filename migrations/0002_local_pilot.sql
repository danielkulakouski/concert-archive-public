-- Optional immutable local-file test slot; any existing pilot reservation remains accounted for.
CREATE TABLE IF NOT EXISTS pilot_local_slot (
  id INTEGER PRIMARY KEY CHECK (id=1),
  size INTEGER NOT NULL CHECK (size BETWEEN 1 AND 1500000000),
  md5 TEXT NOT NULL CHECK(length(md5)=32),
  sha256 TEXT NOT NULL CHECK(length(sha256)=64),
  name TEXT NOT NULL,
  day TEXT NOT NULL,
  daily_issued INTEGER NOT NULL CHECK(daily_issued BETWEEN 1 AND 2),
  total_issued INTEGER NOT NULL CHECK(total_issued BETWEEN 1 AND 5),
  last_issued_at INTEGER NOT NULL,
  verified_at INTEGER
);

