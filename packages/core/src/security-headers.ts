import { isActiveDocument } from "./media-types.ts";

/** What a page may do, both as an iframe attribute and as a response policy. */
export const WORK_SANDBOX = "allow-scripts allow-popups allow-popups-to-escape-sandbox";

/** Any HTTPS site may embed a shared page. */
const ANY_HTTPS_SITE = "https:";

type WorkPolicy = {
  /** Absolute URL of the version's own folder. The page can load nothing outside it. */
  baseUrl: string;
  /** Who may frame the page. The share pages need a mention of their own on local HTTP servers. */
  frameAncestors?: string;
};

/**
 * Policy for author-made HTML. Inline script is allowed because single-file pages depend on it.
 * Isolation comes from the opaque origin (`sandbox` without `allow-same-origin`), the separate
 * content domain, and blocking every connection outside the version's folder.
 */
export function workPolicy({ baseUrl, frameAncestors = ANY_HTTPS_SITE }: WorkPolicy): string {
  return [
    "default-src 'none'",
    `script-src 'unsafe-inline' 'wasm-unsafe-eval' ${baseUrl}`,
    `style-src 'unsafe-inline' ${baseUrl}`,
    `img-src ${baseUrl} data: blob:`,
    `font-src ${baseUrl} data:`,
    `media-src ${baseUrl} data: blob:`,
    `connect-src ${baseUrl}`,
    `worker-src ${baseUrl} blob:`,
    "base-uri 'none'",
    "form-action 'none'",
    `frame-ancestors ${frameAncestors}`,
    `sandbox ${WORK_SANDBOX}`,
  ].join("; ");
}

/** Headers for one file of a version. Used by the content Worker and by the local preview. */
export function workHeaders(mediaType: string, policy: WorkPolicy): Headers {
  const headers = new Headers({
    "Content-Type": mediaType,
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
    // The sandbox gives pages an opaque origin, so their own fonts, modules and fetches are
    // cross-origin. No response depends on cookies: whoever knows the address may read the file, so
    // that of a page which is not public must be impossible to guess.
    "Access-Control-Allow-Origin": "*",
    "Cross-Origin-Resource-Policy": "cross-origin",
  });
  if (isActiveDocument(mediaType)) {
    headers.set("Content-Security-Policy", workPolicy(policy));
    headers.set("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
  }
  return headers;
}

/** Who may frame a shared version: the share page around it, and any site that embeds it. */
export const sharedFrameAncestors = (siteOrigin: string) => `${siteOrigin} ${ANY_HTTPS_SITE}`;

/** Scripts in the page itself run only with the nonce, which is new for every answer. */
const ownScripts = (nonce: string) => `script-src 'self' 'nonce-${nonce}'`;

/** Policy for the pages that the website has for everyone: share pages and the public list. */
export function sitePolicy(contentOrigin: string, nonce: string): string {
  return [
    "default-src 'none'",
    ownScripts(nonce),
    "style-src 'self'",
    "font-src 'self'",
    // The pictures in the public list come from there too.
    `img-src 'self' ${contentOrigin}`,
    "connect-src 'self'",
    `frame-src ${contentOrigin}`,
    "base-uri 'none'",
    "form-action 'none'",
    `frame-ancestors ${ANY_HTTPS_SITE}`,
  ].join("; ");
}

/** Policy for what the content Worker says instead of a page. */
export const MESSAGE_POLICY = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self'",
  "font-src 'self'",
  "img-src 'self'",
  "base-uri 'none'",
  "form-action 'none'",
  `frame-ancestors ${ANY_HTTPS_SITE}`,
].join("; ");

/** Where Google keeps the pictures of its accounts. */
export const ACCOUNT_PICTURES = "https://lh3.googleusercontent.com";

/**
 * Policy for the management UI. Only previews from the content domain may be framed in it. `pictures`
 * is where else images may come from.
 */
export function managePolicy(contentOrigin: string, nonce: string, pictures = ""): string {
  return [
    "default-src 'none'",
    ownScripts(nonce),
    "style-src 'self'",
    "font-src 'self'",
    `img-src 'self' data: ${pictures}`.trim(),
    "connect-src 'self'",
    `frame-src ${contentOrigin}`,
    "base-uri 'none'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join("; ");
}
