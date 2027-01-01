import { useMatch } from "@tanstack/react-router";
import { cn } from "cn";
import { ChevronDown, Clock, TriangleAlert } from "lucide-react";
import { useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { DASHBOARD } from "../addresses.ts";
import { Logo, ThemeButton } from "./brand.tsx";
import { ButtonAnchor, ButtonLink } from "./button-link.tsx";
import { useProblems } from "./health.tsx";

/** A dot on what leads to a problem that only shows in the settings. */
export function Attention() {
  if (useProblems().every(({ everywhere }) => everywhere)) return null;
  return (
    <span className="size-1.5 rounded-full bg-warning forced-colors:bg-[CanvasText]">
      <span className="sr-only">needs attention</span>
    </span>
  );
}

export function Header() {
  const inLibrary = !!useMatch({ from: "/_owner/_library", shouldThrow: false });
  const look = {
    variant: "ghost",
    size: "sm",
    className:
      "text-muted-foreground hover:bg-hover aria-[current]:bg-accent aria-[current]:text-foreground max-two:px-2",
  } as const;
  return (
    <header
      data-part="header"
      className="flex min-h-14 shrink-0 items-center gap-2 border-b px-3 py-1.5 two:gap-5 two:px-5"
    >
      <span className="contents max-[14rem]:hidden">
        <Logo short />
      </span>
      <nav aria-label="Main" className="flex min-w-0 flex-1 flex-wrap gap-0.5">
        {/* The router would take every address for a part of this one. */}
        <ButtonLink
          {...look}
          to={DASHBOARD}
          activeOptions={{ exact: true }}
          aria-current={inLibrary ? "page" : undefined}
        >
          Library
        </ButtonLink>
        <ButtonAnchor {...look} href="/explore/">
          Explore
        </ButtonAnchor>
        <ButtonLink {...look} to="/settings">
          Settings
          <Attention />
        </ButtonLink>
      </nav>
      <ThemeButton />
    </header>
  );
}

const SMALL = matchMedia("(height < 40rem), (width < 43.75rem)");

const onResize = (listener: () => void) => {
  addEventListener("resize", listener);
  return () => removeEventListener("resize", listener);
};

const surfaceOf = (calm: boolean | undefined) => (calm ? "bg-accent" : "bg-warning-surface");
const NoticeIcon = ({ calm, className }: { calm: boolean | undefined; className?: string }) =>
  calm ? (
    <Clock className={cn("size-4 shrink-0 text-muted-foreground", className)} />
  ) : (
    <TriangleAlert className={cn("size-4 shrink-0 text-warning", className)} />
  );

/** One problem never hides another. */
export function SystemNotice({
  at,
  along,
}: {
  at: "top" | "bottom";
  /** Scrolls with the page in a small window. */ along?: boolean;
}) {
  const shown = useProblems().filter(({ everywhere }) => everywhere === at);
  const small = useSyncExternalStore(
    (listener) => {
      SMALL.addEventListener("change", listener);
      return () => SMALL.removeEventListener("change", listener);
    },
    () => SMALL.matches,
  );
  const several = shown.length > 1;
  // One can be too long as well, with a long title in it or at a high zoom.
  const box = useRef<HTMLDivElement>(null);
  const size = useSyncExternalStore(onResize, () => `${innerWidth} ${innerHeight}`);
  const now = `${size} ${shown.map(({ name }) => name).join()}`;
  const [found, setFound] = useState({ at: "", tall: false });
  const tall = found.at === now && found.tall;
  useLayoutEffect(() => {
    if (found.at === now) return;
    const height = box.current?.offsetHeight ?? 0;
    setFound({ at: now, tall: height > Math.max(64, innerHeight / 5) });
  }, [found, now]);
  const all = shown.map(({ name, title, text, calm }) => (
    <div
      key={name}
      role="status"
      className={cn(
        "flex shrink-0 gap-2.5 px-4 py-2.5 two:px-5",
        surfaceOf(calm),
        at === "top" ? "border-b" : "border-t",
      )}
    >
      <NoticeIcon calm={calm} className="mt-0.5" />
      <p>
        {!(tall && !several) && <strong className="font-medium">{title} </strong>}
        {text}
      </p>
    </div>
  ));
  // On a low screen several of them would leave no room for the page itself.
  const [first] = shown;
  if (!first) return null;
  const isCalm = shown.every(({ calm }) => calm);
  const surface = surfaceOf(isCalm);
  return (several && small) || tall ? (
    // biome-ignore lint/a11y/useKeyWithClickEvents: a key pressed on a link arrives as a click.
    <details
      data-fades=""
      className={cn(
        // Links in there have to stay clear of the line at the top.
        "group max-h-[45%] shrink-0 scroll-pt-14 overflow-auto [--fade-top-most:0px]",
        surface,
        at === "bottom" && "sticky bottom-0 z-20 border-t small:*:static",
        at === "top" && along && "small:max-h-none small:overflow-visible small:*:static",
      )}
      // The page that a link in here leads to needs the room.
      onClick={(event) => {
        if (!(event.target as HTMLElement).closest("a")) return;
        event.currentTarget.open = false;
        setTimeout(() => {
          if (document.activeElement === document.body)
            document.querySelector<HTMLElement>("[data-heading]")?.focus();
        }, 50);
      }}
    >
      <summary
        className={cn(
          "sticky top-0 flex min-h-10 py-2 cursor-pointer list-none items-center gap-2.5 border-b px-4 font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset two:px-5",
          surface,
        )}
      >
        <NoticeIcon calm={isCalm} />
        <span className="group-open:hidden">
          {first.title.replace(/\.$/, "")}
          {several && `, and ${shown.length - 1} more`}
        </span>
        <span className="hidden group-open:inline">
          {several ? `${shown.length} notices` : first.title}
        </span>
        <ChevronDown className="ml-auto size-4 shrink-0 text-muted-foreground group-open:rotate-180" />
      </summary>
      {all}
    </details>
  ) : (
    <div ref={box} className={cn("shrink-0", at === "bottom" && "sticky bottom-0 z-20")}>
      {all}
    </div>
  );
}
