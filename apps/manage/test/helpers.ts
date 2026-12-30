import { createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { type FileRef, type Scope, sha256Hex, type VersionContent } from "@keepstuff/core";
import { createToken, type Store, storeLayer } from "@keepstuff/store";
import * as Effect from "effect/Effect";
import * as Jwks from "effect/jose/Jwks";
import * as Schema from "effect/Schema";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import { createApp } from "../src/app.ts";

export const ORIGIN = "https://manage.example";

/** Runs an operation of the store on its own, outside a request. */
export const inStore = <A, E>(operation: Effect.Effect<A, E, Store>) =>
  Effect.runPromise(Effect.provide(operation, storeLayer(env)));

const keys = await generateKeyPair("RS256");
const strangerKeys = await generateKeyPair("RS256");
const publicKey = { ...(await exportJWK(keys.publicKey)), kid: "k", alg: "RS256" };
/** What Cloudflare publishes about the keys that it signs with. */
export const keySet = Schema.decodeUnknownSync(Jwks.KeySet)({ keys: [publicKey] });
const localKeys = Effect.runSync(Jwks.makeLocal(keySet));
const app = createApp({ accessKeys: () => localKeys });

export async function send(path: string, init: RequestInit = {}, overrides: Partial<Env> = {}) {
  const url = path.startsWith("http") ? path : ORIGIN + path;
  const context = createExecutionContext();
  const response = await app.fetch(new Request(url, init), { ...env, ...overrides }, context);
  await waitOnExecutionContext(context);
  return response;
}

type Claims = {
  email?: string;
  audience?: string;
  issuer?: string;
  expires?: string;
  forged?: boolean;
};

export function accessToken(claims: Claims = {}) {
  const { email = "owner@example.com", audience = "audience", expires = "1h" } = claims;
  const { issuer = "https://team.cloudflareaccess.com", forged = false } = claims;
  return new SignJWT({ email })
    .setProtectedHeader({ alg: "RS256", kid: "k" })
    .setAudience(audience)
    .setIssuer(issuer)
    .setExpirationTime(expires)
    .sign(forged ? strangerKeys.privateKey : keys.privateKey);
}

const ownerToken = await accessToken();

/** A request from the signed-in owner's management UI. */
export async function owner<T = Record<string, unknown>>(
  method: string,
  path: string,
  body?: unknown,
  overrides: Partial<Env> = {},
): Promise<{ status: number; body: T }> {
  const headers = {
    "Cf-Access-Jwt-Assertion": ownerToken,
    Origin: ORIGIN,
    "X-KeepStuff": "1",
    "Content-Type": "application/json",
  };
  const init = { method, headers, body: body === undefined ? undefined : JSON.stringify(body) };
  const response = await send(`/admin/api${path}`, init, overrides);
  return { status: response.status, body: await response.json<T>() };
}

/** Creates a client that uses an API token with the given scopes. */
export async function client(...scopes: Scope[]) {
  const actor = { workspaceId: "default", name: "owner" };
  // Several clients may have the same scopes, but no two tokens the same name.
  const name = `${scopes.join("-")} ${crypto.randomUUID()}`;
  const { token, summary } = await inStore(createToken(actor, { name, scopes }));
  const headers = { Authorization: `Bearer ${token}` };

  const call = async <T = Record<string, unknown>>(
    method: string,
    path: string,
    body?: unknown,
    overrides: Partial<Env> = {},
  ): Promise<{ status: number; body: T }> => {
    const init = { method, headers, body: body === undefined ? undefined : JSON.stringify(body) };
    const response = await send(`/api/v1${path}`, init, overrides);
    return { status: response.status, body: await response.json<T>() };
  };
  const upload = async (text: string, overrides: Partial<Env> = {}) => {
    const bytes = new TextEncoder().encode(text);
    const sha256 = await Effect.runPromise(sha256Hex(bytes));
    const uploadHeaders = { ...headers, "Content-Length": String(bytes.length) };
    const init = { method: "PUT", headers: uploadHeaders, body: bytes };
    const { status } = await send(`/api/v1/blobs/${sha256}`, init, overrides);
    return { sha256, status };
  };
  return { call, upload, headers, tokenId: summary.id };
}

export type Client = Awaited<ReturnType<typeof client>>;

export async function contentOf(
  agent: Client,
  html: string,
  source?: string,
): Promise<VersionContent> {
  const files: FileRef[] = [
    { kind: "site", path: "index.html", sha256: (await agent.upload(html)).sha256 },
  ];
  if (source) {
    files.push({
      kind: "source",
      path: "src/App.tsx",
      sha256: (await agent.upload(source)).sha256,
    });
  }
  return { title: html, summary: "", tags: [], files };
}

export async function publish(agent: Client, id: string, expectedVersion: number, html: string) {
  const content = await contentOf(agent, html);
  return agent.call("POST", `/items/${id}/versions`, { expectedVersion, content });
}
