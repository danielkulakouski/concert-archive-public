-- Intentionally one immutable pilot slot. Never release reservation automatically.
CREATE TABLE IF NOT EXISTS pilot_slot (
  id INTEGER PRIMARY KEY CHECK (id=1),
  size INTEGER NOT NULL CHECK (size BETWEEN 1 AND 2000000000),
  md5 TEXT NOT NULL CHECK(length(md5)=32),
  sha256 TEXT NOT NULL CHECK(length(sha256)=64),
  name TEXT NOT NULL,
  day TEXT NOT NULL,
  daily_issued INTEGER NOT NULL CHECK(daily_issued BETWEEN 1 AND 3),
  total_issued INTEGER NOT NULL CHECK(total_issued BETWEEN 1 AND 6),
  last_issued_at INTEGER NOT NULL,
  verified_at INTEGER
);
CREATE TABLE IF NOT EXISTS pilot_reads (
  id INTEGER PRIMARY KEY CHECK (id=1),
  day TEXT NOT NULL,
  count INTEGER NOT NULL CHECK(count BETWEEN 1 AND 20)
);

