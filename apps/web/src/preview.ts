import picture from "@keepstuff/theme/preview.png";

/** The picture next to a link in a chat or a post. Those who make it need a whole address. */
export const previewOf = (origin: string | undefined) =>
  origin
    ? [
        { property: "og:image", content: origin + picture },
        { property: "og:image:width", content: "1200" },
        { property: "og:image:height", content: "630" },
        { property: "og:image:alt", content: "KeepStuff. Create with AI. Keep what matters." },
        { name: "twitter:card", content: "summary_large_image" },
      ]
    : [];
