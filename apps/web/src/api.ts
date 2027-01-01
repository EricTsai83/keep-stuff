import type {
  ApiTokenSummary,
  ErrorBody,
  ErrorCode,
  ItemDetail,
  ItemPage,
  ItemSummary,
  OwnerSession,
  PreviewTarget,
  RebuildStep,
  RenameTagInput,
  RenameTagResult,
  RestoreResult,
  Scope,
  SetTagsResult,
  ShareResult,
  SystemStatus,
  TrialsStatus,
  UndoRenameInput,
  UndoRenameResult,
  Visibility,
} from "@keepstuff/core";

const MESSAGES: Record<ErrorCode, string> = {
  INVALID_INPUT: "Something doesn’t look right. Check it and try again.",
  UNAUTHORIZED: "Your sign-in has expired. Reload the page to sign in again.",
  FORBIDDEN: "This account isn’t allowed to do that.",
  NOT_FOUND: "This doesn’t exist any more.",
  VERSION_CONFLICT: "This page was changed while you were here. Look at it first, then decide.",
  DRAFT_CONFLICT: "The draft was saved again while you were here. Look at it first, then decide.",
  MISSING_BLOB: "Some files haven’t been uploaded yet.",
  NOT_PUBLISHED: "Publish a version before you share it.",
  ITEM_DELETED: "This page was deleted already.",
  UNAVAILABLE: "KeepStuff can’t be reached. Try again.",
  INTERNAL: "Something went wrong. Try again.",
};

export class ApiError extends Error {
  readonly code: ErrorCode;
  /** What the server said, in English. For problems the owner has to look into. */
  readonly detail: string | undefined;
  /** What there would be too much of. Then only the server knows how much is allowed. */
  readonly limit: string | undefined;
  constructor(code: ErrorCode, detail?: string, limit?: string) {
    super(limit && detail ? `${detail}.` : MESSAGES[code]);
    this.detail = detail;
    this.limit = limit;
    this.name = "ApiError";
    this.code = code;
  }
}

/** Someone else was faster. Trying again would decide about something nobody has seen. */
export const isConflict = (error: unknown) =>
  error instanceof ApiError &&
  (error.code === "VERSION_CONFLICT" || error.code === "DRAFT_CONFLICT");
export const isUnauthorized = (error: unknown) =>
  error instanceof ApiError && error.code === "UNAUTHORIZED";
/** It is there for the owner, but not for a guest. */
export const isForOwner = (error: unknown) => error instanceof ApiError && error.limit === "guest";
export const isGone = (error: unknown) =>
  error instanceof ApiError && (error.code === "NOT_FOUND" || error.code === "ITEM_DELETED");

/**
 * An answer was that nobody is signed in any more. It stays like that until it is known who is, as
 * that may be somebody else, and an outage says nothing about it.
 */
let signedOut = false;
const listeners = new Set<() => void>();
export const isSignedOut = () => signedOut;
export const onSignIn = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};
function setSignedOut(next: boolean) {
  if (next === signedOut) return;
  signedOut = next;
  for (const listener of listeners) listener();
}
/** For whoever has asked who it is, and found the same person as before. */
export const confirmSignIn = () => setSignedOut(false);

/** Grows whenever anything else than the answer to who it is says that they have left or returned. */
let turns = 0;
export const turnsSoFar = () => turns;

let askWho = () => {};
/** Runs when somebody seems to have left or returned. */
export const onTurn = (ask: () => void) => {
  askWho = ask;
};
/**
 * Another window or an answer about something else says who is there now. That may be old, so it is
 * asked again. If it is not the same person, nobody is there until that is clear.
 */
export const heardWhoItIs = (isSame: boolean) => {
  turns += 1;
  if (!isSame) setSignedOut(true);
  askWho();
};

const WHO = "/session";

async function request<T>(
  method: string,
  path: string,
  body?: unknown,
  signal?: AbortSignal,
): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`/admin/api${path}`, {
      method,
      headers: { "Content-Type": "application/json", "X-KeepStuff": "1" },
      body: body === undefined ? undefined : JSON.stringify(body),
      // An expired sign-in answers with a redirect to the login page of another site.
      redirect: "manual",
      signal,
    });
  } catch (error) {
    if (signal?.aborted) throw error; // Nobody waits for this answer any more.
    throw new ApiError("UNAVAILABLE");
  }
  const isSignedOut = response.type === "opaqueredirect" || response.status === 401;
  if (path !== WHO && (isSignedOut || (signedOut && response.ok))) heardWhoItIs(!isSignedOut);
  if (isSignedOut) {
    setSignedOut(true);
    throw new ApiError("UNAUTHORIZED");
  }
  if (response.ok) return response.json();
  // Something on the way may have answered, in its own words.
  const failure = (await response.json().catch(() => null)) as Partial<ErrorBody> | null;
  const code = failure?.error?.code ?? (response.status >= 500 ? "UNAVAILABLE" : "INTERNAL");
  const limit = failure?.error?.details?.limit;
  throw new ApiError(code, failure?.error?.message, typeof limit === "string" ? limit : undefined);
}

const sharingOf = ({ sharingRevision, visibility }: ItemSummary) => ({
  revision: sharingRevision,
  visibility,
});

/**
 * Asks for the way to Google, which comes back to a page of this site. This is not part of the
 * API of the pages, because nobody is signed in yet.
 */
export async function startSignIn(to: string): Promise<string> {
  const response = await visitSignIn("google", { to });
  const { url } = (await response.json()) as { url: string };
  return url;
}
export async function signOut() {
  await visitSignIn("sign-out", {});
  // Who it was is not true any more, also if that is on its way.
  turns += 1;
}
/** For a page that is still there after that. */
export const stayedSignedOut = () => setSignedOut(true);

async function visitSignIn(path: string, body: object): Promise<Response> {
  const response = await fetch(`/api/auth/${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-KeepStuff": "1" },
    body: JSON.stringify(body),
    redirect: "manual",
  }).catch(() => null);
  if (response?.ok) return response;
  if (response?.status === 404) {
    throw new Error("Signing in with Google isn’t set up on this site.");
  }
  throw new ApiError(response && response.status < 500 ? "INTERNAL" : "UNAVAILABLE");
}

export const api = {
  getSession: (signal: AbortSignal) => request<OwnerSession>("GET", WHO, undefined, signal),
  /** The whole library. The order by ID stays the same while items change, so none is skipped. */
  listItems: async (signal: AbortSignal) => {
    const items: ItemSummary[] = [];
    let cursor: string | null = null;
    do {
      const query = new URLSearchParams({ sort: "id", limit: "100", ...(cursor && { cursor }) });
      const page: ItemPage = await request("GET", `/items?${query}`, undefined, signal);
      items.push(...page.items);
      cursor = page.nextCursor;
    } while (cursor);
    return items;
  },
  getItem: (id: string) => request<ItemDetail>("GET", `/items/${id}`),
  createPreview: (id: string, target: PreviewTarget, signal?: AbortSignal) =>
    request<{ url: string; expiresAt: string }>("POST", `/items/${id}/previews`, target, signal),
  share: (id: string, visibility: Visibility, seen: ItemSummary) =>
    request<ShareResult>(
      "PUT",
      `/items/${id}/sharing`,
      visibility === "private"
        ? { visibility }
        : {
            visibility,
            expectedVersion: seen.latestVersion,
            expectedSharing: sharingOf(seen),
          },
    ),
  restoreVersion: (id: string, version: number, seen: ItemSummary) =>
    request<RestoreResult>("POST", `/items/${id}/versions/${version}/restore`, {
      expectedVersion: seen.latestVersion,
      expectedSharing: sharingOf(seen),
    }),
  /** Refused if they are not the ones that were seen any more. */
  setTags: (id: string, tags: readonly string[], seen: readonly string[]) =>
    request<SetTagsResult>("PUT", `/items/${id}/tags`, { tags, expectedTags: seen }),
  /** On all pages at once, or refused if those that have it are not the ones that were seen. */
  renameTag: (input: RenameTagInput) => request<RenameTagResult>("POST", "/tags/rename", input),
  undoRename: (input: UndoRenameInput) =>
    request<UndoRenameResult>("POST", "/tags/rename/undo", input),
  deleteItem: (id: string, expectedVersion: number, expectedDraftRevision: number) =>
    request<{ ok: true }>("DELETE", `/items/${id}`, { expectedVersion, expectedDraftRevision }),
  listTokens: () => request<{ tokens: ApiTokenSummary[] }>("GET", "/tokens"),
  createToken: (name: string, scopes: Scope[]) =>
    request<{ token: string; summary: ApiTokenSummary }>("POST", "/tokens", { name, scopes }),
  revokeToken: (id: string) => request<{ ok: true }>("DELETE", `/tokens/${id}`),
  getSystem: () => request<SystemStatus>("GET", "/system"),
  getTrials: () => request<TrialsStatus>("GET", "/trials"),
  /** Only what was decided, as another device may have changed the rest. */
  setTrials: (change: { isOpen: boolean } | { seats: number }) =>
    request<TrialsStatus>("PUT", "/trials", change),
  endTrials: (ids: readonly string[]) => request<TrialsStatus>("POST", "/trials/end", { ids }),
  rebuild: (cursor: string | null) =>
    request<RebuildStep>(
      "POST",
      `/system/rebuild${cursor ? `?${new URLSearchParams({ cursor })}` : ""}`,
    ),
};
