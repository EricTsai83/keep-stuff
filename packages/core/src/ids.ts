import { toBase64Url } from "./encoding.ts";
import { LIMITS } from "./limits.ts";

const ITEM_ID = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
/** Crockford base32: 32 symbols without the look-alikes i, l, o, u. */
const RANDOM_ALPHABET = "0123456789abcdefghjkmnpqrstvwxyz";
const RANDOM_LENGTH = 16;
const API_TOKEN_PREFIX = "ks_";

export function isItemId(value: string): boolean {
  return value.length <= LIMITS.itemIdLength && ITEM_ID.test(value);
}

/** An unguessable public ID: 16 base32 symbols carry 80 bits of randomness. */
export function createPublicId(itemId: string): string {
  const bytes = crypto.getRandomValues(new Uint8Array(RANDOM_LENGTH));
  const suffix = Array.from(bytes, (byte) => RANDOM_ALPHABET[byte % 32]).join("");
  return `${itemId}-${suffix}`;
}

export function createApiToken(): string {
  return API_TOKEN_PREFIX + toBase64Url(crypto.getRandomValues(new Uint8Array(32)));
}
