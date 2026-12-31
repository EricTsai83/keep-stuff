-- What the owner changed the tags of a published item to, without a new version. It only counts
-- while `tags_version` is the latest one. Every version brings tags of its own.
ALTER TABLE items ADD COLUMN tags TEXT;
ALTER TABLE items ADD COLUMN tags_version INTEGER;
ALTER TABLE items ADD COLUMN tags_changed_at TEXT;
-- The `tags_changed_at` that the journal is known to have.
ALTER TABLE items ADD COLUMN tags_journaled_at TEXT;
CREATE INDEX items_tags_pending ON items(id)
WHERE tags_changed_at IS NOT tags_journaled_at AND deleted_at IS NULL;

-- An old version that was published again. It says nothing about the draft.
ALTER TABLE versions ADD COLUMN is_restored INTEGER NOT NULL DEFAULT 0;
UPDATE versions SET is_restored = 1
WHERE EXISTS (SELECT 1 FROM versions earlier
              WHERE earlier.item_id = versions.item_id AND earlier.version < versions.version
                AND earlier.fingerprint = versions.fingerprint);

-- Whether publishing the draft changes the tags of the item. Otherwise it leaves them as they are
-- by then, also if they were changed since the draft was saved.
ALTER TABLE drafts ADD COLUMN changes_tags INTEGER NOT NULL DEFAULT 1;
UPDATE drafts SET changes_tags = 0
WHERE tags = (SELECT v.tags FROM items i
              JOIN versions v ON v.item_id = i.id AND v.version = i.latest_version
              WHERE i.id = drafts.item_id)
   -- Or it only repeats those of the version of its time. Restoring another one changed them since.
   OR tags = (SELECT v.tags FROM versions v
              WHERE v.item_id = drafts.item_id AND v.published_at < drafts.updated_at
              ORDER BY v.version DESC LIMIT 1);
