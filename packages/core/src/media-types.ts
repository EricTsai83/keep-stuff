/** File types a published page may serve. Anything else is rejected instead of guessed. */
const SITE_TYPES = new Map(
  Object.entries({
    html: "text/html; charset=utf-8",
    css: "text/css; charset=utf-8",
    js: "text/javascript; charset=utf-8",
    mjs: "text/javascript; charset=utf-8",
    json: "application/json; charset=utf-8",
    geojson: "application/json; charset=utf-8",
    map: "application/json; charset=utf-8",
    txt: "text/plain; charset=utf-8",
    md: "text/plain; charset=utf-8",
    csv: "text/csv; charset=utf-8",
    xml: "application/xml; charset=utf-8",
    vtt: "text/vtt; charset=utf-8",
    svg: "image/svg+xml",
    png: "image/png",
    jpg: "image/jpeg",
    jpeg: "image/jpeg",
    gif: "image/gif",
    webp: "image/webp",
    avif: "image/avif",
    ico: "image/x-icon",
    woff: "font/woff",
    woff2: "font/woff2",
    ttf: "font/ttf",
    otf: "font/otf",
    mp3: "audio/mpeg",
    m4a: "audio/mp4",
    ogg: "audio/ogg",
    wav: "audio/wav",
    mp4: "video/mp4",
    webm: "video/webm",
    pdf: "application/pdf",
    wasm: "application/wasm",
    glb: "model/gltf-binary",
  }),
);

/** Returns null when the extension is not on the allow list. */
export function siteMediaType(path: string): string | null {
  const extension = path
    .split("/")
    .at(-1)
    ?.match(/\.([^.]+)$/)?.[1]
    ?.toLowerCase();
  return (extension && SITE_TYPES.get(extension)) || null;
}

export function isHtml(mediaType: string): boolean {
  return mediaType.startsWith("text/html");
}

/** Documents the browser may render as a page, so they need the sandbox policy too. */
export function isActiveDocument(mediaType: string): boolean {
  return (
    isHtml(mediaType) || mediaType === "image/svg+xml" || mediaType.startsWith("application/xml")
  );
}
