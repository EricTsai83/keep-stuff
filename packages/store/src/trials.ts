import { MEMBER, TRIAL, type TrialAdmission, type TrialState, toHex } from "@keepstuff/core";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { releaseUnusedFiles, removeUnusedGuestBlobs, sweepGuestBlobs } from "./blobs.ts";
import { Flag, IdRow, TextOrNull } from "./columns.ts";
import { all, batch, first, listOf, quoted, raw, run, type Sql, sql } from "./database.ts";
import { now, OWNER } from "./state.ts";
import { cleanupBatch, GUEST_CLEANUP_RUN, readState, writeState } from "./system-state.ts";

/**
 * People who try KeepStuff for a day, and those the owner lets stay as members. Both are guests:
 * each has a workspace of its own next to that of the owner. Only a trial ends, and only a trial is
 * ever erased here.
 *
 * What a trial may use up is counted in the statement that allows it, so requests that come at the
 * same moment cannot get past a limit together.
 */

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
/** A sign-in makes the account first and starts the trial right after. */
const SIGN_IN_MS = 10 * 60 * 1000;
const ERASED_AT_ONCE = 20;

/** SQL that holds for a guest who may come in at a `time`. */
export const isRunning = (time: string) => sql`(role = 'member' OR ends_at > ${time})`;
const ENDS_AT = sql`CASE role WHEN 'member' THEN NULL ELSE ends_at END`;

const IS_OPEN = "trials_open";
const SEATS = "trial_seats";
const SETTING = (key: string) => sql`(SELECT value FROM system_state WHERE key = ${quoted(key)})`;
/** Until the owner says so, nobody can try anything. */
const HAS_OPENED = sql`COALESCE(${SETTING(IS_OPEN)}, 'false') = 'true'`;
const MOST = sql`CAST(COALESCE(${SETTING(SEATS)}, ${quoted(String(TRIAL.seats))}) AS INTEGER)`;
/** A trial that has ended takes up its place, and its room, until it is erased. */
const HAS_ROOM = sql`(SELECT COUNT(*) FROM guests WHERE role = 'trial') < ${MOST}`;

const StateRow = Schema.Struct({ isOpen: Flag, hasRoom: Flag });
const stateOf = (row: typeof StateRow.Type | null): TrialState =>
  !row?.isOpen ? "closed" : row.hasRoom ? "open" : "full";

/** Whether somebody new could start right now. */
export const getTrialState = Effect.fn("getTrialState")(function* () {
  return stateOf(
    yield* first(StateRow, sql`SELECT ${HAS_OPENED} AS isOpen, ${HAS_ROOM} AS hasRoom`),
  );
});

/** Whoever had a trial that ended before this can start another one. */
const forgottenAt = (time: number) => new Date(time - TRIAL.memoryDays * DAY_MS).toISOString();

const hasPast = (person: string, time: number) => sql`EXISTS (
  SELECT 1 FROM past_trials WHERE person = ${person} AND ended_at > ${forgottenAt(time)})`;

const PERSON_KEY = "person_key";
/**
 * The key that people are recognized by. It is made once and stays with the trials: the one for the
 * sign-ins is replaced now and then, and everybody could start over.
 */
export const getPersonKey = Effect.fn("getPersonKey")(function* () {
  const known = yield* readState(PERSON_KEY);
  if (known) return known;
  const made = toHex(crypto.getRandomValues(new Uint8Array(32)).buffer);
  yield* run(
    sql`INSERT INTO system_state (key, value) VALUES (${PERSON_KEY}, ${made})
     ON CONFLICT (key) DO NOTHING`,
  );
  // Somebody else may have been faster.
  return (yield* readState(PERSON_KEY)) ?? made;
});

const AdmissionRow = Schema.Struct({ ...StateRow.fields, isIn: Schema.NullOr(Flag), isPast: Flag });

/** Whether this person may come in. Asked before anything about them is kept. */
export const admitToTrial = Effect.fn("admitToTrial")(function* (person: string) {
  const row = yield* first(
    AdmissionRow,
    sql`SELECT (SELECT ${isRunning(yield* now)} FROM guests WHERE person = ${person}) AS isIn,
            ${hasPast(person, yield* Clock.currentTimeMillis)} AS isPast,
            ${HAS_OPENED} AS isOpen, ${HAS_ROOM} AS hasRoom`,
  );
  const admission: TrialAdmission = row?.isIn
    ? "running"
    : row?.isIn === false || row?.isPast
      ? "over"
      : stateOf(row);
  return admission;
});

/**
 * Starts the trial of somebody who comes for the first time. For everybody else it changes nothing,
 * so signing in again gives nobody more time. Returns the guest, or why there is none.
 */
export const startTrial = Effect.fn("startTrial")(function* (person: string, userId: string) {
  const time = yield* Clock.currentTimeMillis;
  yield* batch([
    sql`INSERT INTO guests (workspace_id, user_id, person, started_at, ends_at)
       SELECT ${crypto.randomUUID()}, ${userId}, ${person}, ${new Date(time).toISOString()},
              ${new Date(time + TRIAL.hours * HOUR_MS).toISOString()}
       WHERE ${HAS_OPENED} AND ${HAS_ROOM}
         AND NOT ${hasPast(person, time)}
       ON CONFLICT DO NOTHING`,
    sql`INSERT INTO workspaces (id, name, created_at)
       SELECT workspace_id, 'Guest', started_at FROM guests WHERE user_id = ${userId}
       ON CONFLICT (id) DO NOTHING`,
  ]);
  const guest = yield* findGuestOf(userId);
  if (guest) return { guest, admission: "running" as const };
  const admission = yield* admitToTrial(person);
  // "running" stands for a trial of another account, which this one cannot have as well.
  const reason = admission === "closed" || admission === "full" ? admission : ("over" as const);
  return { guest: null, admission: reason };
});

const GuestRow = Schema.Struct({ id: Schema.String, endsAt: TextOrNull });

const findRunning = (column: "user_id" | "workspace_id", id: string) =>
  Effect.flatMap(now, (time) =>
    first(
      GuestRow,
      sql`SELECT workspace_id AS id, ${ENDS_AT} AS endsAt FROM guests
       WHERE ${raw(column)} = ${id} AND ${isRunning(time)}`,
    ),
  );
/** The guest that a user is, or null. Whoever's trial is over is none. */
export const findGuestOf = (userId: string) => findRunning("user_id", userId);
/** The same by its workspace, which is what a token belongs to. */
export const findGuest = (id: string) => findRunning("workspace_id", id);

/** What was used up so far. For a member, that of another day does not count any more. */
const used = (column: string, today: string) =>
  sql`CASE WHEN role = 'member' AND counted_on <> ${today} THEN 0 ELSE ${raw(column)} END`;
/** The size of all files that a guest has. */
const STORED = sql`(SELECT COALESCE(SUM(b.size), 0) FROM guest_files g
  JOIN blobs b ON b.sha256 = g.sha256 WHERE g.workspace_id = guests.workspace_id)`;

/** Counts something before it is done. False if it is too much, or the trial has ended. */
const spend = Effect.fn("spend")(function* (
  id: string,
  { changes = 0, uploads = 0, bytes = 0 }: Record<string, number>,
) {
  const time = yield* now;
  const today = time.slice(0, 10);
  const changed = sql`${used("changes", today)} + ${changes}`;
  const uploaded = sql`${used("uploads", today)} + ${uploads}`;
  const size = sql`${used("uploaded_bytes", today)} + ${bytes}`;
  const spent = yield* run(
    sql`UPDATE guests
     SET changes = ${changed}, uploads = ${uploaded}, uploaded_bytes = ${size},
         counted_on = ${today}
     WHERE workspace_id = ${id} AND CASE role
       WHEN 'member' THEN ${changed} <= ${MEMBER.changesPerDay}
         AND ${uploaded} <= ${MEMBER.uploadsPerDay}
         AND ${size} <= ${MEMBER.uploadedBytesPerDay}
         AND (${uploads} = 0 OR ${STORED} + ${bytes} <= ${MEMBER.storedBytes})
       ELSE ends_at > ${time} AND ${changed} <= ${TRIAL.changes}
         AND ${uploaded} <= ${TRIAL.uploads} AND ${size} <= ${TRIAL.uploadedBytes} END`,
  );
  return spent > 0;
});
export const spendChange = (id: string) => spend(id, { changes: 1 });
/** The same for a file that is about to be stored. */
export const spendUpload = (id: string, bytes: number) => spend(id, { uploads: 1, bytes });

// ── What the owner sees and decides ──────────────────────────────────────────────────────────

const SettingsRow = Schema.Struct({ isOpen: Flag, seats: Schema.Int });

export const getTrialSettings = Effect.fn("getTrialSettings")(function* () {
  const row = yield* first(SettingsRow, sql`SELECT ${HAS_OPENED} AS isOpen, ${MOST} AS seats`);
  return { isOpen: row?.isOpen ?? false, seats: row?.seats ?? TRIAL.seats };
});

/** Closing only keeps new people out. Whoever has started goes on until their time is over. */
export const setTrialSettings = Effect.fn("setTrialSettings")(function* ({
  isOpen,
  seats,
}: {
  readonly isOpen?: boolean | undefined;
  readonly seats?: number | undefined;
}) {
  // Only what was decided. Another device may have changed the rest since.
  if (isOpen !== undefined) yield* writeState(IS_OPEN, String(isOpen));
  if (seats !== undefined) yield* writeState(SEATS, String(seats));
});

const TrialRow = Schema.Struct({
  id: Schema.String,
  email: Schema.String,
  name: Schema.String,
  startedAt: Schema.String,
  endsAt: Schema.String,
  uploadedBytes: Schema.Int,
  pages: Schema.Int,
});

/** All trials that are not erased yet, the latest first. */
export const listTrials = Effect.fn("listTrials")(function* () {
  return yield* all(
    TrialRow,
    sql`SELECT g.workspace_id AS id, u."email", u."name", g.started_at AS startedAt,
            g.ends_at AS endsAt, g.uploaded_bytes AS uploadedBytes,
            (SELECT COUNT(*) FROM items i
             WHERE i.workspace_id = g.workspace_id AND i.deleted_at IS NULL) AS pages
     FROM guests g JOIN "user" u ON u."id" = g.user_id
     WHERE g.role = 'trial' ORDER BY g.started_at DESC, g.workspace_id`,
  );
});

// ── The end ──────────────────────────────────────────────────────────────────────────────────

/** Those of the workspaces that belong to a trial. Asked in every statement, so a member stays. */
const trialsAmong = (ids: readonly string[]) => sql`(SELECT workspace_id FROM guests
  WHERE role = 'trial' AND workspace_id IN ${listOf(ids)})`;
/** The same for those of whom nothing else is left, because the owner deleted their account. */
const abandonedAmong = (ids: readonly string[]) => sql`(SELECT id FROM workspaces
  WHERE id <> ${OWNER} AND id NOT IN (SELECT workspace_id FROM guests)
    AND id IN ${listOf(ids)})`;

const eraseContents = (workspaces: Sql) => [
  ...["draft_files", "drafts", "version_files", "versions"].map(
    (table) => sql`DELETE FROM ${raw(table)}
       WHERE item_id IN (SELECT id FROM items WHERE workspace_id IN ${workspaces})`,
  ),
  sql`DELETE FROM items WHERE workspace_id IN ${workspaces}`,
  sql`DELETE FROM api_tokens WHERE workspace_id IN ${workspaces}`,
  sql`DELETE FROM workspaces WHERE id IN ${workspaces}`,
];

const inParts = <E, R>(
  ids: readonly string[],
  erase: (some: readonly string[]) => Effect.Effect<unknown, E, R>,
) =>
  Effect.gen(function* () {
    for (let i = 0; i < ids.length; i += ERASED_AT_ONCE) {
      yield* erase(ids.slice(i, i + ERASED_AT_ONCE));
    }
  });

/** Changes nothing once D1 was restored or rebuilt, because it may have been about others then. */
const batchOfCleanup = (cleanup: string) => (statements: readonly Sql[]) =>
  cleanupBatch(cleanup, statements, GUEST_CLEANUP_RUN);

/**
 * Erases what people made and their accounts, whether their time is over or not. Whatever was asked
 * for, nothing but a trial can be erased here.
 */
const eraseRows = Effect.fn("eraseTrialRows")(function* (
  ids: readonly string[],
  erase: typeof batch | ReturnType<typeof batchOfCleanup> = batch,
) {
  const time = yield* now;
  yield* inParts(ids, (some) => {
    const trials = trialsAmong(some);
    return erase([
      sql`INSERT INTO past_trials (person, ended_at)
         SELECT person, MIN(ends_at, ${time}) FROM guests WHERE workspace_id IN ${trials}
         ON CONFLICT (person) DO UPDATE SET ended_at = excluded.ended_at`,
      ...eraseContents(trials),
      // Takes along the sign-ins, the guest, and what says which files were theirs.
      sql`DELETE FROM "user"
         WHERE "id" IN (SELECT user_id FROM guests WHERE workspace_id IN ${trials})`,
    ]);
  });
});

/** Ends trials before their time. Nothing of them is left afterwards. */
export const eraseTrials = Effect.fn("eraseTrials")(function* (ids: readonly string[]) {
  yield* eraseRows(ids);
  yield* removeUnusedGuestBlobs();
});

export const eraseAllTrials = Effect.fn("eraseAllTrials")(function* () {
  yield* eraseTrials((yield* listTrials()).map(({ id }) => id));
});

/**
 * Restoring D1 takes this back, and the cleanup then stops. So it comes before anybody looks whether
 * D1 is current.
 */
export const startGuestCleanup = Effect.gen(function* () {
  const cleanup = crypto.randomUUID();
  yield* writeState(GUEST_CLEANUP_RUN, cleanup);
  return cleanup;
});

/**
 * Erases the trials that are over, whatever belongs to nobody any more, and every file that no guest
 * needs. While D1 is behind, it may have forgotten a file, so `isCurrent` has to say that it is not.
 */
export const cleanUpGuests = Effect.fn("cleanUpGuests")(function* (
  cleanup: string,
  { ownerEmail, isCurrent }: { readonly ownerEmail: string; readonly isCurrent: boolean },
) {
  const erase = batchOfCleanup(cleanup);
  const time = yield* Clock.currentTimeMillis;
  const endedBy = new Date(time).toISOString();
  const over = yield* all(
    IdRow,
    sql`SELECT workspace_id AS id FROM guests WHERE role = 'trial' AND ends_at <= ${endedBy}`,
  );
  yield* eraseRows(
    over.map(({ id }) => id),
    erase,
  );
  const abandoned = yield* all(
    IdRow,
    sql`SELECT id FROM workspaces
     WHERE id <> ${OWNER} AND id NOT IN (SELECT workspace_id FROM guests)`,
  );
  yield* inParts(
    abandoned.map(({ id }) => id),
    (some) => erase(eraseContents(abandonedAmong(some))),
  );
  yield* run(sql`DELETE FROM past_trials WHERE ended_at <= ${forgottenAt(time)}`);
  yield* eraseStrangers(ownerEmail, time);
  yield* releaseUnusedFiles(cleanup);
  const unused = yield* removeUnusedGuestBlobs(cleanup);
  const unknown = yield* sweepGuestBlobs(cleanup, isCurrent);
  return { ended: over.length, removed: unused + unknown };
});

/** Forgets those who signed in and are neither the owner nor a guest. Their sign-ins go along. */
const eraseStrangers = (ownerEmail: string, time: number) =>
  run(
    sql`DELETE FROM "user" WHERE lower("email") <> lower(${ownerEmail})
       AND "createdAt" < ${new Date(time - SIGN_IN_MS).toISOString()}
       AND "id" NOT IN (SELECT user_id FROM guests)`,
  );

const AccountRow = Schema.Struct({ email: Schema.String, accountId: Schema.String });

/** The Google accounts of a user, and their address. */
export const findAccounts = (userId: string) =>
  all(
    AccountRow,
    sql`SELECT u."email", a."accountId" FROM "user" u JOIN "account" a ON a."userId" = u."id"
     WHERE u."id" = ${userId} AND a."providerId" = 'google' ORDER BY a."createdAt", a."id"`,
  );
