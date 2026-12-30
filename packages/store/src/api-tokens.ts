import {
  type ApiTokenSummary,
  type CreatedToken,
  type CreateTokenInput,
  createApiToken,
  InvalidInput,
  NotFound,
  type Scope,
  sha256Hex,
  tokenNameKey,
} from "@keepstuff/core";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import { all, first, run } from "./database.ts";
import { isRevocationJournaled, journalRevocation, tryJournal } from "./journal.ts";
import { type Actor, now } from "./state.ts";

const LAST_USED_PRECISION_MS = 60 * 60 * 1000;

/**
 * The token itself is returned once and only its hash is stored. Two requests at the same moment
 * could still use one name, which only makes them harder to tell apart.
 */
export const createToken = Effect.fn("createToken")(function* (
  actor: Actor,
  { name, scopes }: CreateTokenInput,
) {
  const key = tokenNameKey(name);
  if ((yield* listTokens(actor)).some((other) => tokenNameKey(other.name) === key)) {
    return yield* new InvalidInput({ message: "Another token has this name" });
  }
  const token = createApiToken();
  const createdAt = yield* now;
  const summary = { id: crypto.randomUUID(), name, scopes, createdAt, lastUsedAt: null };
  yield* run(
    `INSERT INTO api_tokens (id, workspace_id, name, token_hash, scopes, created_at)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6)`,
    summary.id,
    actor.workspaceId,
    name,
    yield* sha256Hex(token),
    JSON.stringify(scopes),
    createdAt,
  );
  return { token, summary } satisfies CreatedToken;
});

export const listTokens = Effect.fn("listTokens")(function* (actor: Actor) {
  const rows = yield* all<{
    id: string;
    name: string;
    scopes: string;
    created_at: string;
    last_used_at: string | null;
  }>(
    `SELECT id, name, scopes, created_at, last_used_at FROM api_tokens
     WHERE workspace_id = ?1 AND revoked_at IS NULL ORDER BY created_at DESC`,
    actor.workspaceId,
  );
  return rows.map(
    (row): ApiTokenSummary => ({
      id: row.id,
      name: row.name,
      scopes: JSON.parse(row.scopes),
      createdAt: row.created_at,
      lastUsedAt: row.last_used_at,
    }),
  );
});

export const revokeToken = Effect.fn("revokeToken")(function* (actor: Actor, tokenId: string) {
  const changes = yield* run(
    `UPDATE api_tokens SET revoked_at = ?3
     WHERE id = ?1 AND workspace_id = ?2 AND revoked_at IS NULL`,
    tokenId,
    actor.workspaceId,
    yield* now,
  );
  if (changes === 0) return yield* new NotFound({ message: "The token does not exist" });
  yield* tryJournal("revocation", tokenId, journalRevocation(tokenId));
});

/** With `askJournal`, a token is also refused if only the journal knows that it was revoked. */
export const authenticateToken = Effect.fn("authenticateToken")(function* (
  token: string,
  { askJournal = false }: { askJournal?: boolean } = {},
) {
  const row = yield* first<{
    id: string;
    workspace_id: string;
    name: string;
    scopes: string;
    last_used_at: string | null;
  }>(
    `SELECT id, workspace_id, name, scopes, last_used_at FROM api_tokens
     WHERE token_hash = ?1 AND revoked_at IS NULL`,
    yield* sha256Hex(token),
  );
  if (!row) return null;
  if (askJournal && (yield* isRevocationJournaled(row.id))) return null;
  const lastUsed = row.last_used_at ? Date.parse(row.last_used_at) : 0;
  const isStale = (yield* Clock.currentTimeMillis) - lastUsed > LAST_USED_PRECISION_MS;
  return {
    actor: { workspaceId: row.workspace_id, name: `token:${row.name}` } satisfies Actor,
    scopes: JSON.parse(row.scopes) as Scope[],
    /** Set when the last use is worth recording. Kept coarse to avoid a write per request. */
    recordUse: isStale ? recordUse(row.id) : null,
  };
});

const recordUse = Effect.fn("recordUse")(function* (tokenId: string) {
  yield* run("UPDATE api_tokens SET last_used_at = ?2 WHERE id = ?1", tokenId, yield* now);
});
