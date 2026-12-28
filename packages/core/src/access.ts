export const VISIBILITIES = ["private", "link", "public"] as const;
export type Visibility = (typeof VISIBILITIES)[number];

export const SCOPES = ["read", "write", "publish", "share", "restore"] as const;
export type Scope = (typeof SCOPES)[number];
