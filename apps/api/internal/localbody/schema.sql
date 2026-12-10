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
-- One successful host proposal receipt per plan revision and operation. Failed
-- proposals are never recorded here, so a retry can propose again. The unique
-- key is the outbox idempotency guard; there is no background reconciler.
CREATE TABLE IF NOT EXISTS task_proposal_outbox (
 id TEXT PRIMARY KEY,
 plan_id TEXT NOT NULL CHECK(length(plan_id) BETWEEN 1 AND 128),
 plan_revision INTEGER NOT NULL CHECK(plan_revision > 0),
 operation TEXT NOT NULL CHECK(length(operation) BETWEEN 1 AND 128),
 source_revision TEXT NOT NULL CHECK(length(source_revision) BETWEEN 1 AND 4000),
 receipt TEXT NOT NULL CHECK(json_valid(receipt)),
 status TEXT NOT NULL CHECK(status IN ('proposed')),
 created_at TEXT NOT NULL,
 UNIQUE(plan_id, plan_revision, operation)
);
-- One successful host context.write receipt per confirmed object revision and
-- operation. host_revision is the host-minted content hash, never the domain
-- integer revision. The unique key is the plugin-side idempotency guard; no
-- background reconciler reads this table.
CREATE TABLE IF NOT EXISTS context_write_outbox (
 id TEXT PRIMARY KEY,
 object_type TEXT NOT NULL CHECK(object_type IN ('assessment','training_plan')),
 object_id TEXT NOT NULL CHECK(length(object_id) BETWEEN 1 AND 128),
 domain_revision INTEGER NOT NULL CHECK(domain_revision > 0),
 operation TEXT NOT NULL CHECK(length(operation) BETWEEN 1 AND 128),
 source_ref TEXT NOT NULL CHECK(length(source_ref) BETWEEN 1 AND 4000),
 host_revision TEXT NOT NULL CHECK(length(host_revision) BETWEEN 1 AND 256),
 receipt TEXT NOT NULL CHECK(json_valid(receipt)),
 status TEXT NOT NULL CHECK(status IN ('written')),
 created_at TEXT NOT NULL,
 UNIQUE(object_type, object_id, domain_revision, operation)
);
-- Profile-local, user-entered baseline. Existing body records remain authoritative.
CREATE TABLE IF NOT EXISTS personal_profile (
 id INTEGER PRIMARY KEY CHECK(id=1), payload TEXT NOT NULL CHECK(json_valid(payload)),
 revision INTEGER NOT NULL CHECK(revision>0), updated_at TEXT NOT NULL
);
-- Local owner-UI create receipts; retried adds must not create duplicate items.
CREATE TABLE IF NOT EXISTS profile_entry_requests (
 id TEXT PRIMARY KEY, request_hash TEXT NOT NULL CHECK(length(request_hash)=64)
);

-- Backfill previously completed profiles; a standalone identity edit is not onboarding.
CREATE TABLE IF NOT EXISTS personal_profile_state (
 id INTEGER PRIMARY KEY CHECK(id=1), initialized INTEGER NOT NULL CHECK(initialized IN(0,1))
);
INSERT OR IGNORE INTO personal_profile_state SELECT id,1 FROM personal_profile;
-- User-owned attachments. Files are deliberately in this profile's DB, not
-- the package-managed assets directory which is replaced on upgrades.
CREATE TABLE IF NOT EXISTS profile_attachments (
 id TEXT PRIMARY KEY, category TEXT NOT NULL CHECK(category IN('media','reports')),
 name TEXT NOT NULL, mime TEXT NOT NULL, content BLOB NOT NULL,
 created_at TEXT NOT NULL, revision INTEGER NOT NULL CHECK(revision>0)
);
-- Explicitly authored notes, never agent-generated clinical evidence.
CREATE TABLE IF NOT EXISTS profile_notes (
 id TEXT PRIMARY KEY, kind TEXT NOT NULL CHECK(kind IN('memory','hypothesis','episode')),
 content TEXT NOT NULL, created_at TEXT NOT NULL, revision INTEGER NOT NULL CHECK(revision>0)
);
