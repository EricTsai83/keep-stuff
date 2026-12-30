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
      { rel: "stylesheet", href: styles },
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
        {/* Before the first paint, so that a chosen theme never flashes. theme.ts takes over. */}
        <script src="/_keepstuff/theme.js" />
        <HeadContent />
      </head>
      <body>
        <Outlet />
        <Scripts />
      </body>
    </html>
  );
}
