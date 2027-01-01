import {
  fingerprint,
  hasTag,
  type NameBefore,
  type RenamedPage,
  type RenameTagInput,
  renameTagIn,
  restoreTag,
  type UndoRenameInput,
  VersionConflict,
} from "@keepstuff/core";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { IdRow, StoredTexts, TextOrNull } from "./columns.ts";
import { all, batch, first, listOf, sql } from "./database.ts";
import { FileRow } from "./files.ts";
import { type LibraryItem, listItems } from "./items.ts";
import { journalTags, tryJournal } from "./journal.ts";
import { type Actor, now } from "./state.ts";
import { readState } from "./system-state.ts";

/** So that no answer gets larger than D1 allows. */
const AT_ONCE = 200;
/** The same for a parameter with all tags of a page and its draft, however they are escaped. */
const WRITTEN_AT_ONCE = 100;
/** Each draft can have hundreds of files, with long paths. */
const DRAFTS_AT_ONCE = 50;
/** More would keep the owner waiting. The hourly job writes the others. */
const JOURNALED_AT_ONCE = 50;
/** How often to begin anew when something changes between reading and writing. */
const TRIES = 3;

/** The new tags of a published page, those of the draft as it is stored, or both. */
type Change = {
  readonly item: LibraryItem;
  readonly tags?: readonly string[] | undefined;
  readonly draft?: DraftChange | undefined;
};
type DraftChange = {
  readonly stored: DraftRow;
  readonly tags?: readonly string[] | undefined;
  /** Whether publishing it changes the tags of the page. */
  readonly changesTags?: boolean;
};
type Library = {
  readonly items: readonly LibraryItem[];
  /** Changes with everything that may matter here. See `MARK`. */
  readonly mark: string;
  /** For what is written now. No page has had its tags changed at that time or later. */
  readonly time: string;
};

/**
 * Renames a tag on all pages that have it, in a single transaction. If there is one with the new
 * name, the two become one, and the answer is all that tells which pages had which. As with the tags
 * of a single page there is no new version, and nobody is told.
 */
export const renameTag = Effect.fn("renameTag")(function* (actor: Actor, input: RenameTagInput) {
  const { from, to, merges } = input;
  return yield* retag(actor, ({ items, time }) =>
    Effect.gen(function* () {
      const found = items.filter((item) => hasTag(item, from));
      if (found.length === 0) {
        // Sent twice, because the first answer got lost.
        const seen = new Set(input.pages);
        const left = items.filter(({ id }) => seen.has(id));
        const isDone = left.length > 0 && left.every((item) => hasTag(item, to));
        if (isDone) return { changes: [], answer: { renamedAt: time, pages: [] } };
        return yield* changedMeanwhile(`No page has the tag "${from}" any more`);
      }
      if (!areSame(found, input.pages)) {
        return yield* changedMeanwhile(`Other pages have the tag "${from}" by now`);
      }
      if (!areSame(found.filter(showsTag(from)), input.publicPages)) {
        return yield* changedMeanwhile(`Other pages show the tag "${from}" to everyone by now`);
      }
      if (merges !== items.some((item) => hasTag(item, to))) {
        const now = merges ? "There is no" : "There is a";
        return yield* changedMeanwhile(`${now} tag "${to}" by now`);
      }
      const drafts = yield* readDrafts(found);
      const changes: Change[] = [];
      const pages: RenamedPage[] = [];
      for (const item of found) {
        const { id, latestVersion: version, draftRevision } = item;
        const { retagged = {}, before = {} } = renameTagIn(item, input) ?? {};
        const stored = drafts.get(id);
        const isPublished = version > 0;
        const ofPage = isPublished && before.tags;
        let draft: DraftChange | undefined;
        let ofDraft: RenamedPage["draft"];
        if (stored && !isPublished) {
          draft = { stored, tags: retagged.tags };
          ofDraft = before.tags;
        } else if (stored?.changes_tags === 1 && item.draft) {
          draft = before.draft && { stored, tags: retagged.draft };
          ofDraft = before.draft;
        } else if (stored?.changes_tags === 1) {
          // It is done with, and must not come back because the page now has other tags than it has.
          draft = { stored, changesTags: false };
          ofDraft = "settled";
        }
        // Any other draft takes the tags that the page has by the time it is published.
        changes.push({ item, tags: isPublished ? retagged.tags : undefined, draft });
        pages.push({
          ...{ id, version, draftRevision: draftRevision + (draft ? 1 : 0) },
          isPublic: item.visibility === "public",
          ...(ofPage && { tags: ofPage }),
          ...(draft && { draft: ofDraft }),
        });
      }
      return { changes, answer: { renamedAt: time, pages } };
    }),
  );
});

/**
 * Gives the pages back what they had. One that is not exactly as the renaming left it stays as it
 * is, because nobody can tell what its tags mean by now. Tells which ones have it back.
 */
export const undoRename = Effect.fn("undoRename")(function* (actor: Actor, input: UndoRenameInput) {
  const pages = new Map(input.pages.map((page) => [page.id, page]));
  const name = JSON.stringify(["undo", input.renamedAt, input.from, input.to]);
  const decide = ({ items }: Library) =>
    Effect.gen(function* () {
      // Sent twice, because the first answer got lost.
      const isRepeated = !!(yield* readState(RENAME_RUN))?.startsWith(name);
      const renamed = items.filter(({ id }) => pages.has(id));
      const drafts = yield* readDrafts(renamed);
      const untouched = yield* all(
        IdRow,
        sql`SELECT id FROM items WHERE workspace_id = ${actor.workspaceId}
          AND tags_changed_at = ${input.renamedAt}`,
      );
      const haveTheirTags = new Set(untouched.map(({ id }) => id));
      const changes: Change[] = [];
      const undone: string[] = [];
      for (const item of renamed) {
        const { version, draftRevision, isPublic, ...before } = pages.get(item.id) as RenamedPage;
        const stored = drafts.get(item.id);
        if (item.latestVersion !== version) continue;
        if (item.visibility === "public" && !isPublic) continue;
        const isAsLeft =
          (!before.tags || haveTheirTags.has(item.id)) &&
          (!before.draft || (stored && item.draftRevision === draftRevision));
        if (isAsLeft) {
          changes.push({
            item,
            tags: before.tags && restoreTag(item.tags, input, before.tags),
            draft: stored && before.draft && restoreDraft(stored, input, before.draft),
          });
        }
        if (
          isAsLeft ||
          (isRepeated &&
            (!before.tags || hasBack(item.tags, before.tags, input)) &&
            (!before.draft ||
              (stored &&
                item.draftRevision === draftRevision + 1 &&
                draftHasBack(stored, before.draft, input))))
        ) {
          undone.push(item.id);
        }
      }
      return { changes, answer: { pages: undone } };
    });
  return yield* retag(actor, decide, name);
});

type Names = Pick<UndoRenameInput, "from" | "to">;
const tagsOfDraft = ({ tags }: DraftRow) => JSON.parse(tags) as string[];

const restoreDraft = (
  stored: DraftRow,
  names: Names,
  before: NameBefore | "settled",
): DraftChange =>
  before === "settled"
    ? { stored, changesTags: true }
    : { stored, tags: restoreTag(tagsOfDraft(stored), names, before) };

/** Whether tags have the names that they had before. */
const hasBack = (tags: readonly string[], before: NameBefore, { from, to }: Names) =>
  tags.includes(from) && tags.includes(to) === (before === "merged");
const draftHasBack = (stored: DraftRow, before: NameBefore | "settled", names: Names) =>
  before === "settled" ? stored.changes_tags === 1 : hasBack(tagsOfDraft(stored), before, names);

const showsTag = (tag: string) => (item: LibraryItem) =>
  item.visibility === "public" && item.tags.includes(tag);

function areSame(items: readonly LibraryItem[], seen: readonly string[]) {
  const ids = new Set(seen);
  return items.length === ids.size && items.every(({ id }) => ids.has(id));
}

const changedMeanwhile = (message: string) =>
  Effect.fail(new VersionConflict({ message: `${message}. Check it first` }));

/** Decides on the changes from the whole library, and writes all of them or none. */
const retag = Effect.fnUntraced(function* <Answer extends object, E, R>(
  actor: Actor,
  decide: (library: Library) => Effect.Effect<{ changes: readonly Change[]; answer: Answer }, E, R>,
  /** What the ID of the run begins with, so that the same request can tell that it was here. */
  name = "",
) {
  for (let tries = 1; ; tries++) {
    const library = yield* readLibrary(actor);
    const { changes, answer } = yield* decide(library);
    if (changes.length === 0) return { ...answer, journalPending: false };
    const rows = yield* rowsOf(changes);
    const run = `${name}${crypto.randomUUID()}`;
    const isWritten = yield* write(actor, library, rows, run).pipe(
      Effect.as(true),
      Effect.catch((error) =>
        // It may have been done although nobody was told, and only this decision knows the way back.
        Effect.flatMap(readState(RENAME_RUN), (latest) =>
          latest === run || tries < TRIES ? Effect.succeed(latest === run) : Effect.fail(error),
        ),
      ),
    );
    if (isWritten) return { ...answer, journalPending: !(yield* journalChanges(changes)) };
  }
});

/**
 * SQL that says the same for as long as no page of a workspace was published, saved, shared, deleted
 * or got other tags. They all count up, except that the last one forgets pages deleted long ago.
 */
const markOf = ({
  workspaceId,
}: Actor) => sql`SELECT json_array(COUNT(*), COUNT(deleted_at), SUM(latest_version),
    SUM(draft_revision), SUM(sharing_revision),
    SUM(CAST(ROUND(unixepoch(tags_changed_at, 'subsec') * 1000) AS INTEGER)))
  FROM items WHERE workspace_id = ${workspaceId}`;

const MarkRow = Schema.Struct({ mark: Schema.String, latest: TextOrNull });

const readLibrary = Effect.fnUntraced(function* (actor: Actor) {
  // Before the pages. What changes while they are read then stops the write.
  const state = yield* first(
    MarkRow,
    sql`SELECT (${markOf(actor)}) AS mark, MAX(tags_changed_at) AS latest
      FROM items WHERE workspace_id = ${actor.workspaceId}`,
  );
  const items: LibraryItem[] = [];
  let cursor: string | null = null;
  do {
    const page: { items: LibraryItem[]; nextCursor: string | null } = yield* listItems(actor, {
      query: "",
      sort: "id",
      limit: AT_ONCE,
      ...(cursor !== null && { cursor }),
    });
    items.push(...page.items);
    cursor = page.nextCursor;
  } while (cursor !== null);
  const time = yield* now;
  const latest = state?.latest ?? "";
  return {
    items,
    mark: state?.mark ?? "",
    // Whatever the clock says, as the journal keeps the latest one.
    time: time > latest ? time : new Date(Date.parse(latest) + 1).toISOString(),
  };
});

/** Tells whether the journal has all of them. */
const journalChanges = Effect.fnUntraced(function* (changes: readonly Change[]) {
  const changed = changes.filter(({ tags }) => tags);
  const written = yield* Effect.forEach(
    changed.slice(0, JOURNALED_AT_ONCE),
    ({ item: { id } }) => tryJournal("tags", id, journalTags(id)),
    { concurrency: 5 },
  );
  return changed.length <= JOURNALED_AT_ONCE && written.every(Boolean);
});

/** What is written about a page. */
type Row = {
  id: string;
  tags: string | null;
  draft: { tags: string; fingerprint: string; changes: 0 | 1; revision: number } | null;
};

/** The latest one that was written, in `system_state`. */
const RENAME_RUN = "rename_run";

const write = (actor: Actor, { mark, time }: Library, rows: readonly Row[], run: string) =>
  batch([
    // NULL if anything has changed since it was read. That fails NOT NULL, and rolls back every
    // statement. Otherwise it is written together with them, and tells that they were.
    sql`INSERT INTO system_state (key, value)
       VALUES (${RENAME_RUN}, CASE WHEN (${markOf(actor)}) = ${mark} THEN ${run} END)
       ON CONFLICT (key) DO UPDATE SET value = excluded.value`,
    ...partsOf(rows, WRITTEN_AT_ONCE).flatMap((part) => {
      const parameter = JSON.stringify(part);
      return [
        sql`UPDATE items AS i SET tags = page.value ->> 'tags', tags_version = i.latest_version,
                                 tags_changed_at = ${time}
           FROM json_each(${parameter}) page
           WHERE i.id = page.value ->> 'id' AND page.value ->> 'tags' IS NOT NULL`,
        // When it was saved stays the same, because that decides whether it was published since.
        sql`UPDATE drafts AS d SET tags = page.value ->> '$.draft.tags',
                                  fingerprint = page.value ->> '$.draft.fingerprint',
                                  changes_tags = page.value ->> '$.draft.changes',
                                  revision = page.value ->> '$.draft.revision'
           FROM json_each(${parameter}) page
           WHERE d.item_id = page.value ->> 'id' AND page.value ->> 'draft' IS NOT NULL`,
        sql`UPDATE items AS i SET draft_revision = page.value ->> '$.draft.revision'
           FROM json_each(${parameter}) page
           WHERE i.id = page.value ->> 'id' AND page.value ->> 'draft' IS NOT NULL`,
      ];
    }),
  ]);

const partsOf = <One>(list: readonly One[], size: number) =>
  Array.from({ length: Math.ceil(list.length / size) }, (_, part) =>
    list.slice(part * size, (part + 1) * size),
  );

const DraftRow = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  summary: Schema.String,
  /** As it is stored, because it may be written again like that. So is the last one. */
  tags: StoredTexts,
  fingerprint: Schema.String,
  changes_tags: Schema.Literals([0, 1]),
});
type DraftRow = typeof DraftRow.Type;

/** The drafts as they are stored, also those that are done with. */
const readDrafts = Effect.fnUntraced(function* (items: readonly LibraryItem[]) {
  const drafts = new Map<string, DraftRow>();
  for (const part of partsOf(
    items.filter(({ draftRevision }) => draftRevision > 0),
    AT_ONCE,
  )) {
    const rows = yield* all(
      DraftRow,
      sql`SELECT item_id AS id, title, summary, tags, fingerprint, changes_tags FROM drafts
       WHERE item_id IN ${listOf(part.map(({ id }) => id))}`,
    );
    for (const row of rows) drafts.set(row.id, row);
  }
  return drafts;
});

const DraftFile = Schema.Struct({
  id: Schema.String,
  kind: FileRow.fields.kind,
  path: Schema.String,
  sha256: Schema.String,
});

const rowsOf = Effect.fnUntraced(function* (changes: readonly Change[]) {
  const rows: Row[] = [];
  // The files of one part are gone before the next, as all of them may not fit into memory.
  for (const part of partsOf(changes, DRAFTS_AT_ONCE)) {
    const retagged = part.filter(({ draft }) => draft?.tags).map(({ item }) => item.id);
    const found =
      retagged.length === 0
        ? []
        : yield* all(
            DraftFile,
            sql`SELECT item_id AS id, kind, path, sha256 FROM draft_files
             WHERE item_id IN ${listOf(retagged)}`,
          );
    const filesOf = Map.groupBy(found, ({ id }) => id);
    for (const { item, tags, draft } of part) {
      const { id } = item;
      const row: Row = { id, tags: tags ? JSON.stringify(tags) : null, draft: null };
      if (draft) {
        const { title, summary, ...stored } = draft.stored;
        const content = { title, summary, files: filesOf.get(id) ?? [] };
        row.draft = {
          tags: draft.tags ? JSON.stringify(draft.tags) : stored.tags,
          fingerprint: draft.tags
            ? yield* fingerprint({ ...content, tags: draft.tags })
            : stored.fingerprint,
          changes:
            draft.changesTags === undefined ? stored.changes_tags : draft.changesTags ? 1 : 0,
          revision: item.draftRevision + 1,
        };
      }
      rows.push(row);
    }
  }
  return rows;
});
