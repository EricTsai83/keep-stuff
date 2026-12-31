import {
  managePath,
  type SharedPage,
  type SharedPageVersion,
  type SharedVersions,
  versionsUrl,
  WORK_SANDBOX,
} from "@keepstuff/core";
import { FileX } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { ButtonAnchor } from "../components/button-link.tsx";
import { CopyButton } from "../components/copy-button.tsx";
import { Message } from "../components/message.tsx";
import { PageBar } from "../components/page-bar.tsx";
import { ManageLink } from "../components/public-frame.tsx";
import { Button } from "../components/ui/button.tsx";
import { inAttribute } from "../html.ts";
import { newsOf } from "../library.ts";

const CHECK_INTERVAL_MS = 60_000;
const MAX_INTERVAL_MS = 10 * 60_000;
const CHECK_TIMEOUT_MS = 20_000;

/**
 * Asks for new versions while the page can be seen. The latest one, or null once nobody may see any
 * of them.
 */
function useLatest(first: SharedPageVersion, shareUrl: string): SharedPageVersion | null {
  const [latest, setLatest] = useState<SharedPageVersion | null>(first);
  useEffect(() => {
    let interval = CHECK_INTERVAL_MS;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let isChecking = false;
    const stop = new AbortController();
    const { signal } = stop;
    const schedule = () => {
      clearTimeout(timer);
      if (!document.hidden && !signal.aborted) timer = setTimeout(check, interval);
    };
    const check = async () => {
      if (isChecking) return; // The check under way schedules the next one.
      isChecking = true;
      try {
        const response = await fetch(versionsUrl(shareUrl), {
          cache: "no-cache",
          // Without a limit, a connection that hangs would end the checks for good.
          signal: AbortSignal.any([signal, AbortSignal.timeout(CHECK_TIMEOUT_MS)]),
        });
        if (response.status === 404) {
          stop.abort();
          return setLatest(null);
        }
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const [next] = ((await response.json()) as SharedVersions).versions;
        interval = CHECK_INTERVAL_MS;
        if (next) setLatest((now) => (now && next.version > now.version ? next : now));
      } catch {
        // Offline or a brief outage. Keep showing the page and ask less often.
        interval = Math.min(interval * 2, MAX_INTERVAL_MS);
      } finally {
        isChecking = false;
      }
      schedule();
    };
    const look = () => {
      clearTimeout(timer);
      if (!document.hidden) check();
    };
    document.addEventListener("visibilitychange", look, { signal });
    schedule();
    return () => {
      stop.abort();
      clearTimeout(timer);
    };
  }, [shareUrl]);
  return latest;
}

/**
 * The page behind a share link. Its address never changes. It frames the latest fixed version, so
 * files from two versions can never mix, and offers newer versions as they appear.
 */
export function Share({ page }: { page: SharedPage }) {
  const { id, shareUrl, visibility } = page;
  const [first] = useState<SharedPageVersion>({ ...page, url: page.versionUrl });
  const latest = useLatest(first, shareUrl);
  // Readers choose when to switch, because switching resets whatever they were doing.
  const [shown, setShown] = useState(first);
  const { version, title, publishedAt, url } = shown;
  // Who got a link that only some people have was not sent here to look around.
  const more = visibility === "public" && (
    <ButtonAnchor
      variant="ghost"
      size="sm"
      href="/explore/"
      // Its text ends where the button above it does on a phone.
      className="shrink-0 max-two:-mr-2.5 max-two:ml-auto"
    >
      <span>
        More {/* The title needs the room there. */}
        <span className="two:max-lg:sr-only">public </span>pages
      </span>
    </ButtonAnchor>
  );
  if (!latest) {
    return (
      <Room>
        <PageBar title={title} version={null} at={null} beside={more} news={null}>
          <ManageLink to={managePath(id)} />
        </PageBar>
        <main role="status" className="grid flex-1 place-items-center">
          <Message
            icon={<FileX />}
            title="This page isn’t available"
            text="The author stopped sharing it, or deleted it."
          />
        </main>
      </Room>
    );
  }
  const update = () => {
    setShown(latest);
    document.title = latest.title;
  };
  const news = latest.version > version && {
    text: newsOf(latest.version),
    button: (
      <Button size="sm" onClick={update}>
        Update
      </Button>
    ),
  };
  return (
    <Room>
      <PageBar
        title={title}
        version={
          <a
            href={url}
            target="_blank"
            rel="noopener"
            title={`Open v${version} only`}
            // More room to press than the few letters have.
            className="relative text-foreground underline decoration-current/30 underline-offset-3 after:absolute after:-inset-x-2 after:-inset-y-3 hover:decoration-current"
          >
            v{version}
          </a>
        }
        at={publishedAt}
        beside={more}
        news={news || null}
      >
        <CopyButton text={shareUrl} label="Copy link" className="noscript:hidden" />
        <ManageLink to={managePath(id)} />
      </PageBar>
      <main className="contents">
        {shown === first ? <FirstWork {...first} /> : <Work key={url} title={title} url={url} />}
      </main>
    </Room>
  );
}

/** With hardly any room, as with text twice as large on a phone, the bar scrolls along. */
const Room = ({ children }: { children: React.ReactNode }) => (
  <div className="flex h-dvh flex-col tight:h-auto tight:min-h-dvh">{children}</div>
);

type WorkProps = { title: string; url: string };

/** No background: a page that has none of its own gets one from the browser to go with its text. */
const WORK = "min-h-0 w-full flex-1 border-0 tight:h-dvh tight:flex-none";

/**
 * As the server writes it: ready, but not in its place yet, because only the browser knows which part
 * of the page the address names. first.js puts it there, long before React knows about this page, and
 * React leaves alone what is in here. Without scripts, the page is there at once.
 */
function FirstWork({ title, url }: WorkProps) {
  const room = useRef<HTMLDivElement>(null);
  const frame = `<iframe class="${WORK}" src="${inAttribute(url)}" title="${inAttribute(title)}" sandbox="${WORK_SANDBOX}" allow="fullscreen" referrerpolicy="no-referrer"></iframe>`;
  const [html] = useState({
    __html: `<template>${frame}</template><noscript class="noscript:contents">${frame}</noscript>`,
  });
  // Still there if React had to make this page anew, for example because an extension changed it.
  useEffect(() => {
    const template = room.current?.querySelector("template");
    const work = template?.content.firstElementChild;
    if (!(work instanceof HTMLIFrameElement)) return;
    work.src += location.hash;
    template?.replaceWith(work);
  }, []);
  return (
    <div
      ref={room}
      data-work
      className="contents"
      suppressHydrationWarning
      // biome-ignore lint/security/noDangerouslySetInnerHtml: made above, with everything escaped.
      dangerouslySetInnerHTML={html}
    />
  );
}

/** A newer version, in a frame of its own, so that "back" does not lead through the versions. */
function Work({ title, url }: WorkProps) {
  const [src] = useState(() => url + location.hash);
  const frame = useRef<HTMLIFrameElement>(null);
  // The button that was pressed is gone.
  useEffect(() => frame.current?.focus(), []);
  return (
    <iframe
      ref={frame}
      className={WORK}
      src={src}
      title={title}
      sandbox={WORK_SANDBOX}
      allow="fullscreen"
      referrerPolicy="no-referrer"
    />
  );
}
