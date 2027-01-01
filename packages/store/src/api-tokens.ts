import {
  type ApiTokenSummary,
  type CreatedToken,
  type CreateTokenInput,
  createApiToken,
  Forbidden,
  InvalidInput,
  NotFound,
  SCOPES,
  sha256Hex,
  TOKEN_NAME_TAKEN,
  tokenNameKey,
} from "@keepstuff/core";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { CountRow, TextOrNull } from "./columns.ts";
import { all, first, listOf, run, sql } from "./database.ts";
import { isRevocationJournaled, journalRevocation, tryJournal } from "./journal.ts";
import { type Actor, now } from "./state.ts";
import { CurrentTerms } from "./terms.ts";

const LAST_USED_PRECISION_MS = 60 * 60 * 1000;

const TokenRow = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  scopes: Schema.fromJsonString(Schema.Array(Schema.Literals(SCOPES))),
  last_used_at: TextOrNull,
});

/**
 * The token itself is returned once and only its hash is stored. SQL cannot tell which names look
 * alike, so the token is only added while the others are still those that were compared.
 */
export const createToken = Effect.fn("createToken")(function* (
  actor: Actor,
  { name, scopes }: CreateTokenInput,
) {
  const key = tokenNameKey(name);
  const token = createApiToken();
  const createdAt = yield* now;
  const summary = { id: crypto.randomUUID(), name, scopes, createdAt, lastUsedAt: null };
  const hash = yield* sha256Hex(token);
  const { tokens: most, isTrial, holder } = yield* CurrentTerms;
  let added = 0;
  while (added === 0) {
    const others = yield* listTokens(actor);
    if (others.some((other) => tokenNameKey(other.name) === key)) {
      return yield* new InvalidInput({ message: TOKEN_NAME_TAKEN });
    }
    // In a trial, those that were revoked count as well.
    const used = isTrial ? yield* countTokens(actor) : others.length;
    if (most !== null && used >= most) {
      const message = `${holder} has at most ${most} tokens`;
      return yield* new Forbidden({ message, details: { limit: "tokens" } });
    }
    const isCounted = isTrial ? sql`` : sql`AND revoked_at IS NULL`;
    added = yield* run(
      sql`INSERT INTO api_tokens (id, workspace_id, name, token_hash, scopes, created_at)
       SELECT ${summary.id}, ${actor.workspaceId}, ${name}, ${hash},
              ${JSON.stringify(scopes)}, ${createdAt}
       WHERE NOT EXISTS (
         SELECT 1 FROM api_tokens
         WHERE workspace_id = ${actor.workspaceId} AND revoked_at IS NULL
           AND id NOT IN ${listOf(others.map(({ id }) => id))})
         AND (${most} IS NULL OR (SELECT COUNT(*) FROM api_tokens
                              WHERE workspace_id = ${actor.workspaceId} ${isCounted}) < ${most})`,
    );
  }
  return { token, summary } satisfies CreatedToken;
});

const countTokens = (actor: Actor) =>
  Effect.map(
    first(
      CountRow,

      sql`SELECT COUNT(*) AS count FROM api_tokens WHERE workspace_id = ${actor.workspaceId}`,
    ),
    (row) => row?.count ?? 0,
  );

const ListedTokenRow = Schema.Struct({ ...TokenRow.fields, created_at: Schema.String });

export const listTokens = Effect.fn("listTokens")(function* (actor: Actor) {
  const rows = yield* all(
    ListedTokenRow,

    sql`SELECT id, name, scopes, created_at, last_used_at FROM api_tokens
     WHERE workspace_id = ${actor.workspaceId} AND revoked_at IS NULL ORDER BY created_at DESC`,
  );
  return rows.map(
    (row): ApiTokenSummary => ({
      id: row.id,
      name: row.name,
      scopes: row.scopes,
      createdAt: row.created_at,
      lastUsedAt: row.last_used_at,
    }),
  );
});

export const revokeToken = Effect.fn("revokeToken")(function* (actor: Actor, tokenId: string) {
  const changes = yield* run(
    sql`UPDATE api_tokens SET revoked_at = ${yield* now}
     WHERE id = ${tokenId} AND workspace_id = ${actor.workspaceId} AND revoked_at IS NULL`,
  );
  if (changes === 0) return yield* new NotFound({ message: "The token does not exist" });
  yield* tryJournal("revocation", tokenId, journalRevocation(tokenId));
});

const KnownTokenRow = Schema.Struct({ ...TokenRow.fields, workspace_id: Schema.String });

/** With `askJournal`, a token is also refused if only the journal knows that it was revoked. */
export const authenticateToken = Effect.fn("authenticateToken")(function* (
  token: string,
  { askJournal = false }: { askJournal?: boolean } = {},
) {
  const row = yield* first(
    KnownTokenRow,

    sql`SELECT id, workspace_id, name, scopes, last_used_at FROM api_tokens
     WHERE token_hash = ${yield* sha256Hex(token)} AND revoked_at IS NULL`,
  );
  if (!row) return null;
  if (askJournal && (yield* isRevocationJournaled(row.id))) return null;
  const lastUsed = row.last_used_at ? Date.parse(row.last_used_at) : 0;
  const isStale = (yield* Clock.currentTimeMillis) - lastUsed > LAST_USED_PRECISION_MS;
  return {
    actor: { workspaceId: row.workspace_id, name: `token:${row.name}` } satisfies Actor,
    scopes: row.scopes,
    /** Set when the last use is worth recording. Kept coarse to avoid a write per request. */
    recordUse: isStale ? recordUse(row.id) : null,
  };
});

const recordUse = Effect.fn("recordUse")(function* (tokenId: string) {
  yield* run(sql`UPDATE api_tokens SET last_used_at = ${yield* now} WHERE id = ${tokenId}`);
});
