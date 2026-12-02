PRAGMA foreign_keys = ON;
CREATE TABLE IF NOT EXISTS local_schema (version INTEGER PRIMARY KEY CHECK(version = 1));
INSERT OR IGNORE INTO local_schema VALUES (1);
CREATE TABLE IF NOT EXISTS measurements (
 id TEXT PRIMARY KEY, metric TEXT NOT NULL, value REAL NOT NULL, unit TEXT NOT NULL,
 observed_at TEXT NOT NULL, revision INTEGER NOT NULL CHECK(revision > 0), source TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS facts (
 id TEXT PRIMARY KEY, payload TEXT NOT NULL CHECK(json_valid(payload)),
 status TEXT NOT NULL, observed_at TEXT NOT NULL, revision INTEGER NOT NULL CHECK(revision > 0)
);
CREATE TABLE IF NOT EXISTS observations (
 id TEXT PRIMARY KEY, payload TEXT NOT NULL CHECK(json_valid(payload)),
 observed_at TEXT NOT NULL, revision INTEGER NOT NULL CHECK(revision > 0)
);
CREATE TABLE IF NOT EXISTS episodes (
 id TEXT PRIMARY KEY, payload TEXT NOT NULL CHECK(json_valid(payload)),
 status TEXT NOT NULL, revision INTEGER NOT NULL CHECK(revision > 0)
);
CREATE TABLE IF NOT EXISTS safety (
 id TEXT PRIMARY KEY, payload TEXT NOT NULL CHECK(json_valid(payload)),
 revision INTEGER NOT NULL CHECK(revision > 0)
);
CREATE TABLE IF NOT EXISTS assessments (
 id TEXT PRIMARY KEY, summary TEXT NOT NULL CHECK(length(summary) BETWEEN 1 AND 8000),
 payload TEXT NOT NULL CHECK(json_valid(payload)), status TEXT NOT NULL CHECK(status IN ('draft','user_confirmed')),
 observed_at TEXT NOT NULL, revision INTEGER NOT NULL CHECK(revision > 0)
);
CREATE TABLE IF NOT EXISTS diagnoses (
 id TEXT PRIMARY KEY, payload TEXT NOT NULL CHECK(json_valid(payload)),
 revision INTEGER NOT NULL CHECK(revision > 0)
);
CREATE TABLE IF NOT EXISTS training_plans (
 id TEXT PRIMARY KEY, summary TEXT NOT NULL CHECK(length(summary) BETWEEN 1 AND 8000),
 payload TEXT NOT NULL CHECK(json_valid(payload)), status TEXT NOT NULL CHECK(status IN ('draft','user_confirmed')),
 plan_status TEXT NOT NULL CHECK(plan_status IN ('active','paused','completed')),
 observed_at TEXT NOT NULL, revision INTEGER NOT NULL CHECK(revision > 0)
);
CREATE TABLE IF NOT EXISTS sessions (
 id TEXT PRIMARY KEY, plan_id TEXT NOT NULL REFERENCES training_plans(id),
 payload TEXT NOT NULL CHECK(json_valid(payload)), status TEXT NOT NULL,
 revision INTEGER NOT NULL CHECK(revision > 0)
);
CREATE TABLE IF NOT EXISTS equipment (
 id TEXT PRIMARY KEY, payload TEXT NOT NULL CHECK(json_valid(payload)),
 revision INTEGER NOT NULL CHECK(revision > 0)
);
CREATE TABLE IF NOT EXISTS assets (
 id TEXT PRIMARY KEY, relative_path TEXT NOT NULL UNIQUE, sha256 TEXT NOT NULL CHECK(length(sha256)=64),
 size INTEGER NOT NULL CHECK(size>=0), purpose TEXT NOT NULL
);
