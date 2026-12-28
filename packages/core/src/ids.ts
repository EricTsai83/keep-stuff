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

/** 16 base32 symbols carry 80 bits of randomness. */
function randomCode(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(RANDOM_LENGTH));
  return Array.from(bytes, (byte) => RANDOM_ALPHABET[byte % 32]).join("");
}

/** Says which item is meant. It never changes and grants nothing, so it may be seen by anyone. */
export const createItemId = randomCode;
/** Lets whoever has it read one item shared by link. Stopping to share throws it away. */
export const createShareKey = randomCode;

export function createApiToken(): string {
  return API_TOKEN_PREFIX + toBase64Url(crypto.getRandomValues(new Uint8Array(32)));
}
