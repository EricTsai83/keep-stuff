import { managePath, type Origins, publicUrls, versionsUrl, WORK_SANDBOX } from "@keepstuff/core";
import type { SharedItem } from "@keepstuff/store";
import { html } from "./html.ts";
import { icon } from "./icons.ts";
import { pageResponse, shortLogo, siteActions, timeElement } from "./page.ts";

/**
 * The page behind a share link. Its URL never changes. It frames the latest fixed version, so
 * files from two versions can never mix, and share.js offers newer versions as they appear.
 */
export function sharePage(origins: Origins, item: SharedItem): Response | null {
  const { id, version, title, summary, publishedAt, visibility } = item;
  const { shareUrl, versionUrl, manifestUrl } = publicUrls(origins, item, version);
  if (!shareUrl) return null;
  const work = html`<iframe id="work" src="${versionUrl}" title="${title}" sandbox="${WORK_SANDBOX}" allow="fullscreen" referrerpolicy="no-referrer"></iframe>`;
  return pageResponse(origins, {
    title,
    description: summary,
    noindex: visibility !== "public",
    head: html`<link rel="canonical" href="${shareUrl}">
<link rel="alternate" type="application/json" href="${manifestUrl}">
<script src="/_keepstuff/jump.js"></script>
<script type="module" src="/_keepstuff/share.js"></script>`,
    body: html`<body class="share" data-version="${version}" data-versions-url="${versionsUrl(shareUrl)}">
<header class="bar">
${shortLogo}
<div class="about">
<h1 title="${title}">${title}</h1>
<div class="state">
<div class="news"><p id="notice" role="status"></p><button class="button main" id="update" type="button" hidden>Update</button></div>
<p class="fact" id="facts"><a id="fixed" href="${versionUrl}" target="_blank" rel="noopener" title="Open v${version} only"><span id="version">v${version}</span></a> · <span id="published" data-sentence><span class="word">Published </span>${timeElement(publishedAt)}</span></p>
</div>
</div>
<div class="actions">
<button class="button copy" id="copy" type="button" hidden><span class="ask">${icon("copy")}Copy link</span><span class="done" aria-hidden="true">${icon("check")}Copied</span></button>
<span class="unseen" id="copied" role="status"></span>
${siteActions(managePath(id))}
</div>
</header>
<p id="gone" role="status"></p>
<template>${work}</template><noscript>${work}</noscript>
<dialog id="by-hand" aria-labelledby="by-hand-title">
<h2 id="by-hand-title">Copy it by hand</h2>
<p>This browser doesn’t let the page copy for you.</p>
<input id="link" aria-label="Text to copy" readonly>
<div class="dialog-end"><button class="button" id="close" type="button">Close</button></div>
</dialog>
</body>`,
  });
}
