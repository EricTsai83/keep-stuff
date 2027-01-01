-- The picture of an item in a list. It can always be taken again, so it is neither in the journal nor
-- in a backup. See thumbnails.ts.
CREATE TABLE thumbnails (
  item_id TEXT PRIMARY KEY REFERENCES items(id) ON DELETE CASCADE,
  -- What the picture shows, as 'version 3' or 'draft 5'. NULL, like its place, while there is none.
  shows TEXT,
  r2_key TEXT UNIQUE,
  -- The last one that was pictured or given up, so that nobody tries it again and again.
  tried TEXT NOT NULL,
  tried_at TEXT NOT NULL
) WITHOUT ROWID;
