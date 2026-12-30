import { useMatch } from "@tanstack/react-router";
import { cn } from "cn";
import { ChevronDown, Moon, Sun, TriangleAlert } from "lucide-react";
import { useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { setTheme, useTheme } from "../theme.ts";
import { ButtonAnchor, ButtonLink } from "./button-link.tsx";
import { useProblems } from "./health.tsx";
import { Hint } from "./hint.tsx";
import { Button } from "./ui/button.tsx";

/** From packages/theme, as the public pages show the logo as well. */
const LOGO = { light: "/_keepstuff/logo-light.svg", dark: "/_keepstuff/logo-dark.svg" };

/** Narrow screens only have room for the symbol, which is the left end of the logo. */
export function Logo({ short = false }: { short?: boolean }) {
  const theme = useTheme();
  return (
    <span
      className={
        short
          ? "block w-6 shrink-0 overflow-hidden two:w-28"
          : "block w-28 shrink-0 overflow-hidden max-[18rem]:w-6"
      }
    >
      <picture>
        <source
          media="(forced-colors: active) and (prefers-color-scheme: light)"
          srcSet={LOGO.light}
        />
        <source
          media="(forced-colors: active) and (prefers-color-scheme: dark)"
          srcSet={LOGO.dark}
        />
        <img src={LOGO[theme]} alt="KeepStuff" className="h-[1.625rem] w-28 max-w-none" />
      </picture>
    </span>
  );
}

/** Follows the system until it is used for the first time. */
export function ThemeButton() {
  const theme = useTheme();
  const next = theme === "dark" ? "light" : "dark";
  const label = `Switch to ${next} mode`;
  return (
    <Hint label={label}>
      <Button variant="ghost" size="icon" aria-label={label} onClick={() => setTheme(next)}>
        {theme === "dark" ? <Moon /> : <Sun />}
      </Button>
    </Hint>
  );
}

export function Header() {
  const inLibrary = !!useMatch({ from: "/_owner/_library", shouldThrow: false });
  const attention = useProblems().some(({ everywhere }) => !everywhere);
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
          to="/"
          activeOptions={{ exact: true }}
          aria-current={inLibrary ? "page" : undefined}
        >
          Library
        </ButtonLink>
        <ButtonAnchor {...look} href="/explore/">
          Public list
        </ButtonAnchor>
        <ButtonLink {...look} to="/settings">
          Settings
          {attention && (
            <span className="size-1.5 rounded-full bg-warning">
              <span className="sr-only">needs attention</span>
            </span>
          )}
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
  const all = shown.map(({ name, title, text }) => (
    <div
      key={name}
      role="status"
      className={cn(
        "flex shrink-0 gap-2.5 bg-warning-surface px-4 py-2.5 two:px-5",
        at === "top" ? "border-b" : "border-t",
      )}
    >
      <TriangleAlert className="mt-0.5 size-4 shrink-0 text-warning" />
      <p>
        {!(tall && !several) && <strong className="font-medium">{title} </strong>}
        {text}
      </p>
    </div>
  ));
  // On a low screen several of them would leave no room for the page itself.
  const [first] = shown;
  if (!first) return null;
  return (several && small) || tall ? (
    // biome-ignore lint/a11y/useKeyWithClickEvents: a key pressed on a link arrives as a click.
    <details
      className={cn(
        // Links in there have to stay clear of the line at the top.
        "group max-h-[45%] shrink-0 scroll-pt-14 overflow-auto bg-warning-surface",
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
      <summary className="sticky top-0 flex min-h-10 py-2 bg-warning-surface cursor-pointer list-none items-center gap-2.5 border-b px-4 font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset two:px-5">
        <TriangleAlert className="size-4 shrink-0 text-warning" />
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
