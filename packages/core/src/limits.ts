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
  renamedPages: 5000,
  pageSize: 100,
  tokenNameLength: 80,
} as const;

/** Kept out of `preview-token.ts`, so that the UI does not load what signs a token. */
export const PREVIEW_LIFETIME_SECONDS = 60 * 60;

/**
 * What people may do who only try KeepStuff. All of it together is the most that one of them can
 * cost the owner, so nothing here is given back when a page is deleted.
 */
export const TRIAL = {
  hours: 24,
  pages: 3,
  versions: 5,
  versionBytes: MB,
  filesPerVersion: 20,
  /** Over the whole trial, and also of files that no page uses. */
  uploads: 60,
  uploadedBytes: 20 * MB,
  changes: 200,
  tokens: 5,
  /** For how long somebody cannot start over. */
  memoryDays: 30,
  /** People at the same time, unless the owner chooses another number. */
  seats: 200,
  mostSeats: 500,
} as const;

/**
 * What somebody may do whom the owner lets stay. Enough to work with, and still the most that one of
 * them can cost the owner. What is counted by the day starts over at midnight UTC.
 */
export const MEMBER = {
  pages: 100,
  versions: 100,
  versionBytes: 50 * MB,
  filesPerVersion: 100,
  /** All files together. What is deleted makes room again. */
  storedBytes: 500 * MB,
  uploadsPerDay: 500,
  uploadedBytesPerDay: 500 * MB,
  /** Uploads count as well. */
  changesPerDay: 1000,
  /** Those that were not revoked. */
  tokens: 10,
} as const;
