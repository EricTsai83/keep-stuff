import { cn } from "cn";
import type { ReactNode } from "react";
import { useSyncExternalStore } from "react";
import { DASHBOARD, HOME } from "../addresses.ts";
import { Logo, ThemeButton } from "./brand.tsx";
import { ButtonAnchor } from "./button-link.tsx";

/**
 * app.tsx leaves this mark. It only decides whether the way to the library is worth showing. Opening
 * it still takes a sign-in.
 */
export function isOwnerBrowser() {
  try {
    return localStorage.getItem("keepstuff-owner") === "1";
  } catch {
    return false; // Storage is blocked, for example inside another site's frame.
  }
}

type OwnerLinkProps = {
  to: string;
  children: ReactNode;
  /** For everybody else. */
  otherwise?: ReactNode;
};

/** For the owner, who else would have no way back from a page for readers. */
export function OwnerLink({ to, children, otherwise = null }: OwnerLinkProps) {
  const isOwner = useSyncExternalStore(
    () => () => {},
    isOwnerBrowser,
    () => false,
  );
  if (!isOwner) return otherwise;
  return (
    <ButtonAnchor variant="ghost" href={to} className="text-muted-foreground">
      {children}
    </ButtonAnchor>
  );
}

export const AboutLink = () => (
  <ButtonAnchor variant="ghost" href={HOME} className="text-muted-foreground">
    About
  </ButtonAnchor>
);

type FrameProps = {
  children: ReactNode;
  /** Where else to go from this page, for everybody but the owner. */
  links?: ReactNode;
  className?: string;
};

/** What public pages have around them, apart from share pages, which leave more room. */
export function PublicFrame({ children, links, className }: FrameProps) {
  return (
    <div className={cn("mx-auto flex min-h-dvh max-w-6xl flex-col", className)}>
      <header className="flex min-h-16 flex-wrap items-center justify-end gap-2 px-5 py-3 two:px-8 two:py-0">
        <a href={HOME} className="mr-auto">
          <Logo />
        </a>
        <OwnerLink to={DASHBOARD} otherwise={links}>
          Library
        </OwnerLink>
        <ThemeButton />
      </header>
      {children}
    </div>
  );
}
