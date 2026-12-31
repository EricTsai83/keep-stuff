import { cn } from "cn";
import type { ReactNode } from "react";
import { useSyncExternalStore } from "react";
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

/** For the owner, who else would have no way back from a page for readers. */
export function ManageLink({ to }: { to: string }) {
  const isOwner = useSyncExternalStore(
    () => () => {},
    isOwnerBrowser,
    () => false,
  );
  if (!isOwner) return null;
  return (
    <ButtonAnchor variant="ghost" href={to} className="text-muted-foreground">
      Manage
    </ButtonAnchor>
  );
}

/** What public pages have around them, apart from share pages, which leave more room. */
export function PublicFrame({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <div className={cn("mx-auto flex min-h-dvh max-w-6xl flex-col", className)}>
      <header className="flex min-h-16 flex-wrap items-center justify-end gap-2 px-5 py-3 two:px-8 two:py-0">
        <span className="mr-auto">
          <Logo />
        </span>
        <ManageLink to="/" />
        <ThemeButton />
      </header>
      {children}
    </div>
  );
}
