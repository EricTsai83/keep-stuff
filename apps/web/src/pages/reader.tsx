import type { ItemSummary, VersionSummary } from "@keepstuff/core";
import { useNavigate } from "@tanstack/react-router";
import { cn } from "cn";
import { FileX, Wrench } from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";
import { DASHBOARD } from "../addresses.ts";
import { isGone } from "../api.ts";
import { Logo, ThemeButton } from "../components/brand.tsx";
import { ButtonAnchor, ButtonLink, PageLink } from "../components/button-link.tsx";
import { CopyButton } from "../components/copy-button.tsx";
import { Failure } from "../components/failure.tsx";
import { useSignedOut } from "../components/health.tsx";
import { Message } from "../components/message.tsx";
import { PageBar } from "../components/page-bar.tsx";
import { Page } from "../components/page-frame.tsx";
import { Button } from "../components/ui/button.tsx";
import { Skeleton } from "../components/ui/skeleton.tsx";
import {
  draftAt,
  isShared,
  LATE,
  latestOf,
  newsOf,
  type Shown,
  searchFor,
  targetOf,
  titleOf,
} from "../library.ts";
import { together, useCatchUp, useItem, useListed, useMaintenance } from "../queries.ts";

/**
 * A page at its full size, for what only the owner can open: private pages, drafts and older
 * versions. It looks like the page that readers get from a share link. See share.tsx.
 */
export function Reader({ id, version }: { id: string; version: Shown | null }) {
  const detailed = useItem(id);
  const { data, error, refetch } = detailed;
  const { item, versions = [], itemBehind } = together(useListed(id), data);
  useCatchUp(itemBehind, detailed);
  const closed = useMaintenance();
  const known =
    item &&
    (version === "draft"
      ? draftAt(item)
      : version === null ||
        version === item.latestVersion ||
        versions.some((one) => one.version === version));
  // Once it is open it stays, also when the draft it shows is published or thrown away meanwhile.
  const [opened, setOpened] = useState<string | null>(null);
  const asked = String(version);
  const isOpen = !!data && !!item && (!!known || opened === asked);
  useEffect(() => {
    if (isOpen) setOpened(asked);
    else if (data || error) document.title = "Page not available · KeepStuff";
  }, [isOpen, asked, data, error]);

  if (closed) {
    return (
      <Alone>
        <Message
          icon={<Wrench />}
          title="Closed for maintenance"
          text="Pages open again afterwards."
        />
      </Alone>
    );
  }
  if (isOpen) return <Opened key={asked} item={item} versions={versions} version={version} />;
  if (!data && !error) {
    return (
      <div role="status" aria-label="Loading" className="fixed inset-0 bg-background">
        <div className="h-12 border-b" />
      </div>
    );
  }
  return (
    <Alone>
      {data || isGone(error) ? (
        <Message
          icon={<FileX />}
          title="This page isn’t available"
          text="It may have been deleted, or it never had this version."
        />
      ) : (
        error && <Failure error={error} retry={() => refetch()} />
      )}
    </Alone>
  );
}

function Alone({ children }: { children: ReactNode }) {
  return (
    <div
      data-scroll
      data-fades=""
      className="fixed inset-0 flex flex-col overflow-auto bg-background"
    >
      <header className="flex h-16 shrink-0 items-center gap-2 px-5 two:px-8">
        <Logo />
        <ButtonLink variant="ghost" to={DASHBOARD} className="ml-auto text-muted-foreground">
          Library
        </ButtonLink>
        <ThemeButton />
      </header>
      <main className="grid flex-1 place-items-center pb-24 [@media(height<32rem)]:pb-4">
        {children}
      </main>
    </div>
  );
}

type OpenedProps = {
  item: ItemSummary;
  versions: readonly VersionSummary[];
  version: Shown | null;
};

/** Everything the page says about itself, as long as it is the same page. */
const facts = (item: ItemSummary, versions: readonly VersionSummary[], shown: Shown) => ({
  shown,
  target: targetOf(item, shown),
  title: titleOf(item, versions, shown),
  at:
    shown === "draft"
      ? draftAt(item)
      : (versions.find((one) => one.version === shown)?.publishedAt ??
        (shown === item.latestVersion ? item.publishedAt : null)),
});

function Opened({ item, versions, version }: OpenedProps) {
  const navigate = useNavigate();
  const signedOut = useSignedOut();
  const latest = latestOf(item);
  // What is published or saved meanwhile must not take away what somebody is working with.
  const [held, setHeld] = useState(() => facts(item, versions, version ?? latest));
  const { shown, target, title, at } = held;
  useEffect(() => {
    document.title = `${title} · KeepStuff`;
  }, [title]);
  const alone = shown === "draft" || !isShared(item);
  const link =
    version === null ? item.shareUrl : versions.find((one) => one.version === version)?.versionUrl;
  const isOld = version !== null && version !== "draft" && version !== latest;
  /** What is there now instead of what is shown. */
  const next: Shown | null =
    shown === "draft"
      ? draftAt(item)
        ? item.draftRevision === target.number
          ? null
          : "draft"
        : latest
      : version === null && shown !== latest
        ? latest
        : null;
  const [again, setAgain] = useState<(() => void) | null>(null);
  /** Said on top of the page, so that nothing moves. */
  const news = signedOut
    ? {
        text: "Your sign-in has expired.",
        button: (
          // In another tab, so that this one keeps what is in it.
          <ButtonAnchor variant="outline" size="sm" href={DASHBOARD} target="_blank" rel="noopener">
            Sign in again
          </ButtonAnchor>
        ),
      }
    : next
      ? {
          text: newsOf(next),
          button: (
            <Button
              size="sm"
              onClick={() => {
                // The draft was asked for by its address, and there is none any more.
                if (version === "draft" && next !== "draft")
                  navigate({ to: "/artifact/$id/read", params: { id: item.id }, replace: true });
                else setHeld(facts(item, versions, next));
              }}
            >
              Update
            </Button>
          ),
        }
      : again
        ? {
            text: LATE,
            button: (
              <Button size="sm" onClick={again}>
                Reload
              </Button>
            ),
          }
        : null;
  return (
    <div className="fixed inset-0 flex flex-col bg-background">
      <PageBar
        title={title}
        version={shown === "draft" ? <span className="font-sans">Draft</span> : `v${shown}`}
        at={at ?? null}
        isDraft={shown === "draft"}
        note={
          alone && (
            <span>
              Only&nbsp;you<span className="max-two:hidden"> can see this</span>
            </span>
          )
        }
        beside={
          version !== null &&
          version !== "draft" && (
            <PageLink
              item={item}
              version={null}
              variant="ghost"
              size="sm"
              // Its room is kept, as a newer one may come out.
              className={cn("shrink-0", !isOld && "invisible")}
            >
              <span>
                See v{latest}
                <span className="max-two:sr-only">, the latest</span>
              </span>
            </PageLink>
          )
        }
        news={news}
      >
        {link && (
          <CopyButton
            key={link}
            text={link}
            label={version === null ? "Copy link" : `Copy v${shown} link`}
            labelClass="max-two:sr-only"
          />
        )}
        <ButtonLink
          variant="ghost"
          to="/artifact/$id"
          params={{ id: item.id }}
          search={searchFor(version)}
          className="text-muted-foreground"
        >
          Manage
        </ButtonLink>
      </PageBar>
      <main className="relative flex min-h-0 flex-1 flex-col">
        <Page
          id={item.id}
          target={target}
          onLate={(renew) => setAgain(() => renew)}
          title={title}
          className="min-h-0 w-full flex-1"
          wait={<Skeleton className="absolute inset-0 rounded-none" />}
          failed={(error, again) => <Failure error={error} retry={again} />}
        />
      </main>
    </div>
  );
}
