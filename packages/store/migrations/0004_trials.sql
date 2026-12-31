-- Everybody but the owner, whose workspace is 'default' and not in here. All other workspaces belong
-- to one of these, and go with them. See trials.ts.
CREATE TABLE guests (
  workspace_id TEXT PRIMARY KEY CHECK (workspace_id <> 'default'),
  user_id TEXT NOT NULL UNIQUE REFERENCES "user"("id") ON DELETE CASCADE,
  -- Made from the Google account with a secret key, so it tells nobody who that is.
  person TEXT NOT NULL UNIQUE,
  -- A trial ends and is erased. A member has no end, and other limits. Only the owner makes somebody
  -- a member, by changing this.
  role TEXT NOT NULL DEFAULT 'trial' CHECK (role IN ('trial', 'member')),
  started_at TEXT NOT NULL,
  ends_at TEXT NOT NULL,
  -- What was used up. Deleting something does not give it back. For a member it is only about the day
  -- in counted_on.
  changes INTEGER NOT NULL DEFAULT 0,
  uploads INTEGER NOT NULL DEFAULT 0,
  uploaded_bytes INTEGER NOT NULL DEFAULT 0,
  counted_on TEXT NOT NULL DEFAULT ''
);
CREATE INDEX guests_by_end ON guests(role, ends_at);

-- So that nobody starts over right away. Forgotten after 30 days.
CREATE TABLE past_trials (
  person TEXT PRIMARY KEY,
  ended_at TEXT NOT NULL
);

-- Which guest has uploaded which file. The bytes are stored once, but nobody can use a file only by
-- knowing its hash.
CREATE TABLE guest_files (
  workspace_id TEXT NOT NULL REFERENCES guests(workspace_id) ON DELETE CASCADE,
  sha256 TEXT NOT NULL,
  -- The last upload. What a member did not use for a day after it is let go.
  claimed_at TEXT NOT NULL,
  PRIMARY KEY (workspace_id, sha256)
) WITHOUT ROWID;
CREATE INDEX guest_files_by_hash ON guest_files(sha256);
