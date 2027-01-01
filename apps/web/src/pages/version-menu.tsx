import type { ItemSummary, VersionSummary } from "@keepstuff/core";
import { ChevronDown } from "lucide-react";
import { Button } from "../components/ui/button.tsx";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "../components/ui/dropdown-menu.tsx";
import { draftAt, nameOf, type Shown } from "../library.ts";
import { exact, moment } from "../time.ts";

type VersionMenuProps = {
  item: ItemSummary;
  /** None, as long as they are on their way. */
  versions: readonly VersionSummary[] | undefined;
  /** The one in the preview. */
  seen: Shown;
  /** The same, or none if it is not among those that can be chosen. */
  marked: Shown | null;
  failed: boolean;
  pick: (which: Shown) => void;
};

/** Says which version is in the preview. If there are others, they can be chosen here. */
export function VersionMenu({ item, versions, seen, marked, failed, pick }: VersionMenuProps) {
  const draft = draftAt(item);
  const face = seen === "draft" ? "text-brand" : "fact";
  if (item.latestVersion + (draft ? 1 : 0) < 2) {
    // What is read out is next to it.
    return (
      <span aria-hidden className={`shrink-0 pl-2 font-medium text-foreground ${face}`}>
        {nameOf(seen)}
      </span>
    );
  }
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button
            variant="ghost"
            size="sm"
            className="shrink-0 px-2 text-foreground"
            aria-label={`${nameOf(seen)}, choose a version`}
          />
        }
      >
        <span className={face}>{nameOf(seen)}</span>
        <ChevronDown className="text-muted-foreground" />
      </DropdownMenuTrigger>
      <DropdownMenuContent className="max-h-[min(var(--available-height),22rem)] w-80 max-w-(--available-width)">
        <DropdownMenuRadioGroup value={marked} onValueChange={pick}>
          {draft && (
            <DropdownMenuRadioItem value="draft" closeOnClick>
              <span className="font-medium text-brand">Draft</span>
              <When at={draft} />
            </DropdownMenuRadioItem>
          )}
          {versions?.map(({ version, title, publishedAt }) => (
            <DropdownMenuRadioItem key={version} value={version} closeOnClick>
              <span className="fact shrink-0 font-medium">v{version}</span>
              {version === item.latestVersion && (
                <span className="shrink-0 text-[0.8125rem] text-muted-foreground">Latest</span>
              )}
              {title !== item.title && (
                <span
                  className="min-w-0 truncate text-[0.8125rem] text-muted-foreground"
                  title={title}
                >
                  {title}
                </span>
              )}
              <When at={publishedAt} />
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
        {!versions && (
          <p role="status" className="px-1.5 py-1 text-[0.8125rem] text-muted-foreground">
            {failed ? "The versions couldn’t be loaded." : "Loading…"}
          </p>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function When({ at }: { at: string }) {
  return (
    <time
      dateTime={at}
      title={exact(at)}
      className="fact ml-auto shrink-0 pl-2 text-muted-foreground"
    >
      {moment(at)}
    </time>
  );
}
