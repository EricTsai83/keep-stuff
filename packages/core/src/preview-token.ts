import * as Effect from "effect/Effect";
import { fromBase64Url, toBase64Url } from "./encoding.ts";
import { isItemId } from "./ids.ts";

export type PreviewTarget = { type: "version" | "draft"; number: number };
export type PreviewClaims = {
  itemId: string;
  target: PreviewTarget;
  expiresAt: number;
  /** The guest that the item belongs to. Without it, the item is the owner's. */
  guest?: string | undefined;
};

/**
 * The first part of a token for what a guest has, which is signed as well. An ID can belong to
 * somebody else later, so neither token may ever pass for one of the other kind.
 */
const GUEST_MARK = "guest";

const encoder = new TextEncoder();
const HMAC = { name: "HMAC", hash: "SHA-256" } as const;

const importKey = (secret: string, usage: "sign" | "verify") =>
  Effect.promise(() =>
    crypto.subtle.importKey("raw", encoder.encode(secret), HMAC, false, [usage]),
  );

/** Creates a short-lived capability that lets the author view a page that is not shared. */
export const signPreviewToken = Effect.fn("signPreviewToken")(function* (
  { itemId, target, expiresAt, guest }: PreviewClaims,
  secret: string,
) {
  const claims = [itemId, target.type, target.number, expiresAt, ...(guest ? [guest] : [])];
  const encoded = toBase64Url(encoder.encode(JSON.stringify(claims)));
  const payload = guest ? `${GUEST_MARK}.${encoded}` : encoded;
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
  const isGuest = token.startsWith(`${GUEST_MARK}.`);
  const [encoded, signature, extra] = token.slice(isGuest ? GUEST_MARK.length + 1 : 0).split(".");
  if (!encoded || !signature || extra !== undefined) return null;
  const payload = isGuest ? `${GUEST_MARK}.${encoded}` : encoded;
  const signatureBytes = fromBase64Url(signature);
  const payloadBytes = fromBase64Url(encoded);
  if (!signatureBytes || !payloadBytes) return null;

  const key = yield* importKey(secret, "verify");
  const valid = yield* Effect.promise(() =>
    crypto.subtle.verify("HMAC", key, signatureBytes, encoder.encode(payload)),
  );
  if (!valid) return null;

  const [itemId, type, number, expiresAt, guest] = JSON.parse(
    new TextDecoder().decode(payloadBytes),
  );
  if (!isItemId(itemId) || expiresAt <= nowSeconds || isGuest !== (guest !== undefined))
    return null;
  return {
    itemId,
    target: { type, number },
    expiresAt,
    ...(isGuest && { guest }),
  } as PreviewClaims;
});
