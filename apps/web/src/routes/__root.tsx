import { createRootRoute, HeadContent, Outlet, Scripts } from "@tanstack/react-router";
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
        href: "/_keepstuff/geist.woff2",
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
  return (
    // The first script says which theme it is, before React knows about the page.
    <html lang="en" suppressHydrationWarning>
      <head>
        {/* Before the first paint, so that a chosen theme never flashes. */}
        <script src="/_keepstuff/theme.js" />
        {/* After it, or the script would wait for the styles, and the page behind a share link with it.
            In `links` above, the router would let React put them first. */}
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
