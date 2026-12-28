import { fromBase64Url, toBase64Url } from "./encoding.ts";
import { isItemId } from "./ids.ts";

export const PREVIEW_LIFETIME_SECONDS = 60 * 60;

export type PreviewTarget = { type: "version" | "draft"; number: number };
export type PreviewClaims = { itemId: string; target: PreviewTarget; expiresAt: number };

const encoder = new TextEncoder();
const HMAC = { name: "HMAC", hash: "SHA-256" } as const;

function importKey(secret: string, usage: "sign" | "verify") {
  return crypto.subtle.importKey("raw", encoder.encode(secret), HMAC, false, [usage]);
}

/** Creates a short-lived capability that lets the author view a page that is not shared. */
export async function signPreviewToken(claims: PreviewClaims, secret: string): Promise<string> {
  const { itemId, target, expiresAt } = claims;
  const payload = toBase64Url(
    encoder.encode(JSON.stringify([itemId, target.type, target.number, expiresAt])),
  );
  const key = await importKey(secret, "sign");
  const signature = await crypto.subtle.sign("HMAC", key, encoder.encode(payload));
  return `${payload}.${toBase64Url(new Uint8Array(signature))}`;
}

/** Returns null for a token that is malformed, forged or expired. */
export async function verifyPreviewToken(
  token: string,
  secret: string,
  nowSeconds: number,
): Promise<PreviewClaims | null> {
  const [payload, signature, extra] = token.split(".");
  if (!payload || !signature || extra !== undefined) return null;
  const signatureBytes = fromBase64Url(signature);
  const payloadBytes = fromBase64Url(payload);
  if (!signatureBytes || !payloadBytes) return null;

  const key = await importKey(secret, "verify");
  const valid = await crypto.subtle.verify("HMAC", key, signatureBytes, encoder.encode(payload));
  if (!valid) return null;

  const [itemId, type, number, expiresAt] = JSON.parse(new TextDecoder().decode(payloadBytes));
  if (!isItemId(itemId) || expiresAt <= nowSeconds) return null;
  return { itemId, target: { type, number }, expiresAt };
}
