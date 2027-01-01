import geist from "@keepstuff/theme/geist.woff2";
import { createRootRoute, HeadContent, Outlet, ScriptOnce, Scripts } from "@tanstack/react-router";
import { useFades } from "../components/fades.ts";
import first from "../first.js?raw";
import styles from "../styles.css?url";

export const Route = createRootRoute({
  head: () => ({
    meta: [
      { charSet: "utf-8" },
      { name: "viewport", content: "width=device-width, initial-scale=1" },
      { name: "color-scheme", content: "light dark" },
      { title: "KeepStuff" },
    ],
    links: [
      {
        rel: "preload",
        href: geist,
        as: "font",
        type: "font/woff2",
        crossOrigin: "anonymous",
      },
      { rel: "icon", href: "/_keepstuff/favicon.ico", sizes: "32x32" },
      { rel: "icon", href: "/_keepstuff/icon.svg", type: "image/svg+xml" },
    ],
  }),
  component: Document,
});

function Document() {
  useFades();
  return (
    // The first script says which theme it is, before React knows about the page.
    <html lang="en" suppressHydrationWarning>
      <head>
        {/* Before the first paint, so that a chosen theme never flashes. See theme.ts.

            It also puts the page behind a share link in its place, and leads it to the part that the
            address names, which only the browser knows. It must not happen later: a page may look for
            that part just once, when it starts. Loading it again would throw away what somebody has
            typed by then, and in Safari may need another press on "back". See share.tsx. */}
        <ScriptOnce>{first}</ScriptOnce>
        {/* After it, or the script would wait for the styles, and that page with it. In `links` above,
            the router would let React put them first. */}
        <link rel="stylesheet" href={styles} />
        <HeadContent />
      </head>
      <body>
        <Outlet />
        <Scripts />
      </body>
    </html>
  );
}
