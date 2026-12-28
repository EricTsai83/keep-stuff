import { managePath, type Origins, publicUrls, versionsUrl, WORK_SANDBOX } from "@keepstuff/core";
import type { SharedItem } from "@keepstuff/store";
import { html } from "./html.ts";
import { pageResponse, timeElement } from "./page.ts";

/**
 * The page behind a share link. Its URL never changes. It frames the latest fixed version, so
 * files from two versions can never mix, and share.js offers newer versions as they appear.
 */
export function sharePage(origins: Origins, item: SharedItem): Response | null {
  const { id, version, title, summary, publishedAt, visibility } = item;
  const { shareUrl, versionUrl, manifestUrl } = publicUrls(origins, item, version);
  if (!shareUrl) return null;
  return pageResponse(origins, {
    title,
    description: summary,
    noindex: visibility !== "public",
    head: html`<link rel="canonical" href="${shareUrl}">
<link rel="alternate" type="application/json" href="${manifestUrl}">
<link rel="modulepreload" href="/_keepstuff/time.js">
<script type="module" src="/_keepstuff/share.js"></script>`,
    body: html`<body class="share" data-version="${version}" data-versions-url="${versionsUrl(shareUrl)}">
<header>
<img src="/_keepstuff/icon.svg" alt="KeepStuff" width="24" height="24">
<h1>${title}</h1>
<p class="version"><span id="version">v${version}</span> · <span id="published">${timeElement(publishedAt)}</span> 更新</p>
<p id="notice" role="status"></p>
<button id="update" type="button" hidden>更新</button>
<a id="fixed" href="${versionUrl}" target="_blank" rel="noopener">開啟此版本</a>
<a id="manage" href="${managePath(id)}" hidden>管理</a>
</header>
<iframe id="work" src="${versionUrl}" title="${title}" sandbox="${WORK_SANDBOX}" allow="fullscreen" referrerpolicy="no-referrer"></iframe>
</body>`,
  });
}
