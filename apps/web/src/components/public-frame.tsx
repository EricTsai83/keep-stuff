import { cn } from "cn";
import type { ReactNode } from "react";
import { useSyncExternalStore } from "react";
import { WELCOME } from "../addresses.ts";
import { Logo, ThemeButton } from "./brand.tsx";
import { ButtonAnchor } from "./button-link.tsx";

/**
 * app.tsx leaves this mark. It only decides whether the way to the library is worth showing. Opening
 * it still takes a sign-in.
 */
function isOwnerBrowser() {
  try {
    return localStorage.getItem("keepstuff-owner") === "1";
  } catch {
    return false; // Storage is blocked, for example inside another site's frame.
  }
}

/** Not the first page, which sends whoever is not signed in any more to the welcome page. */
export const MANAGE = "/manage";

type ManageProps = {
  to: string;
  /** For everybody else. */
  otherwise?: ReactNode;
};

/** For the owner, who else would have no way back from a page for readers. */
export function ManageLink({ to, otherwise = null }: ManageProps) {
  const isOwner = useSyncExternalStore(
    () => () => {},
    isOwnerBrowser,
    () => false,
  );
  if (!isOwner) return otherwise;
  return (
    <ButtonAnchor variant="ghost" href={to} className="text-muted-foreground">
      Manage
    </ButtonAnchor>
  );
}

export const AboutLink = () => (
  <ButtonAnchor variant="ghost" href={WELCOME} className="text-muted-foreground">
    About
  </ButtonAnchor>
);

type FrameProps = {
  children: ReactNode;
  /** Where else to go from this page. */
  links?: ReactNode;
  className?: string;
};

/** What public pages have around them, apart from share pages, which leave more room. */
export function PublicFrame({ children, links, className }: FrameProps) {
  return (
    <div className={cn("mx-auto flex min-h-dvh max-w-6xl flex-col", className)}>
      <header className="flex min-h-16 flex-wrap items-center justify-end gap-2 px-5 py-3 two:px-8 two:py-0">
        <a href={WELCOME} className="mr-auto">
          <Logo />
        </a>
        {links}
        <ManageLink to={MANAGE} />
        <ThemeButton />
      </header>
      {children}
    </div>
  );
}
