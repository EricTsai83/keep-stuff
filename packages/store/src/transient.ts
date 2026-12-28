/**
 * Failures of D1 and R2 that pass on their own. D1 has no error classes, only the messages listed
 * at https://developers.cloudflare.com/d1/observability/debug-d1/#error-list. R2 adds a code:
 * https://developers.cloudflare.com/r2/api/error-codes/
 */
const TRANSIENT = [
  /network connection lost/i,
  /because its code was updated/i,
  /caused object to be reset/i,
  /transient issue on remote node/i,
  /disconnected from primary/i,
  /D1 DB is overloaded/i,
  /exceeded D1's free tier daily/i,
  /\((?:10001|10043|10058)\)/, // R2: internal error, service unavailable, too many requests.
];

/**
 * Tells an outage, which is worth a retry, from a fault in KeepStuff, which is not. The message of
 * D1 or R2 is the innermost cause: a client of Effect puts its own errors around it.
 */
export function isTransientFailure(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  return (
    TRANSIENT.some((pattern) => pattern.test(error.message)) || isTransientFailure(error.cause)
  );
}
