import * as Effect from "effect/Effect";
import { fromBase64Url, toBase64Url } from "./encoding.ts";
import { isItemId } from "./ids.ts";

export type PreviewTarget = { type: "version" | "draft"; number: number };
export type PreviewClaims = { itemId: string; target: PreviewTarget; expiresAt: number };

const encoder = new TextEncoder();
const HMAC = { name: "HMAC", hash: "SHA-256" } as const;

const importKey = (secret: string, usage: "sign" | "verify") =>
  Effect.promise(() =>
    crypto.subtle.importKey("raw", encoder.encode(secret), HMAC, false, [usage]),
  );

/** Creates a short-lived capability that lets the author view a page that is not shared. */
export const signPreviewToken = Effect.fn("signPreviewToken")(function* (
  { itemId, target, expiresAt }: PreviewClaims,
  secret: string,
) {
  const payload = toBase64Url(
    encoder.encode(JSON.stringify([itemId, target.type, target.number, expiresAt])),
  );
  const key = yield* importKey(secret, "sign");
  const signature = yield* Effect.promise(() =>
    crypto.subtle.sign("HMAC", key, encoder.encode(payload)),
  );
  return `${payload}.${toBase64Url(new Uint8Array(signature))}`;
});

/** Returns null for a token that is malformed, forged or expired. */
export const verifyPreviewToken = Effect.fn("verifyPreviewToken")(function* (
  token: string,
  secret: string,
  nowSeconds: number,
) {
  const [payload, signature, extra] = token.split(".");
  if (!payload || !signature || extra !== undefined) return null;
  const signatureBytes = fromBase64Url(signature);
  const payloadBytes = fromBase64Url(payload);
  if (!signatureBytes || !payloadBytes) return null;

  const key = yield* importKey(secret, "verify");
  const valid = yield* Effect.promise(() =>
    crypto.subtle.verify("HMAC", key, signatureBytes, encoder.encode(payload)),
  );
  if (!valid) return null;

  const [itemId, type, number, expiresAt] = JSON.parse(new TextDecoder().decode(payloadBytes));
  if (!isItemId(itemId) || expiresAt <= nowSeconds) return null;
  return { itemId, target: { type, number }, expiresAt } as PreviewClaims;
});
