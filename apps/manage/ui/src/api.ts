import type {
  ApiTokenSummary,
  ErrorBody,
  ErrorCode,
  ItemDetail,
  ItemPage,
  PreviewTarget,
  PublishResult,
  Scope,
  ShareResult,
  SystemStatus,
  Visibility,
} from "@keepstuff/core";

const MESSAGES: Record<ErrorCode, string> = {
  INVALID_INPUT: "輸入的內容不正確",
  UNAUTHORIZED: "登入已過期，請重新整理頁面",
  FORBIDDEN: "這個帳號沒有權限",
  NOT_FOUND: "找不到這個項目",
  VERSION_CONFLICT: "作品剛才有更新，請確認最新內容後再試一次",
  DRAFT_CONFLICT: "草稿剛才有更新，請確認最新內容後再試一次",
  MISSING_BLOB: "有檔案尚未上傳完成",
  NOT_PUBLISHED: "要先發布一個版本才能分享",
  ITEM_DELETED: "這件作品已經刪除",
  UNAVAILABLE: "服務暫時無法使用，請稍後再試",
  INTERNAL: "發生錯誤，請再試一次",
};

export class ApiError extends Error {
  readonly code: ErrorCode;
  constructor(code: ErrorCode) {
    super(MESSAGES[code]);
    this.name = "ApiError";
    this.code = code;
  }
}

async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`/admin/api${path}`, {
      method,
      headers: { "Content-Type": "application/json", "X-KeepStuff": "1" },
      body: body === undefined ? undefined : JSON.stringify(body),
      // An expired sign-in answers with a redirect to the login page of another site.
      redirect: "manual",
    });
  } catch {
    throw new ApiError("UNAVAILABLE");
  }
  if (response.type === "opaqueredirect") throw new ApiError("UNAUTHORIZED");
  if (response.ok) return response.json();
  const failure: ErrorBody | null = await response.json().catch(() => null);
  throw new ApiError(failure?.error.code ?? (response.status >= 500 ? "UNAVAILABLE" : "INTERNAL"));
}

export type RebuildStep = {
  phase: "deletions" | "versions" | "sharing" | "files";
  processed: number;
  missingFiles: string[];
  nextCursor: string | null;
};

export const api = {
  listItems: (query: string, cursor: string | null) =>
    request<ItemPage>("GET", `/items?${new URLSearchParams({ query, ...(cursor && { cursor }) })}`),
  getItem: (id: string) => request<ItemDetail>("GET", `/items/${id}`),
  createPreview: (id: string, target: PreviewTarget) =>
    request<{ url: string; expiresAt: string }>("POST", `/items/${id}/previews`, target),
  share: (id: string, visibility: Visibility, expectedVersion: number) =>
    request<ShareResult>(
      "PUT",
      `/items/${id}/sharing`,
      visibility === "private" ? { visibility } : { visibility, expectedVersion },
    ),
  restoreVersion: (id: string, version: number, expectedVersion: number) =>
    request<PublishResult>("POST", `/items/${id}/versions/${version}/restore`, { expectedVersion }),
  deleteItem: (id: string, expectedVersion: number, expectedDraftRevision: number) =>
    request<{ ok: true }>("DELETE", `/items/${id}`, { expectedVersion, expectedDraftRevision }),
  listTokens: () => request<{ tokens: ApiTokenSummary[] }>("GET", "/tokens"),
  createToken: (name: string, scopes: Scope[]) =>
    request<{ token: string; summary: ApiTokenSummary }>("POST", "/tokens", { name, scopes }),
  revokeToken: (id: string) => request<{ ok: true }>("DELETE", `/tokens/${id}`),
  getSystem: () => request<SystemStatus>("GET", "/system"),
  rebuild: (cursor: string | null) =>
    request<RebuildStep>(
      "POST",
      `/system/rebuild${cursor ? `?${new URLSearchParams({ cursor })}` : ""}`,
    ),
};
