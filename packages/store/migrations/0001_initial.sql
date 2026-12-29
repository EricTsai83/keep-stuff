CREATE TABLE workspaces (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  created_at TEXT NOT NULL
);
INSERT INTO workspaces (id, name, created_at)
VALUES ('default', 'Default', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));

CREATE TABLE api_tokens (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id),
  name TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  scopes TEXT NOT NULL,
  created_at TEXT NOT NULL,
  last_used_at TEXT,
  revoked_at TEXT,
  revocation_journaled_at TEXT
);

CREATE TABLE items (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id),
  public_id TEXT UNIQUE,
  visibility TEXT NOT NULL DEFAULT 'private' CHECK (visibility IN ('private', 'link', 'public')),
  sharing_revision INTEGER NOT NULL DEFAULT 0,
  sharing_journaled INTEGER NOT NULL DEFAULT 0,
  latest_version INTEGER NOT NULL DEFAULT 0,
  draft_revision INTEGER NOT NULL DEFAULT 0,
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  deleted_at TEXT,
  deleted_by TEXT,
  tombstoned_at TEXT,
  purged_at TEXT,
  has_conflict INTEGER NOT NULL DEFAULT 0,
  CHECK (visibility = 'private' OR (latest_version > 0 AND public_id IS NOT NULL))
);
CREATE INDEX items_by_update ON items(workspace_id, updated_at, id) WHERE deleted_at IS NULL;
CREATE INDEX items_public ON items(id) WHERE visibility = 'public' AND deleted_at IS NULL;
CREATE INDEX items_deleted ON items(deleted_at) WHERE deleted_at IS NOT NULL;

CREATE INDEX items_sharing_pending ON items(id)
WHERE sharing_revision > sharing_journaled AND deleted_at IS NULL;

CREATE TABLE blobs (
  sha256 TEXT PRIMARY KEY,
  r2_key TEXT NOT NULL UNIQUE,
  size INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  missing_since TEXT
);
CREATE INDEX blobs_missing ON blobs(sha256) WHERE missing_since IS NOT NULL;

CREATE TABLE versions (
  item_id TEXT NOT NULL REFERENCES items(id),
  version INTEGER NOT NULL CHECK (version > 0),
  -- NOT NULL is what makes a stale or unauthorized publish fail. See publish.ts.
  workspace_id TEXT NOT NULL,
  title TEXT NOT NULL,
  summary TEXT NOT NULL,
  tags TEXT NOT NULL,
  fingerprint TEXT NOT NULL,
  published_by TEXT NOT NULL,
  published_at TEXT NOT NULL,
  journaled_at TEXT,
  PRIMARY KEY (item_id, version)
);
CREATE INDEX versions_pending ON versions(item_id) WHERE journaled_at IS NULL;

CREATE TABLE version_files (
  item_id TEXT NOT NULL,
  version INTEGER NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('site', 'source')),
  path TEXT NOT NULL,
  sha256 TEXT NOT NULL REFERENCES blobs(sha256),
  media_type TEXT NOT NULL,
  PRIMARY KEY (item_id, version, kind, path),
  FOREIGN KEY (item_id, version) REFERENCES versions(item_id, version)
) WITHOUT ROWID;
CREATE INDEX version_files_by_blob ON version_files(sha256);

CREATE TABLE drafts (
  item_id TEXT PRIMARY KEY REFERENCES items(id),
  -- NOT NULL is what makes a stale or unauthorized save fail. See drafts.ts.
  workspace_id TEXT NOT NULL,
  revision INTEGER NOT NULL,
  base_version INTEGER NOT NULL,
  title TEXT NOT NULL,
  summary TEXT NOT NULL,
  tags TEXT NOT NULL,
  fingerprint TEXT NOT NULL,
  updated_by TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE draft_files (
  item_id TEXT NOT NULL REFERENCES drafts(item_id),
  kind TEXT NOT NULL CHECK (kind IN ('site', 'source')),
  path TEXT NOT NULL,
  sha256 TEXT NOT NULL REFERENCES blobs(sha256),
  media_type TEXT NOT NULL,
  PRIMARY KEY (item_id, kind, path)
) WITHOUT ROWID;
CREATE INDEX draft_files_by_blob ON draft_files(sha256);

CREATE TABLE system_state (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
