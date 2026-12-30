import type { ItemSummary, VersionSummary } from "@keepstuff/core";
import { FileX, Wrench } from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";
import { isGone } from "../api.ts";
import { ButtonLink } from "../components/button-link.tsx";
import { CopyButton } from "../components/copy.tsx";
import { Logo, ThemeButton } from "../components/header.tsx";
import { useSignedOut } from "../components/health.tsx";
import { Failure, Message } from "../components/message.tsx";
import { Page } from "../components/page-frame.tsx";
import { Button } from "../components/ui/button.tsx";
import { Skeleton } from "../components/ui/skeleton.tsx";
import {
  draftAt,
  exact,
  inline,
  isShared,
  LATE,
  latestOf,
  moment,
  newsOf,
  targetOf,
  titleOf,
} from "../library.ts";
import { together, useCatchUp, useItem, useListed, useMaintenance } from "../queries.ts";
import { go, type Shown, useRoute } from "../route.ts";

/**
 * A page at its full size, for what only the owner can open: private pages, drafts and older
 * versions. It looks like the page that readers get from a share link. See share-page.ts in the
 * content Worker.
 */
export function Reader({ id }: { id: string }) {
  const { version } = useRoute();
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
  if (isOpen) return <Opened key={asked} item={item} versions={versions} />;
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
    <div data-scroll className="fixed inset-0 flex flex-col overflow-auto bg-background">
      <header className="flex h-16 shrink-0 items-center gap-2 px-5 two:px-8">
        <Logo />
        <ButtonLink
          variant="ghost"
          to={{ page: "library" }}
          className="ml-auto text-muted-foreground"
        >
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

type OpenedProps = { item: ItemSummary; versions: readonly VersionSummary[] };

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

function Opened({ item, versions }: OpenedProps) {
  const { version } = useRoute();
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
  /** Said in the header instead of the date, so that the page below never moves. */
  const news = signedOut
    ? {
        text: "Your sign-in has expired. This page stays as it is.",
        button: (
          <ButtonLink variant="outline" size="sm" to="/" apart>
            Sign in again
          </ButtonLink>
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
                  go({ page: "read", item: item.id, version: null }, "replace");
                else setHeld(facts(item, versions, next));
              }}
            >
              Update
            </Button>
          ),
        }
      : again && {
          text: LATE,
          button: (
            <Button size="sm" onClick={again}>
              Reload
            </Button>
          ),
        };
  return (
    <div className="fixed inset-0 flex flex-col bg-background">
      <header className="flex min-h-12 shrink-0 items-center gap-3 border-b px-4 py-2 max-[30rem]:flex-wrap max-[30rem]:gap-y-1">
        <span className="block w-6 overflow-hidden">
          <Logo />
        </span>
        <div className="flex min-w-0 flex-1 gap-x-3 max-[30rem]:order-1 max-[30rem]:basis-full max-two:flex-col two:items-center">
          <h1
            className="font-medium break-words outline-none max-two:line-clamp-2 two:truncate"
            title={title}
          >
            {title}
          </h1>
          {/* On a phone as high as a button from the start. */}
          <div
            role="status"
            className="flex min-w-0 items-center gap-3 max-two:min-h-10 max-two:justify-between two:has-[p]:shrink-0"
          >
            {news ? (
              <>
                <span title={news.text} className="min-w-0 truncate text-[0.8125rem]">
                  {news.text}
                </span>
                <span className="shrink-0">{news.button}</span>
              </>
            ) : (
              <>
                <p className="text-[0.8125rem] text-muted-foreground max-[18rem]:shrink min-[18rem]:*:whitespace-nowrap two:whitespace-nowrap">
                  <span className="fact">
                    {shown === "draft" ? <span className="font-sans">Draft</span> : `v${shown}`}
                    {at && (
                      <>
                        {" · "}
                        <time dateTime={at} title={exact(at)}>
                          <span className="max-two:hidden">
                            {shown === "draft" ? "Saved" : "Published"} {inline(at)}
                          </span>
                          <span className="two:hidden">{moment(at)}</span>
                        </time>
                      </>
                    )}
                    {alone && " ·"}
                  </span>
                  {alone && (
                    <>
                      {" "}
                      <span>
                        Only you<span className="max-two:hidden"> can see this</span>
                      </span>
                    </>
                  )}
                </p>
                {isOld && (
                  <ButtonLink
                    variant="ghost"
                    size="sm"
                    className="shrink-0"
                    to={item.shareUrl ?? { page: "read", item: item.id, version: null }}
                  >
                    <span>
                      See v{latest}
                      <span className="max-two:sr-only">, the latest</span>
                    </span>
                  </ButtonLink>
                )}
              </>
            )}
          </div>
        </div>
        <div className="ml-auto flex max-w-full shrink-0 flex-wrap items-center justify-end gap-1">
          {link && (
            <CopyButton
              key={shown}
              text={link}
              label={version === null ? "Copy link" : `Copy v${shown} link`}
            />
          )}
          <ButtonLink
            variant="ghost"
            to={{ page: "library", item: item.id, detail: true, version }}
            className="text-muted-foreground"
          >
            Manage
          </ButtonLink>
          <ThemeButton />
        </div>
      </header>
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
