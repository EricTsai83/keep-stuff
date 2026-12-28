-- Set once a file's bytes are found to be missing from R2. Uploading the file again clears it.
ALTER TABLE blobs ADD COLUMN missing_since TEXT;
CREATE INDEX blobs_missing ON blobs(sha256) WHERE missing_since IS NOT NULL;

CREATE INDEX items_sharing_pending ON items(id)
WHERE sharing_revision > sharing_journaled AND deleted_at IS NULL;

-- A record from the journal or a backup had another version under a number this item already uses.
-- Until the next rebuild, records add nothing to the item and do not show it to more people.
ALTER TABLE items ADD COLUMN has_conflict INTEGER NOT NULL DEFAULT 0;

-- NULL means R2 does not know yet that the token was revoked.
ALTER TABLE api_tokens ADD COLUMN revocation_journaled_at TEXT;
