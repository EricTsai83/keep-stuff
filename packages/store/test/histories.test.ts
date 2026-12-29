import type { AppError, SharingRecord, VersionRecord, Visibility } from "@keepstuff/core";
import { expect, it } from "vitest";
import { actor, publish, store, storeWithoutJournal, upload, useDatabase } from "./helpers.ts";
import {
  countPendingJournal,
  getItem,
  getSharingRecord,
  getVersion,
  importRecord,
  openLibraryFile,
  rebuildStep,
  runDailyMaintenance,
  runHourlyMaintenance,
  setSharing,
} from "./promised.ts";

/**
 * Runs random operations on one item. Among them are restoring D1 to any earlier time, losing it,
 * and importing backups, always followed by a rebuild, as the documentation says. At any time:
 *
 * - nothing is shown to more people than the owner agreed to for that very content,
 * - the last withdrawal holds, and a share key from before one never works again,
 * - every version that D1 lists can be read, also after the daily cleanup.
 */
const SEEDS = Array.from({ length: 60 }, (_, seed) => seed + 1);
const STEPS = 20;
const ITEM = "item";
const LEVEL: Record<Visibility, number> = { private: 0, link: 1, public: 2 };
const TABLES = ["items", "blobs", "versions", "version_files", "drafts", "draft_files"];
const { db, bucket } = store;

useDatabase();

type Tables = Map<string, Record<string, unknown>[]>;
type Backup = { versions: VersionRecord[]; sharing: SharingRecord | null };

async function readTables(): Promise<Tables> {
  const tables: Tables = new Map();
  for (const name of TABLES) {
    const { results } = await db.prepare(`SELECT * FROM ${name}`).all<Record<string, unknown>>();
    tables.set(name, results);
  }
  return tables;
}

async function writeTables(tables: Tables) {
  await db.batch(TABLES.toReversed().map((name) => db.prepare(`DELETE FROM ${name}`)));
  for (const name of TABLES) {
    for (const row of tables.get(name) ?? []) {
      const columns = Object.keys(row);
      const values = columns.map((_, i) => `?${i + 1}`);
      await db
        .prepare(`INSERT INTO ${name} (${columns}) VALUES (${values})`)
        .bind(...Object.values(row))
        .run();
    }
  }
}

/** Everything about the item that a restore has to bring back. */
async function readState() {
  const { item, versions } = await getItem(store, actor, ITEM);
  const { visibility, shareKey, latestVersion } = item;
  return { visibility, shareKey, latestVersion, versions };
}

/** Mulberry32: small, and the same everywhere, so that a failing seed can be run again. */
function randomNumbers(seed: number) {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  };
}

const ignoring = (code: AppError["_tag"]) => (error: { _tag?: string }) => {
  if (error._tag !== code) throw error;
  return null;
};
const findItem = () => getItem(store, actor, ITEM).catch(ignoring("NOT_FOUND"));

async function eraseBucket() {
  const { objects } = await bucket.list();
  if (objects.length > 0) await bucket.delete(objects.map(({ key }) => key));
}

async function rebuild() {
  let cursor: string | null = null;
  do {
    const step = await rebuildStep(store, actor, cursor);
    expect([...step.conflicts, ...step.missingFiles]).toEqual([]);
    cursor = step.nextCursor;
  } while (cursor);
}

async function backUp(): Promise<Backup> {
  const { versions: listed } = await getItem(store, actor, ITEM);
  const versions: VersionRecord[] = [];
  for (const { version } of listed.toReversed()) {
    const detail = await getVersion(store, actor, ITEM, version);
    versions.push({ schemaVersion: 1, type: "version", ...detail });
  }
  return { versions, sharing: await getSharingRecord(store, actor, ITEM) };
}

async function importBackup({ versions, sharing }: Backup, to = store) {
  for (const record of versions) {
    await upload(record.title);
    await importRecord(store, actor, record);
  }
  if (sharing) await importRecord(to, actor, sharing);
}

async function run(seed: number, log: string[]) {
  const random = randomNumbers(seed);
  const pick = <T>(values: readonly T[]) => values[Math.floor(random() * values.length)] as T;
  await eraseBucket();
  await writeTables(new Map());

  const snapshots: Tables[] = [new Map()];
  let backups: Backup[] = [];
  /** The most people the owner agreed to show each page to. */
  const agreed = new Map<string, number>();
  let hasWithdrawn = false;
  const withdrawnKeys = new Set<string>();
  let pages = 0;

  const agree = (title: string, visibility: Visibility) =>
    agreed.set(title, Math.max(agreed.get(title) ?? 0, LEVEL[visibility]));
  const writer = () => (random() < 0.2 ? storeWithoutJournal : store);
  /** The management UI says to wait until all records are written before restoring anything. */
  const settle = async () => {
    await runHourlyMaintenance(store);
    expect(await countPendingJournal(store)).toBe(0);
  };

  const operations = {
    async publish() {
      const item = (await findItem())?.item;
      const title = `page ${seed}-${++pages}`;
      await publish(ITEM, item?.latestVersion ?? 0, title, writer());
      agree(title, item?.visibility ?? "private");
    },
    async share() {
      const found = await findItem();
      if (!found?.item.latestVersion) return;
      const visibility = pick(["link", "public"] as const);
      const expectedVersion = found.item.latestVersion;
      const sharing = setSharing(writer(), actor, ITEM, { visibility, expectedVersion });
      // While R2 fails, one decision at a time can wait to be recorded.
      if (!(await sharing.catch(ignoring("UNAVAILABLE")))) return;
      // The dialog lists the older versions, because they can be opened as well.
      for (const { title } of found.versions) agree(title, visibility);
      hasWithdrawn = false;
    },
    async withdraw() {
      const found = await findItem();
      if (!found) return;
      if (found.item.shareKey) withdrawnKeys.add(found.item.shareKey);
      await setSharing(writer(), actor, ITEM, { visibility: "private" });
      hasWithdrawn = true;
    },
    async takeSnapshot() {
      snapshots.push(await readTables());
    },
    async restoreDatabase() {
      await settle();
      await writeTables(pick(snapshots));
      await rebuild();
    },
    async backUp() {
      if (await findItem()) backups.push(await backUp());
    },
    async importBackup() {
      if (backups.length === 0) return;
      await settle();
      // Another backup may have come first, and have been interrupted.
      if (random() < 0.3) await importBackup(pick(backups), storeWithoutJournal).catch(() => {});
      await importBackup(pick(backups));
      await rebuild();
    },
    /** The account is gone, and only the last backup is left. */
    async startOver() {
      const last = backups.at(-1);
      if (!last) return;
      await eraseBucket();
      await writeTables(new Map());
      snapshots.splice(1);
      backups = [last];
      await importBackup(last);
      await rebuild();
      hasWithdrawn = last.sharing?.visibility === "private";
      withdrawnKeys.clear();
    },
    hourly: () => runHourlyMaintenance(store),
    daily: () => runDailyMaintenance(store, Date.now() + 2 * 24 * 60 * 60 * 1000),
  };
  const weights: Record<keyof typeof operations, number> = {
    publish: 4,
    share: 6,
    withdraw: 5,
    takeSnapshot: 4,
    restoreDatabase: 5,
    backUp: 2,
    importBackup: 2,
    startOver: 1,
    hourly: 1,
    daily: 2,
  };
  const names = (Object.keys(weights) as (keyof typeof operations)[]).flatMap((name) =>
    Array.from({ length: weights[name] }, () => name),
  );

  for (let step = 0; step < STEPS; step++) {
    const name = step === 0 ? "publish" : pick(names);
    log.push(name);
    await operations[name]();
    const found = await findItem();
    for (const { version, title } of found?.versions ?? []) {
      const from = { version };
      const page = await openLibraryFile(store, actor, ITEM, from, "site", "index.html");
      expect(await new Response(page.body).text()).toBe(title);
      const shown = LEVEL[found?.item.visibility ?? "private"];
      expect(shown, title).toBeLessThanOrEqual(agreed.get(title) ?? 0);
    }
    expect([...withdrawnKeys]).not.toContain(found?.item.shareKey);
    if (hasWithdrawn) expect(found?.item.visibility).toBe("private");
  }
}

it.each(SEEDS)("keeps its promises in any order of events, seed %i", async (seed) => {
  const log: string[] = [];
  await run(seed, log).catch((error: Error) => {
    error.message = `${error.message}\nafter ${log.join(", ")}`;
    throw error;
  });
});

it.each(SEEDS.slice(0, 30))("brings back exactly what was there, seed %i", async (seed) => {
  const random = randomNumbers(seed);
  await eraseBucket();
  await writeTables(new Map());
  const snapshots: Tables[] = [new Map()];
  let latest = 0;
  for (let step = 0; step < 10; step++) {
    const choice = latest === 0 ? 0 : Math.floor(random() * 5);
    if (choice < 2) await publish(ITEM, latest++, `exact ${seed}-${step}`);
    else {
      const visibility = (["private", "link", "public"] as const)[choice - 2] ?? "private";
      await setSharing(store, actor, ITEM, { visibility, expectedVersion: latest });
    }
    snapshots.push(await readTables());
  }
  const before = await readState();
  const backup = await backUp();
  const goBack = () => writeTables(snapshots[Math.floor(random() * snapshots.length)] ?? new Map());

  await goBack();
  await rebuild();
  expect(await readState()).toEqual(before);
  expect(await runHourlyMaintenance(store)).toMatchObject({ state: "current" });

  // The same from a backup, over any earlier state and with or without a journal.
  await goBack();
  if (random() < 0.5) {
    const { objects: records } = await bucket.list({ prefix: "journal/" });
    await bucket.delete(records.map(({ key }) => key));
  }
  await importBackup(backup);
  await rebuild();
  expect(await readState()).toEqual(before);
});
