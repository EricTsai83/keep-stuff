import {
  type ApiTokenSummary,
  AppError,
  type CreateTokenInput,
  createApiToken,
  type Scope,
  sha256Hex,
} from "@keepstuff/core";
import { isRevocationJournaled, journalRevocation, tryJournal } from "./journal.ts";
import { type Actor, now, type Store } from "./store.ts";

const LAST_USED_PRECISION_MS = 60 * 60 * 1000;

/** The token itself is returned once and only its hash is stored. */
export async function createToken(
  { db }: Store,
  actor: Actor,
  { name, scopes }: CreateTokenInput,
): Promise<{ token: string; summary: ApiTokenSummary }> {
  const token = createApiToken();
  const summary = { id: crypto.randomUUID(), name, scopes, createdAt: now(), lastUsedAt: null };
  await db
    .prepare(
      `INSERT INTO api_tokens (id, workspace_id, name, token_hash, scopes, created_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6)`,
    )
    .bind(
      summary.id,
      actor.workspaceId,
      name,
      await sha256Hex(token),
      JSON.stringify(scopes),
      summary.createdAt,
    )
    .run();
  return { token, summary };
}

export async function listTokens({ db }: Store, actor: Actor): Promise<ApiTokenSummary[]> {
  const { results } = await db
    .prepare(
      `SELECT id, name, scopes, created_at, last_used_at FROM api_tokens
       WHERE workspace_id = ?1 AND revoked_at IS NULL ORDER BY created_at DESC`,
    )
    .bind(actor.workspaceId)
    .all<{
      id: string;
      name: string;
      scopes: string;
      created_at: string;
      last_used_at: string | null;
    }>();
  return results.map((row) => ({
    id: row.id,
    name: row.name,
    scopes: JSON.parse(row.scopes),
    createdAt: row.created_at,
    lastUsedAt: row.last_used_at,
  }));
}

export async function revokeToken(store: Store, actor: Actor, tokenId: string): Promise<void> {
  const { meta } = await store.db
    .prepare(
      `UPDATE api_tokens SET revoked_at = ?3
       WHERE id = ?1 AND workspace_id = ?2 AND revoked_at IS NULL`,
    )
    .bind(tokenId, actor.workspaceId, now())
    .run();
  if (meta.changes === 0) throw new AppError("NOT_FOUND", "The token does not exist");
  await tryJournal("revocation", tokenId, () => journalRevocation(store, tokenId));
}

export type AuthenticatedToken = {
  actor: Actor;
  scopes: Scope[];
  /** Set when the last use is worth recording. Kept coarse to avoid a write per request. */
  recordUse: (() => Promise<unknown>) | null;
};

/** With `askJournal`, a token is also refused if only the journal knows that it was revoked. */
export async function authenticateToken(
  store: Store,
  token: string,
  { askJournal = false }: { askJournal?: boolean } = {},
): Promise<AuthenticatedToken | null> {
  const { db } = store;
  const row = await db
    .prepare(
      `SELECT id, workspace_id, name, scopes, last_used_at FROM api_tokens
       WHERE token_hash = ?1 AND revoked_at IS NULL`,
    )
    .bind(await sha256Hex(token))
    .first<{
      id: string;
      workspace_id: string;
      name: string;
      scopes: string;
      last_used_at: string | null;
    }>();
  if (!row) return null;
  if (askJournal && (await isRevocationJournaled(store, row.id))) return null;
  const lastUsed = row.last_used_at ? Date.parse(row.last_used_at) : 0;
  const isStale = Date.now() - lastUsed > LAST_USED_PRECISION_MS;
  return {
    actor: { workspaceId: row.workspace_id, name: `token:${row.name}` },
    scopes: JSON.parse(row.scopes),
    recordUse: isStale
      ? () =>
          db
            .prepare("UPDATE api_tokens SET last_used_at = ?2 WHERE id = ?1")
            .bind(row.id, now())
            .run()
      : null,
  };
}
