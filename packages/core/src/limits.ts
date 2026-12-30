const MB = 1_000_000;

export const LIMITS = {
  itemIdLength: 64,
  fileBytes: 25 * MB,
  filesPerVersion: 500,
  versionBytes: 100 * MB,
  pathLength: 400,
  titleLength: 200,
  summaryLength: 1000,
  tags: 20,
  tagLength: 40,
  pageSize: 100,
  tokenNameLength: 80,
} as const;

/** Kept out of `preview-token.ts`, so that the UI does not load what signs a token. */
export const PREVIEW_LIFETIME_SECONDS = 60 * 60;
