import { CSPProvider } from "@base-ui/react/csp-provider";
import { QueryClientProvider } from "@tanstack/react-query";
import { Outlet, useMatch, useMatches, useRouter } from "@tanstack/react-router";
import { useEffect, useRef } from "react";
import { ownerHasLeft } from "./api.ts";
import { closePopupsFirst } from "./back.ts";
import { useClearFocus } from "./components/clear.ts";
import { CopyByHand } from "./components/copy.tsx";
import { usePageKeys } from "./components/page-keys.ts";
import { landWhereLeft } from "./components/place.ts";
import { NARROW } from "./components/screen.ts";
import { Toaster } from "./components/ui/sonner.tsx";
import { TooltipProvider } from "./components/ui/tooltip.tsx";
import { Library } from "./pages/library.tsx";
import { queryClient, useSession } from "./queries.ts";

/** Share pages look for the mark to offer the owner a way back here. See public-frame.tsx. */
function MarkOwner() {
  const { data } = useSession();
  useEffect(() => {
    if (!data) return;
    try {
      // The public pages are not those of a guest.
      if (data.guest) localStorage.removeItem("keepstuff-owner");
      else localStorage.setItem("keepstuff-owner", "1");
    } catch {
      // Storage is blocked. Share pages then look the way readers see them.
    }
  }, [data]);
  // Signing out takes the mark away, and so does somebody else who signs in. Other windows hear it.
  useEffect(() => {
    const listen = ({ key, newValue }: StorageEvent) => {
      if (key === "keepstuff-owner" && newValue === null) ownerHasLeft();
    };
    addEventListener("storage", listen);
    return () => removeEventListener("storage", listen);
  }, []);
  return null;
}

export function App() {
  const { history } = useRouter();
  useEffect(() => closePopupsFirst(history), [history]);
  useClearFocus();
  usePageKeys();

  // Whatever had the focus may be gone with the page it was on. A page that remembers its place has
  // taken the focus by now.
  const shown = useMatches({
    select: (matches) => {
      const last = matches.at(-1);
      // The list and an item in it are one page.
      const isLibrary = matches.some(({ routeId }) => routeId === "/_owner/_library");
      return isLibrary ? "library" : `${last?.pathname} ${JSON.stringify(last?.search)}`;
    },
  });
  const isLibrary = !!useMatch({ from: "/_owner/_library", shouldThrow: false });
  const detail = !!useMatch({ from: "/_owner/_library/artifact/$id", shouldThrow: false });
  const before = useRef(shown);
  useEffect(() => {
    if (before.current === shown) return;
    before.current = shown;
    if (document.activeElement !== document.body) return;
    const covered = detail && NARROW.matches;
    const place =
      document.querySelector<HTMLElement>(covered ? "[data-heading]" : "h1") ??
      document.querySelector<HTMLElement>("main");
    if (!place) return;
    place.tabIndex = -1;
    landWhereLeft(place);
  }, [shown, detail]);

  return (
    // The page's policy allows no styles but those in its own file. See styles.css.
    <CSPProvider disableStyleElements>
      <QueryClientProvider client={queryClient}>
        <MarkOwner />
        <TooltipProvider>
          {/* Nearly every visit starts there. The server can only name the files of this route ahead of
              time, so with a component of its own the library would have to wait for another one. */}
          {isLibrary ? <Library /> : <Outlet />}
          <CopyByHand />
          <Toaster position="bottom-left" />
        </TooltipProvider>
      </QueryClientProvider>
    </CSPProvider>
  );
}
