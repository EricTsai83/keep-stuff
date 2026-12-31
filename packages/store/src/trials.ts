import {
  MEMBER,
  TRIAL,
  type TrialAdmission,
  type TrialState,
  type TrialSummary,
  toHex,
} from "@keepstuff/core";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import { releaseUnusedFiles, removeUnusedGuestBlobs, sweepGuestBlobs } from "./blobs.ts";
import { all, batch, first, run, type Statement } from "./database.ts";
import { now, OWNER } from "./state.ts";
import { cleanupBatch, GUEST_CLEANUP_RUN, readState, writeState } from "./system-state.ts";
import type { Guest } from "./terms.ts";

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

/** SQL that holds for a guest who may come in. `time` is a parameter. */
export const isRunning = (time: string) => `(role = 'member' OR ends_at > ${time})`;
const ENDS_AT = "CASE role WHEN 'member' THEN NULL ELSE ends_at END";

const IS_OPEN = "trials_open";
const SEATS = "trial_seats";
const SETTING = (key: string) => `(SELECT value FROM system_state WHERE key = '${key}')`;
/** Until the owner says so, nobody can try anything. */
const HAS_OPENED = `COALESCE(${SETTING(IS_OPEN)}, 'false') = 'true'`;
const MOST = `CAST(COALESCE(${SETTING(SEATS)}, '${TRIAL.seats}') AS INTEGER)`;
/** A trial that has ended takes up its place, and its room, until it is erased. */
const HAS_ROOM = `(SELECT COUNT(*) FROM guests WHERE role = 'trial') < ${MOST}`;

const stateOf = (row: { isOpen: number; hasRoom: number } | null): TrialState =>
  !row?.isOpen ? "closed" : row.hasRoom ? "open" : "full";

/** Whether somebody new could start right now. */
export const getTrialState = Effect.fn("getTrialState")(function* () {
  return stateOf(
    yield* first<{ isOpen: number; hasRoom: number }>(
      `SELECT ${HAS_OPENED} AS isOpen, ${HAS_ROOM} AS hasRoom`,
    ),
  );
});

/** Whoever had a trial that ended before this can start another one. */
const forgottenAt = (time: number) => new Date(time - TRIAL.memoryDays * DAY_MS).toISOString();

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
    "INSERT INTO system_state (key, value) VALUES (?1, ?2) ON CONFLICT (key) DO NOTHING",
    PERSON_KEY,
    made,
  );
  // Somebody else may have been faster.
  return (yield* readState(PERSON_KEY)) ?? made;
});

/** Whether this person may come in. Asked before anything about them is kept. */
export const admitToTrial = Effect.fn("admitToTrial")(function* (person: string) {
  const row = yield* first<{
    isIn: number | null;
    isPast: number;
    isOpen: number;
    hasRoom: number;
  }>(
    `SELECT (SELECT ${isRunning("?3")} FROM guests WHERE person = ?1) AS isIn,
            EXISTS (SELECT 1 FROM past_trials WHERE person = ?1 AND ended_at > ?2) AS isPast,
            ${HAS_OPENED} AS isOpen, ${HAS_ROOM} AS hasRoom`,
    person,
    forgottenAt(yield* Clock.currentTimeMillis),
    yield* now,
  );
  const admission: TrialAdmission = row?.isIn
    ? "running"
    : row?.isIn === 0 || row?.isPast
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
    [
      `INSERT INTO guests (workspace_id, user_id, person, started_at, ends_at)
       SELECT ?1, ?2, ?3, ?4, ?5
       WHERE ${HAS_OPENED} AND ${HAS_ROOM}
         AND NOT EXISTS (SELECT 1 FROM past_trials WHERE person = ?3 AND ended_at > ?6)
       ON CONFLICT DO NOTHING`,
      crypto.randomUUID(),
      userId,
      person,
      new Date(time).toISOString(),
      new Date(time + TRIAL.hours * HOUR_MS).toISOString(),
      forgottenAt(time),
    ],
    [
      `INSERT INTO workspaces (id, name, created_at)
       SELECT workspace_id, 'Guest', started_at FROM guests WHERE user_id = ?1
       ON CONFLICT (id) DO NOTHING`,
      userId,
    ],
  ]);
  const guest = yield* findGuestOf(userId);
  if (guest) return { guest, admission: "running" as const };
  const admission = yield* admitToTrial(person);
  // "running" stands for a trial of another account, which this one cannot have as well.
  const reason = admission === "closed" || admission === "full" ? admission : ("over" as const);
  return { guest: null, admission: reason };
});

const findRunning = (column: "user_id" | "workspace_id", id: string) =>
  Effect.flatMap(now, (time) =>
    first<Guest>(
      `SELECT workspace_id AS id, ${ENDS_AT} AS endsAt FROM guests
       WHERE ${column} = ?1 AND ${isRunning("?2")}`,
      id,
      time,
    ),
  );
/** The guest that a user is, or null. Whoever's trial is over is none. */
export const findGuestOf = (userId: string) => findRunning("user_id", userId);
/** The same by its workspace, which is what a token belongs to. */
export const findGuest = (id: string) => findRunning("workspace_id", id);

/** What was used up so far. For a member, that of another day does not count any more. */
const used = (column: string, today: string) =>
  `CASE WHEN role = 'member' AND counted_on <> ${today} THEN 0 ELSE ${column} END`;
/** The size of all files that a guest has. */
const STORED = `(SELECT COALESCE(SUM(b.size), 0) FROM guest_files g
  JOIN blobs b ON b.sha256 = g.sha256 WHERE g.workspace_id = guests.workspace_id)`;

/** Counts something before it is done. False if it is too much, or the trial has ended. */
const spend = Effect.fn("spend")(function* (
  id: string,
  { changes = 0, uploads = 0, bytes = 0 }: Record<string, number>,
) {
  const [changed, uploaded, size] = [
    `${used("changes", "?6")} + ?3`,
    `${used("uploads", "?6")} + ?4`,
    `${used("uploaded_bytes", "?6")} + ?5`,
  ];
  const time = yield* now;
  const spent = yield* run(
    `UPDATE guests
     SET changes = ${changed}, uploads = ${uploaded}, uploaded_bytes = ${size}, counted_on = ?6
     WHERE workspace_id = ?1 AND CASE role
       WHEN 'member' THEN ${changed} <= ${MEMBER.changesPerDay}
         AND ${uploaded} <= ${MEMBER.uploadsPerDay}
         AND ${size} <= ${MEMBER.uploadedBytesPerDay}
         AND (?4 = 0 OR ${STORED} + ?5 <= ${MEMBER.storedBytes})
       ELSE ends_at > ?2 AND ${changed} <= ${TRIAL.changes}
         AND ${uploaded} <= ${TRIAL.uploads} AND ${size} <= ${TRIAL.uploadedBytes} END`,
    id,
    time,
    changes,
    uploads,
    bytes,
    time.slice(0, 10),
  );
  return spent > 0;
});
export const spendChange = (id: string) => spend(id, { changes: 1 });
/** The same for a file that is about to be stored. */
export const spendUpload = (id: string, bytes: number) => spend(id, { uploads: 1, bytes });

// ── What the owner sees and decides ──────────────────────────────────────────────────────────

export const getTrialSettings = Effect.fn("getTrialSettings")(function* () {
  const row = yield* first<{ isOpen: number; seats: number }>(
    `SELECT ${HAS_OPENED} AS isOpen, ${MOST} AS seats`,
  );
  return { isOpen: row?.isOpen === 1, seats: row?.seats ?? TRIAL.seats };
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

/** All trials that are not erased yet, the latest first. */
export const listTrials = Effect.fn("listTrials")(function* () {
  return yield* all<TrialSummary>(
    `SELECT g.workspace_id AS id, u."email", u."name", g.started_at AS startedAt, g.ends_at AS endsAt,
            g.uploaded_bytes AS uploadedBytes,
            (SELECT COUNT(*) FROM items i
             WHERE i.workspace_id = g.workspace_id AND i.deleted_at IS NULL) AS pages
     FROM guests g JOIN "user" u ON u."id" = g.user_id
     WHERE g.role = 'trial' ORDER BY g.started_at DESC, g.workspace_id`,
  );
});

// ── The end ──────────────────────────────────────────────────────────────────────────────────

/** The workspaces among `?1` that belong to a trial. Asked in every statement, so a member stays. */
const TRIALS = `(SELECT workspace_id FROM guests
  WHERE role = 'trial' AND workspace_id IN (SELECT value FROM json_each(?1)))`;
/** Those of whom nothing else is left, because the owner deleted their account. */
const ABANDONED = `(SELECT id FROM workspaces
  WHERE id <> ${OWNER} AND id NOT IN (SELECT workspace_id FROM guests)
    AND id IN (SELECT value FROM json_each(?1)))`;

const eraseContents = (workspaces: string, ids: string): Statement[] => [
  ...["draft_files", "drafts", "version_files", "versions"].map(
    (table): Statement => [
      `DELETE FROM ${table}
       WHERE item_id IN (SELECT id FROM items WHERE workspace_id IN ${workspaces})`,
      ids,
    ],
  ),
  [`DELETE FROM items WHERE workspace_id IN ${workspaces}`, ids],
  [`DELETE FROM api_tokens WHERE workspace_id IN ${workspaces}`, ids],
  [`DELETE FROM workspaces WHERE id IN ${workspaces}`, ids],
];

const inParts = <E, R>(
  ids: readonly string[],
  erase: (some: string) => Effect.Effect<unknown, E, R>,
) =>
  Effect.gen(function* () {
    for (let i = 0; i < ids.length; i += ERASED_AT_ONCE) {
      yield* erase(JSON.stringify(ids.slice(i, i + ERASED_AT_ONCE)));
    }
  });

/** Changes nothing once D1 was restored or rebuilt, because it may have been about others then. */
const batchOfCleanup = (cleanup: string) => (statements: readonly Statement[]) =>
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
  yield* inParts(ids, (some) =>
    erase([
      [
        `INSERT INTO past_trials (person, ended_at)
         SELECT person, MIN(ends_at, ?2) FROM guests WHERE workspace_id IN ${TRIALS}
         ON CONFLICT (person) DO UPDATE SET ended_at = excluded.ended_at`,
        some,
        time,
      ],
      ...eraseContents(TRIALS, some),
      // Takes along the sign-ins, the guest, and what says which files were theirs.
      [
        `DELETE FROM "user"
         WHERE "id" IN (SELECT user_id FROM guests WHERE workspace_id IN ${TRIALS})`,
        some,
      ],
    ]),
  );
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
  const over = yield* all<{ id: string }>(
    "SELECT workspace_id AS id FROM guests WHERE role = 'trial' AND ends_at <= ?1",
    new Date(time).toISOString(),
  );
  yield* eraseRows(
    over.map(({ id }) => id),
    erase,
  );
  const abandoned = yield* all<{ id: string }>(
    `SELECT id FROM workspaces
     WHERE id <> ${OWNER} AND id NOT IN (SELECT workspace_id FROM guests)`,
  );
  yield* inParts(
    abandoned.map(({ id }) => id),
    (some) => erase(eraseContents(ABANDONED, some)),
  );
  yield* run("DELETE FROM past_trials WHERE ended_at <= ?1", forgottenAt(time));
  yield* eraseStrangers(ownerEmail, time);
  yield* releaseUnusedFiles(cleanup);
  const unused = yield* removeUnusedGuestBlobs(cleanup);
  const unknown = yield* sweepGuestBlobs(cleanup, isCurrent);
  return { ended: over.length, removed: unused + unknown };
});

/** Forgets those who signed in and are neither the owner nor a guest. Their sign-ins go along. */
const eraseStrangers = (ownerEmail: string, time: number) =>
  run(
    `DELETE FROM "user" WHERE lower("email") <> lower(?1) AND "createdAt" < ?2
       AND "id" NOT IN (SELECT user_id FROM guests)`,
    ownerEmail,
    new Date(time - SIGN_IN_MS).toISOString(),
  );

/** The Google accounts of a user, and their address. */
export const findAccounts = (userId: string) =>
  all<{ email: string; accountId: string }>(
    `SELECT u."email", a."accountId" FROM "user" u JOIN "account" a ON a."userId" = u."id"
     WHERE u."id" = ?1 AND a."providerId" = 'google' ORDER BY a."createdAt", a."id"`,
    userId,
  );
