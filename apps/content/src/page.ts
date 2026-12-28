import { type Origins, sitePolicy } from "@keepstuff/core";
import { html, type SafeHtml } from "./html.ts";

type Page = {
  title: string;
  description?: string;
  head?: SafeHtml;
  body: SafeHtml;
  status?: number;
  noindex?: boolean;
};

/** One of KeepStuff's own pages. Author content never goes through here unescaped. */
export function pageResponse(origins: Origins, page: Page): Response {
  const { title, description = "", head = html``, body, status = 200, noindex = false } = page;
  const markup = html`<!doctype html>
<html lang="zh-Hant">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title>
<meta name="description" content="${description}">
<meta property="og:title" content="${title}">
<meta property="og:description" content="${description}">
<meta name="color-scheme" content="light dark">
<link rel="icon" href="/_keepstuff/favicon.ico" sizes="32x32">
<link rel="icon" href="/_keepstuff/icon.svg" type="image/svg+xml">
<link rel="stylesheet" href="/_keepstuff/site.css">
${head}
</head>
${body}
</html>
`;
  const headers = new Headers({
    "Content-Type": "text/html; charset=utf-8",
    "Cache-Control": status === 200 ? "no-cache" : "no-store",
    "Content-Security-Policy": sitePolicy(origins.content),
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
  });
  if (noindex) headers.set("X-Robots-Tag", "noindex");
  return new Response(markup.toString(), { status, headers });
}

export function errorPage(
  origins: Origins,
  status: number,
  title: string,
  message: string,
): Response {
  const body = html`<body class="message">
<main><h1>${title}</h1><p>${message}</p></main>
</body>`;
  return pageResponse(origins, { title, body, status, noindex: true });
}

/** Shows UTC until time.js replaces it with the reader's local time. */
export function timeElement(iso: string): SafeHtml {
  return html`<time datetime="${iso}">${iso.slice(0, 16).replace("T", " ")} UTC</time>`;
}
