import type { ItemSummary, ShareResult, VersionSummary, Visibility } from "@keepstuff/core";
import { cn } from "cn";
import { toast } from "sonner";
import { api } from "../api.ts";
import type { Question } from "../components/confirm.tsx";
import { draftAt, isShared, VISIBILITY } from "../library.ts";
import { changed, shared } from "../queries.ts";
import { inline, moment } from "../time.ts";

/** What to ask, and what to do after a yes. Where the focus goes is up to the page that asks. */
type Asked = Pick<Question, "title" | "body" | "confirm" | "busy" | "danger" | "act">;

/** The answer came after a later decision, from another window or an agent. */
const overtaken = (item: ItemSummary) =>
  toast(`Who can view “${item.title}” just changed again. You’re seeing the current setting.`);

export function restoreQuestion(item: ItemSummary, old: VersionSummary): Asked {
  const { latestVersion, title } = item;
  const next = latestVersion + 1;
  return {
    title: `Restore v${old.version} of “${title}”?`,
    body: (
      <>
        <p>
          v{old.version} ({inline(old.publishedAt)}) is published again as v{next}. v{latestVersion}{" "}
          stays in the history.
        </p>
        <p>
          Its summary comes back too
          {old.title === title ? "." : `, and the title goes back to “${old.title}”.`} The tags stay
          as they are now.
        </p>
        {isShared(item) && (
          <p>This page is shared, so readers see the restored version right away.</p>
        )}
        <p>The page in the preview starts over then.</p>
      </>
    ),
    confirm: `Publish as v${next}`,
    busy: "Publishing…",
    act: async () => changed(await api.restoreVersion(item.id, old.version, item)),
  };
}

export function unshareQuestion(item: ItemSummary, done: () => void): Asked {
  return {
    title: `Stop sharing “${item.title}”?`,
    // Waits for nothing: a version nobody has seen is one more reason to stop.
    body: (
      <>
        <Facts item={item} />
        <p>The link, links to fixed versions and all embeds stop working right away.</p>
        <p>
          {item.visibility === "public"
            ? "If you make it public again later, the same address works again."
            : "If you share it by link again later, it gets a new link."}
        </p>
      </>
    ),
    confirm: "Stop sharing",
    busy: "Stopping…",
    danger: true,
    act: async () => {
      if (shared(await api.share(item.id, "private", item))) done();
      else overtaken(item);
    },
  };
}

export function shareQuestion(
  item: ItemSummary,
  versions: readonly VersionSummary[],
  next: Exclude<Visibility, "private">,
  done: (result: ShareResult) => void,
): Asked {
  const { latestVersion, publishedAt, title, visibility } = item;
  const isPublic = next === "public";
  const older = versions.slice(1);
  return {
    title: isPublic ? `Make “${title}” public?` : `Share “${title}” by link?`,
    body: (
      <>
        <p>
          {isPublic
            ? "Anyone can open it, and it shows up in Explore."
            : "Anyone with the link can open it. It won’t show up in Explore."}{" "}
          Readers see v{latestVersion} ({inline(publishedAt ?? "")}), and every version you publish
          later.
        </p>
        {visibility === "link" && <p>The link you already shared keeps working.</p>}
        {visibility === "public" && (
          <p>
            The public address and its embeds stop working. A link from before it was public keeps
            working. To end that too, stop sharing first.
          </p>
        )}
        {/* By link they were open already, but only to those who have it. */}
        {older.length > 0 && visibility !== "public" && (
          <>
            <p>
              {isPublic ? "Anyone" : "They"} can also open{" "}
              {older.length === 1
                ? "this older version, by its own link."
                : `these ${older.length} older versions, by their own links.`}{" "}
              Check that nothing in there should stay private.
            </p>
            <Older versions={older} title={title} />
          </>
        )}
      </>
    ),
    confirm: isPublic ? "Make public" : "Share by link",
    busy: "Sharing…",
    act: async () => {
      const result = await api.share(item.id, next, item);
      if (shared(result)) done(result);
      else overtaken(item);
    },
  };
}

export function deleteQuestion(item: ItemSummary, isGuest: boolean): Asked {
  const { latestVersion } = item;
  const draft = draftAt(item);
  const versions =
    latestVersion === 1
      ? "Its only version"
      : latestVersion === 2
        ? "Both versions"
        : `All ${latestVersion} versions`;
  return {
    title: `Delete “${item.title}”?`,
    body: (
      <>
        <Facts item={item} />
        <p>
          {latestVersion > 0
            ? `${versions}${draft ? " and the draft" : ""} will be deleted.`
            : "The draft will be deleted."}
          {isShared(item) && " Its link and embeds stop working right away."}
        </p>
        <p>
          {isGuest
            ? "You can’t undo this."
            : "You can’t undo this here. KeepStuff keeps the files for 30 days before it removes them. Backups may keep copies longer."}
        </p>
      </>
    ),
    confirm: "Delete",
    busy: "Deleting…",
    danger: true,
    act: () => api.deleteItem(item.id, latestVersion, item.draftRevision),
  };
}

/** What the question is about, to compare with what was meant. */
function Facts({ item }: { item: ItemSummary }) {
  const draft = draftAt(item);
  return (
    <div className="flex flex-col rounded-lg border px-3 py-2 text-[0.8125rem] text-foreground">
      <span>
        {VISIBILITY[item.visibility].name}
        {item.publishedAt && (
          <span className="fact">
            {" · "}v{item.latestVersion} · Published {inline(item.publishedAt)}
          </span>
        )}
      </span>
      {draft && (
        <span>
          Draft<span className="fact"> · Saved {inline(draft)}</span>
        </span>
      )}
      <span className="fact text-muted-foreground">{item.id}</span>
    </div>
  );
}

function Older({ versions, title }: { versions: readonly VersionSummary[]; title: string }) {
  // A few are shown in full, and scroll with the rest of the question.
  const many = versions.length > 4;
  return (
    // The line around it stays when the list fades.
    <div className="rounded-lg border">
      <ul
        data-fades={many ? "" : undefined}
        tabIndex={many ? 0 : undefined}
        aria-label="Older versions"
        className={cn(
          "rounded-lg px-3 py-1.5 text-[0.8125rem]",
          many && "max-h-28 overflow-auto max-[26rem]:max-h-40 tight:max-h-none",
        )}
      >
        {versions.map((version) => (
          <li
            key={version.version}
            className="flex gap-3 py-0.5 max-[26rem]:flex-wrap max-[26rem]:gap-x-2 max-[26rem]:gap-y-0"
          >
            <span className="fact w-6 shrink-0 text-foreground">v{version.version}</span>
            {/* As in the history: only a title that is another one. */}
            {version.title !== title && (
              <span
                className="min-w-0 flex-1 truncate max-[26rem]:order-first max-[26rem]:basis-full max-[26rem]:pt-1 max-[26rem]:whitespace-normal"
                title={version.title}
              >
                {version.title}
              </span>
            )}
            <span className="fact ml-auto shrink-0 max-[18rem]:shrink">
              {moment(version.publishedAt)}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}
