import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

/** The R2 bucket that holds the files and the journal. */
export class Bucket extends Context.Service<Bucket, R2Bucket>()("keepstuff/Bucket") {}

/** R2 did not do what it was asked. */
export class StorageError extends Schema.TaggedError<StorageError>()("StorageError", {
  message: Schema.String,
  cause: Schema.Defect(),
}) {}

export const fromStorage = <A>(operation: () => Promise<A>) =>
  Effect.tryPromise({
    try: operation,
    catch: (cause) =>
      new StorageError({ message: cause instanceof Error ? cause.message : String(cause), cause }),
  });

export const inBucket = <A>(operation: (bucket: R2Bucket) => Promise<A>) =>
  Effect.flatMap(Bucket, (bucket) => fromStorage(() => operation(bucket)));
