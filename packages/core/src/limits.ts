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
} as const;
