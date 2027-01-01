import type { SystemStatus } from "@keepstuff/core";
import { Link } from "@tanstack/react-router";
import { Fragment, type ReactNode, useSyncExternalStore } from "react";
import { isSignedOut, onSignIn } from "../api.ts";
import { queryClient, useGuest, useItems, useSystem } from "../queries.ts";
import { inline } from "../time.ts";

const DAY = 24 * 60 * 60 * 1000;
const BACKUP_WARNING_MS = 2 * DAY;
/** The scheduled work runs every hour. */
const SCHEDULE_WARNING_MS = 3 * 60 * 60 * 1000;

type Problem = {
  name: string;
  /**
   * Shows on every page, at the bottom if it comes up while somebody reads, so that nothing moves.
   * The others only show in Settings.
   */
  everywhere?: "top" | "bottom";
  /** Nothing is wrong. It is only good to know. */
  calm?: boolean;
  title: string;
  text: ReactNode;
  /** What to run against it. */
  command?: string;
};

const since = (iso: string) => Date.now() - Date.parse(iso);
const count = (number: number, one: string, more: string) =>
  `${number} ${number === 1 ? one : more}`;

/** Everything the owner should know about. One place, so that it is the same everywhere. */
function problemsOf(status: SystemStatus | undefined): Problem[] {
  if (!status) return [];
  const { maintenance, cleanupProblem, missingFiles, pendingRecords } = status;
  const { lastMaintenanceAt, lastBackupAt } = status;
  const problems: Problem[] = [];
  if (maintenance) {
    problems.push({
      name: "maintenance",
      everywhere: "top",
      title: "Maintenance is on.",
      text: "Readers can’t open any page. You can still stop sharing and manage tokens.",
    });
  }
  if (cleanupProblem === "DATABASE_BEHIND") {
    problems.push({
      name: "behind",
      everywhere: "top",
      title: "The database is older than the recovery records.",
      text: maintenance ? (
        <>
          Rebuild it in <SettingsLink /> before you turn maintenance off, or pages you stopped
          sharing come back.
        </>
      ) : (
        "Pages you stopped sharing may be visible again. Rebuild it as described under “Restore” in the operations guide."
      ),
    });
  }
  if (missingFiles > 0) {
    problems.push({
      name: "damaged",
      everywhere: "top",
      title: `${count(missingFiles, "file is", "files are")} missing.`,
      text: (
        <>
          <Damaged ids={status.damagedItems} /> See “Restore” in the operations guide.
        </>
      ),
    });
  }
  if (pendingRecords > 0) {
    const them = pendingRecords === 1 ? "it is" : "they are";
    problems.push({
      // Only in the settings, where a restore begins. Each publication waits for a moment, too.
      name: "pending",
      title: `${count(pendingRecords, "recovery record is", "recovery records are")} waiting.`,
      text: `KeepStuff tries again every hour. Don’t restore the database until ${them} done.`,
    });
  }
  if (!maintenance && lastMaintenanceAt && since(lastMaintenanceAt) > SCHEDULE_WARNING_MS) {
    problems.push({
      name: "stopped",
      title: "The hourly check has stopped.",
      text: "Look for the reason in Workers Logs at Cloudflare.",
    });
  }
  if (cleanupProblem === "FAILED") {
    problems.push({
      name: "cleanup",
      title: "The last cleanup didn’t finish.",
      text: "It runs again tomorrow. The reason is in Workers Logs at Cloudflare.",
    });
  }
  // Nothing to lose yet in an empty library.
  if (status.items > 0 && (!lastBackupAt || since(lastBackupAt) > BACKUP_WARNING_MS)) {
    const title = lastBackupAt
      ? `No backup for ${Math.floor(since(lastBackupAt) / DAY)} days.`
      : "No backup yet.";
    problems.push({
      name: "backup",
      title,
      text: maintenance
        ? "Exporting works again once maintenance is off."
        : "Run this on a computer that is signed in:",
      ...(!maintenance && { command: "keepstuff export --out ./backup" }),
    });
  }
  return problems;
}

const endOf = (endsAt: string): Problem => ({
  name: "trial",
  everywhere: "top",
  calm: true,
  title: "This is a trial.",
  text: `It ends ${inline(endsAt)}. Then you can’t open your pages any more, and they are deleted.`,
});

export const useSignedOut = () => useSyncExternalStore(onSignIn, isSignedOut);

export function useProblems(): Problem[] {
  const system = useSystem().data;
  const guest = useGuest();
  const problems = !guest
    ? problemsOf(system ?? undefined)
    : guest.endsAt
      ? [endOf(guest.endsAt)]
      : [];
  const signedOut = useSignedOut();
  // As long as there is nothing else to see, that is what the page itself says.
  const hasSome = queryClient
    .getQueryCache()
    .getAll()
    .some(({ state }) => state.data !== undefined);
  if (!signedOut || !hasSome) return problems;
  const again = (
    <>
      <button type="button" onClick={() => location.reload()} className={LINK}>
        Reload the page
      </button>{" "}
      to sign in again.
    </>
  );
  return [
    { name: "signed-out", everywhere: "bottom", title: "Your sign-in has expired.", text: again },
    ...problems,
  ];
}

const LINK = "underline underline-offset-3";

function SettingsLink() {
  return (
    <Link to="/settings/admin" className={LINK}>
      Settings
    </Link>
  );
}

/** A link to an item, by its title if that is known. */
export function ItemLink({ id }: { id: string }) {
  const title = useItems().data?.find((item) => item.id === id)?.title;
  return (
    <Link to="/artifact/$id" params={{ id }} className={LINK}>
      {title ?? id}
    </Link>
  );
}

function Damaged({ ids }: { ids: readonly string[] }) {
  return (
    <>
      {ids.map((id, i) => (
        <Fragment key={id}>
          {i > 0 && ", "}
          <ItemLink id={id} />
        </Fragment>
      ))}{" "}
      may not open.
    </>
  );
}
