import { MESSAGE_POLICY } from "@keepstuff/core";

/** From Lucide (ISC license), which the website uses as a package. */
const ICONS = {
  gone: '<path d="M6 22a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h8a2.4 2.4 0 0 1 1.704.706l3.588 3.588A2.4 2.4 0 0 1 20 8v12a2 2 0 0 1-2 2z"/><path d="M14 2v5a1 1 0 0 0 1 1h5"/><path d="m14.5 12.5-5 5"/><path d="m9.5 12.5 5 5"/>',
  wrench:
    '<path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.106-3.105c.32-.322.863-.22.983.218a6 6 0 0 1-8.259 7.057l-7.91 7.91a1 1 0 0 1-2.999-3l7.91-7.91a6 6 0 0 1 7.057-8.259c.438.12.54.662.219.984z"/>',
};

/** Only ever our own words: nothing here is escaped. */
type Message = {
  icon: keyof typeof ICONS;
  title: string;
  text: string;
  /** Tells the page that has this one in a frame. */
  script?: "later.js" | "replaced.js";
};

/**
 * What there is instead of a page. The only thing people see that the website does not make, because
 * it has to work without it, and usually in a frame.
 */
export function messagePage(status: number, { icon, title, text, script }: Message): Response {
  const page = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title>
<link rel="icon" href="/_keepstuff/favicon.ico" sizes="32x32">
<link rel="icon" href="/_keepstuff/icon.svg" type="image/svg+xml">
<link rel="stylesheet" href="/_keepstuff/theme.css">
<link rel="stylesheet" href="/_keepstuff/message.css">
${script ? `<script src="/_keepstuff/${script}"></script>` : ""}
</head>
<body>
<main><svg viewBox="0 0 24 24" aria-hidden="true">${ICONS[icon]}</svg><h1>${title}</h1><p>${text}</p></main>
</body>
</html>
`;
  return new Response(page, {
    status,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      "Content-Security-Policy": MESSAGE_POLICY,
      "X-Content-Type-Options": "nosniff",
      "X-Robots-Tag": "noindex",
      "Referrer-Policy": "no-referrer",
    },
  });
}
