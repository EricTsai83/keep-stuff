import { type Origins, sharePath } from "@keepstuff/core";
import type { PublicItem } from "@keepstuff/store";
import { html } from "./html.ts";
import { pageResponse, timeElement } from "./page.ts";

export function homePage(origins: Origins, items: readonly PublicItem[]): Response {
  const entries = items.map(
    ({ title, summary, tags, version, publishedAt, ...address }) => html`<li>
<a href="${sharePath(address)}"><h2>${title}</h2></a>
<p>${summary}</p>
<p class="meta"><span>v${version} · ${timeElement(publishedAt)}</span>${tags.map((tag) => html`<span class="tag">${tag}</span>`)}</p>
</li>`,
  );
  return pageResponse(origins, {
    title: "KeepStuff",
    description: "公開的互動教學、圖解與原型",
    head: html`<link rel="alternate" type="application/json" href="/explore/index.json">
<script type="module" src="/_keepstuff/home.js"></script>`,
    body: html`<body class="home">
<main>
<h1><img src="/_keepstuff/logo.svg" alt="KeepStuff" width="190" height="44"></h1>
<label for="search">搜尋公開作品</label>
<input id="search" type="search" autocomplete="off" placeholder="標題、摘要或標籤">
<p id="count" role="status">${items.length} 件作品</p>
<ul id="items">${entries}</ul>
</main>
</body>`,
  });
}
