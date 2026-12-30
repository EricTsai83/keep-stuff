import { CSPProvider } from "@base-ui/react/csp-provider";
import { QueryClientProvider } from "@tanstack/react-query";
import { FileX } from "lucide-react";
import { useEffect, useRef } from "react";
import { ButtonLink } from "./components/button-link.tsx";
import { useClearFocus } from "./components/clear.ts";
import { CopyByHand } from "./components/copy.tsx";
import { Message } from "./components/message.tsx";
import { usePageKeys } from "./components/page-keys.ts";
import { landWhereLeft } from "./components/place.ts";
import { NARROW } from "./components/screen.ts";
import { Shell } from "./components/shell.tsx";
import { Toaster } from "./components/ui/sonner.tsx";
import { TooltipProvider } from "./components/ui/tooltip.tsx";
import { Library } from "./pages/library.tsx";
import { Reader } from "./pages/reader.tsx";
import { Settings } from "./pages/settings.tsx";
import { queryClient } from "./queries.ts";
import { useRoute } from "./route.ts";
import { startTheme } from "./theme.ts";

startTheme();

// Only the owner gets this far. Share pages look for the mark to offer the owner a way back here.
// See site.js in packages/theme.
try {
  localStorage.setItem("keepstuff-owner", "1");
} catch {
  // Storage is blocked. Share pages then look the way readers see them.
}

export function App() {
  const { page, item, version, detail } = useRoute();

  useClearFocus();
  usePageKeys();

  // Whatever had the focus may be gone with the page it was on. A page that remembers its place has
  // taken the focus by now.
  const shown = page === "read" ? `${page} ${item} ${version}` : page;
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
        <TooltipProvider>
          {page === "library" && <Library />}
          {page === "settings" && <Settings />}
          {page === "read" && item && <Reader key={item} id={item} />}
          {page === "unknown" && <Unknown />}
          <CopyByHand />
          <Toaster position="bottom-left" />
        </TooltipProvider>
      </QueryClientProvider>
    </CSPProvider>
  );
}

function Unknown() {
  useEffect(() => {
    document.title = "Page not found · KeepStuff";
  }, []);
  return (
    <Shell>
      <main className="grid min-h-0 flex-1 place-items-center overflow-auto pb-24">
        <Message icon={<FileX />} title="Page not found" text="There is nothing at this address.">
          <ButtonLink variant="outline" to={{ page: "library" }}>
            Open the library
          </ButtonLink>
        </Message>
      </main>
    </Shell>
  );
}
