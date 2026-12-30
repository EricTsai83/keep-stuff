import type { ItemSummary, VersionSummary } from "@keepstuff/core";
import { cn } from "cn";
import { Ellipsis, Eye, Link2, RotateCcw } from "lucide-react";
import { type ReactNode, useRef, useState } from "react";
import { copy } from "../components/copy.tsx";
import { Badge } from "../components/ui/badge.tsx";
import { Button } from "../components/ui/button.tsx";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "../components/ui/dropdown-menu.tsx";
import { draftAt, exact, isShared, moment } from "../library.ts";
import { useMaintenance } from "../queries.ts";
import type { Shown } from "../route.ts";

/** How many versions show before the button for the others. */
const FEW = 5;

/** Whose history was opened up, to find it that way after a visit to another page. */
let opened = "";

type HistoryProps = {
  item: ItemSummary;
  versions: readonly VersionSummary[];
  /** None, if it is not in the history. */
  shown: Shown | null;
  /** Gives back where the focus went, if not where it was. */
  pick: (which: Shown) => HTMLElement | null;
  restore: (number: number) => void;
};

export function History({ item, versions, shown, pick, restore }: HistoryProps) {
  const [all, setAll] = useState(opened === item.id);
  const target = useRef<HTMLElement>(null);
  const asking = useRef(false);
  const list = useRef<HTMLOListElement>(null);
  const closed = useMaintenance();
  const draft = draftAt(item);
  const hidden = versions.length > FEW + 1 && !all;
  const picked = versions.findIndex(({ version }) => version === shown);
  const rows = hidden && picked < FEW ? versions.slice(0, FEW) : versions;
  return (
    <section className="min-w-0">
      <h3 className="mb-1.5 font-medium">Versions</h3>
      <ol ref={list} className="-mx-2 flex flex-col">
        {draft && (
          <Row active={shown === "draft"} pick={() => pick("draft")} at={draft}>
            <span className="font-medium text-brand">Draft</span>
          </Row>
        )}
        {rows.map(({ version: number, publishedAt: at, title, versionUrl }) => (
          <Row
            key={number}
            active={shown === number}
            pick={() => pick(number)}
            at={at}
            menu={
              // Also while its new link is still on the way.
              (isShared(item) || number !== item.latestVersion) && (
                <DropdownMenu>
                  <DropdownMenuTrigger
                    render={
                      <Button
                        variant="ghost"
                        size="icon-sm"
                        className="text-muted-foreground"
                        aria-label={`Actions for v${number}`}
                      />
                    }
                  >
                    <Ellipsis />
                  </DropdownMenuTrigger>
                  <DropdownMenuContent
                    align="end"
                    className="w-48"
                    finalFocus={() => {
                      const away = asking.current || !!target.current;
                      asking.current = false;
                      target.current = null;
                      return !away;
                    }}
                  >
                    <DropdownMenuItem
                      onClick={() => {
                        target.current = pick(number);
                        const to = target.current;
                        setTimeout(() => to?.focus({ preventScroll: true }));
                      }}
                    >
                      <Eye />
                      Preview
                    </DropdownMenuItem>
                    {versionUrl && (
                      <DropdownMenuItem onClick={() => copy(versionUrl, `Link to v${number}`)}>
                        <Link2 />
                        Copy v{number} link
                      </DropdownMenuItem>
                    )}
                    {number !== item.latestVersion && (
                      <DropdownMenuItem
                        disabled={closed}
                        onClick={() => {
                          asking.current = true;
                          restore(number);
                        }}
                      >
                        <RotateCcw />
                        Restore…
                      </DropdownMenuItem>
                    )}
                  </DropdownMenuContent>
                </DropdownMenu>
              )
            }
          >
            <span className="fact shrink-0 font-medium whitespace-nowrap">v{number}</span>
            {title !== item.title && (
              <span
                className="min-w-0 truncate text-[0.8125rem] text-muted-foreground"
                title={title}
              >
                {title}
              </span>
            )}
            {number === item.latestVersion && (
              <Badge
                variant="outline"
                className="shrink-0 rounded-md border-foreground/15 font-normal text-muted-foreground"
              >
                Current
              </Badge>
            )}
          </Row>
        ))}
      </ol>
      {rows.length < versions.length && (
        <Button
          variant="ghost"
          size="sm"
          className="-ml-[calc(0.625rem+1px)] text-muted-foreground"
          onClick={() => {
            const next = list.current?.children.length ?? 0;
            setAll(true);
            opened = item.id;
            setTimeout(() => list.current?.children[next]?.querySelector("button")?.focus());
          }}
        >
          Show {versions.length - rows.length} older versions
        </Button>
      )}
    </section>
  );
}

type RowProps = {
  active: boolean;
  pick: () => void;
  at: string;
  menu?: ReactNode;
  children: ReactNode;
};

function Row({ active, pick, at, menu, children }: RowProps) {
  return (
    <li
      className={cn(
        "flex items-center rounded-md pr-1 hover:bg-hover",
        active && "bg-accent hover:bg-accent",
      )}
    >
      <button
        type="button"
        aria-pressed={active}
        onClick={pick}
        className="flex min-h-9 min-w-0 flex-1 max-two:min-h-10 pointer-coarse:min-h-10 items-center gap-2 rounded-md px-2 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <span className="flex min-w-0 flex-1 items-baseline gap-2 max-[14rem]:flex-wrap">
          {children}
          <time
            dateTime={at}
            title={exact(at)}
            className="fact ml-auto shrink-0 text-muted-foreground"
          >
            {moment(at)}
          </time>
        </span>
      </button>
      <span className="grid w-8 place-items-center max-two:w-10">{menu}</span>
    </li>
  );
}
