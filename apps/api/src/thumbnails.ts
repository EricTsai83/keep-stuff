import { waitUntil } from "cloudflare:workers";
import { previewPath, signPreviewToken } from "@keepstuff/core";
import {
  findDueThumbnail,
  giveUpThumbnail,
  listDueThumbnails,
  saveThumbnail,
  spendGuestThumbnail,
  sweepThumbnails,
  type ThumbnailJob,
} from "@keepstuff/store";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { type Bindings, inMaintenance, WorkerEnv } from "./context.ts";

/**
 * The pictures in the lists. Whoever saves something only leaves a message that a picture is needed,
 * and does not wait for it. The queue brings the message back to this Worker, which opens the page in
 * a browser at Cloudflare. A message that gets lost is made up for every hour.
 *
 * All of this is optional. Without it, the lists show an icon.
 */

/** A draft is often saved again right away, and then nobody needs a picture of this one. */
const DRAFT_DELAY_SECONDS = 5 * 60;
/** The first attempt and three more. `max_retries` in wrangler.jsonc has to allow as many. */
const ATTEMPTS = 4;
const RETRY_SECONDS = 60;
/** What the hourly job asks for at once. Cloudflare takes no more in one go. */
const MISSING_AT_ONCE = 100;
/** Between those. The free plan takes one picture every 10 seconds, and turns away the others. */
const APART_SECONDS = 15;

/** A small window, so that a page can be read when it is made small, but not one of a phone. */
const WINDOW = { width: 900, height: 576, deviceScaleFactor: 1.5 };
const LOAD_MS = 20_000;
/** For what a page still does once it has loaded, such as drawing itself or moving into place. */
const SETTLE_MS = 3000;
/** With that, and for a page that keeps the browser busy. */
const ACTION_MS = 30_000;
/** The address of the page only has to work while the browser opens it. */
const ADDRESS_SECONDS = 5 * 60;

// ── Asking for a picture ─────────────────────────────────────────────────────────────────────

/** Never fails, as what was saved is saved. */
export const askForThumbnail = Effect.fn("askForThumbnail")(function* (job: ThumbnailJob) {
  const { THUMBNAILS } = yield* WorkerEnv;
  if (!THUMBNAILS) return;
  const delaySeconds = job.type === "draft" ? DRAFT_DELAY_SECONDS : 0;
  waitUntil(
    THUMBNAILS.send(job, { delaySeconds }).catch((error: unknown) =>
      console.error({ event: "thumbnail_not_requested", itemId: job.itemId, error: String(error) }),
    ),
  );
});

/** The hourly job: cleans up, and asks for what is missing. Also for what is older than this. */
export const catchUpThumbnails = Effect.fn("catchUpThumbnails")(function* ({
  THUMBNAILS,
}: Bindings) {
  const removed = yield* sweepThumbnails();
  if (!THUMBNAILS) return { removed, requested: 0 };
  const missing = yield* listDueThumbnails(MISSING_AT_ONCE);
  if (missing.length > 0) {
    const messages = missing.map((body, index) => ({ body, delaySeconds: index * APART_SECONDS }));
    yield* Effect.tryPromise(() => THUMBNAILS.sendBatch(messages));
  }
  return { removed, requested: missing.length };
});

// ── Taking it ────────────────────────────────────────────────────────────────────────────────

export class NoPicture extends Schema.TaggedError<NoPicture>()("NoPicture", {
  message: Schema.String,
  /** Too many at once, or too many today. That says nothing about the page. */
  isBusy: Schema.Boolean,
  retryAfter: Schema.NullOr(Schema.Number),
}) {}

const takePicture = Effect.fn("takePicture")(function* (
  browser: BrowserRun,
  { itemId, type, number }: ThumbnailJob,
  guest: string | null,
  env: Bindings,
) {
  const expiresAt = Math.floor((yield* Clock.currentTimeMillis) / 1000) + ADDRESS_SECONDS;
  const claims = { itemId, target: { type, number }, expiresAt, guest: guest ?? undefined };
  const token = yield* signPreviewToken(claims, env.PREVIEW_SIGNING_KEY);
  const response = yield* Effect.tryPromise(() =>
    browser.quickAction("screenshot", {
      url: `${env.CONTENT_ORIGIN}/still${previewPath(token)}`,
      viewport: WINDOW,
      // Everything a page uses is in its own folder, so nothing comes much later.
      gotoOptions: { waitUntil: "load", timeout: LOAD_MS },
      // Only a page has this, and not a message in place of one. See calm.ts of the content Worker.
      waitForSelector: { selector: "html[inert]", timeout: 5000 },
      waitForTimeout: SETTLE_MS,
      actionTimeout: ACTION_MS,
      screenshotOptions: { type: "webp", quality: 80 },
      // The address is a secret.
      cacheTTL: 0,
    }),
  );
  if (response.ok) return yield* Effect.tryPromise(() => response.arrayBuffer());
  const text = yield* Effect.tryPromise(() => response.text());
  return yield* new NoPicture({
    message: `HTTP ${response.status}: ${text.replaceAll(token, "…").slice(0, 500)}`,
    isBusy: response.status === 429,
    retryAfter: Number(response.headers.get("Retry-After")) || null,
  });
});

/** Says what became of it. Only what is still needed is taken. */
const makeThumbnail = Effect.fn("makeThumbnail")(function* (job: ThumbnailJob, env: Bindings) {
  if (!env.BROWSER || env.DEV_NO_THUMBNAILS) return "off";
  const due = yield* findDueThumbnail(job);
  if (!due) return "not needed";
  // The next day, the hourly job asks for it again.
  if (due.guest && !(yield* spendGuestThumbnail())) return "too many today";
  const picture = yield* takePicture(env.BROWSER, job, due.guest, env);
  return (yield* saveThumbnail(job, picture)) ? "taken" : "not needed";
});

/** Handles one message of the queue. */
export const handleThumbnail = Effect.fn("handleThumbnail")(function* (
  message: Message<ThumbnailJob>,
  env: Bindings,
) {
  const job = message.body;
  // Nothing is written while the database is being restored. Afterwards the hourly job asks again.
  if (inMaintenance(env)) return message.ack();
  yield* makeThumbnail(job, env).pipe(
    Effect.tap((result) =>
      Effect.sync(() => {
        console.log({ event: "thumbnail", ...job, result });
        message.ack();
      }),
    ),
    Effect.catchCause(
      Effect.fnUntraced(function* (cause) {
        const error = Cause.squash(cause);
        const { isBusy, retryAfter } =
          error instanceof NoPicture ? error : { isBusy: false, retryAfter: null };
        const { attempts } = message;
        const details = { ...job, attempts, error: Cause.pretty(cause) };
        console.error({ event: "thumbnail_failed", ...details });
        if (attempts < ATTEMPTS) {
          return message.retry({ delaySeconds: retryAfter ?? RETRY_SECONDS * attempts });
        }
        if (!isBusy) yield* giveUpThumbnail(job);
        message.ack();
      }),
    ),
  );
});
