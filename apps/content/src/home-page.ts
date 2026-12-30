import { type Origins, publicUrls, sharePath } from "@keepstuff/core";
import type { PublicItem } from "@keepstuff/store";
import { html, type SafeHtml } from "./html.ts";
import { icon } from "./icons.ts";
import { pageResponse, siteHeader, timeElement } from "./page.ts";

const DESCRIPTION = "Pages worth keeping, made with AI.";

export function homePage(origins: Origins, items: readonly PublicItem[]): Response {
  return pageResponse(origins, {
    title: "Public list · KeepStuff",
    description: DESCRIPTION,
    head: html`<link rel="alternate" type="application/json" href="/explore/index.json">
<script type="module" src="/_keepstuff/home.js"></script>`,
    body: html`<body class="home">
${siteHeader}
<main>
${items.length > 0 ? list(origins, items) : EMPTY}
</main>
</body>`,
  });
}

const EMPTY = html`<div class="intro"><h1>Public list</h1></div>
<div class="message">${icon("globe")}<h2>Nothing here yet</h2><p>Pages appear here once they are made public.</p></div>`;

/** home.js finds the words in `data-text`, and cuts nothing off in `data-clip` that was looked for. */
const list = (origins: Origins, items: readonly PublicItem[]): SafeHtml => html`<div class="intro">
<div><h1>Public list</h1><p>${DESCRIPTION}</p></div>
<label class="search" id="find" hidden>${icon("search")}<input id="search" type="search" aria-label="Search the public list" placeholder="Search" autocomplete="off"></label>
</div>
<p id="count" class="unseen" role="status"></p>
<ul id="items">${items.map((item) => entry(origins, item))}</ul>
<div class="message" id="none" hidden>${icon("none")}<h2>Nothing found for “<span id="wanted"></span>”</h2><p>Try other words.</p><button class="button" id="all" type="button">Show all pages</button></div>`;

const entry = (
  origins: Origins,
  { title, summary, tags, version, publishedAt, ...address }: PublicItem,
) => html`<li>
<div class="picture" data-page="${publicUrls(origins, address, version).versionUrl ?? ""}" aria-hidden="true" inert>${icon("file")}</div>
<h2><a href="${sharePath(address)}"><span data-text data-clip>${title}</span></a></h2>
<p class="summary" data-text data-clip>${summary}</p>
<p class="details" data-clip><span class="fact">v${version} · ${timeElement(publishedAt)}${tags.length > 0 ? " · " : ""}</span><span data-text>${tags.join(", ")}</span></p>
</li>`;
