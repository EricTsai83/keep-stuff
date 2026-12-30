import { type Origins, sitePolicy } from "@keepstuff/core";
import { html, type SafeHtml } from "./html.ts";
import { type IconName, icon } from "./icons.ts";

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
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title>
<meta name="description" content="${description}">
<meta property="og:title" content="${title}">
<meta property="og:description" content="${description}">
<meta name="color-scheme" content="light dark">
<script src="/_keepstuff/theme.js"></script>
${head}
<link rel="icon" href="/_keepstuff/favicon.ico" sizes="32x32">
<link rel="icon" href="/_keepstuff/icon.svg" type="image/svg+xml">
<link rel="stylesheet" href="/_keepstuff/theme.css">
<link rel="stylesheet" href="/_keepstuff/site.css">
<link rel="preload" href="/_keepstuff/geist.woff2" as="font" type="font/woff2" crossorigin>
<link rel="modulepreload" href="/_keepstuff/time.js">
<script type="module" src="/_keepstuff/site.js"></script>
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

/** The style sheet shows the one that goes with the theme. */
const logo = (size: "" | "short" = "") => html`<span class="logo ${size}">
<img class="for-light" src="/_keepstuff/logo-light.svg" alt="KeepStuff" width="112" height="26">
<img class="for-dark" src="/_keepstuff/logo-dark.svg" alt="KeepStuff" width="112" height="26">
</span>`;
export const shortLogo = logo("short");

/** The link is only for the owner's browser, and the button needs a script. site.js shows them. */
export const siteActions = (managePath: string) =>
  html`<a class="button quiet" href="${managePath}" data-owner hidden>Manage</a>
<button class="button quiet theme" id="theme" type="button" hidden>${icon("sun")}${icon("moon")}</button>`;

export const siteHeader = html`<header class="top">
${logo()}
${siteActions("/")}
</header>`;

type Message = { icon: IconName; title: string; text: string };

export function messagePage(
  origins: Origins,
  status: number,
  message: Message,
  head?: SafeHtml,
): Response {
  const body = html`<body class="alone">
${siteHeader}
<main><div class="message">${icon(message.icon)}<h1>${message.title}</h1><p>${message.text}</p></div></main>
</body>`;
  return pageResponse(origins, { title: message.title, head, body, status, noindex: true });
}

/** Shows UTC until time.js replaces it with the reader's local time. */
export function timeElement(iso: string): SafeHtml {
  return html`<time datetime="${iso}">${iso.slice(0, 16).replace("T", " ")} UTC</time>`;
}
