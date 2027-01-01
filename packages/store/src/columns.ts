import { VISIBILITIES } from "@keepstuff/core";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

/** What the schemas of several rows have in common. D1 has no booleans, and keeps lists as JSON. */

export const TextOrNull = Schema.NullOr(Schema.String);
export const Flag = Schema.BooleanFromBit;
export const JsonTexts = Schema.fromJsonString(Schema.mutable(Schema.Array(Schema.String)));
const readsAsTexts = (json: string) => Option.isSome(Schema.decodeOption(JsonTexts)(json));
/** The same list as it is stored, for what compares it or writes it again like that. */
export const StoredTexts = Schema.String.check(
  Schema.makeFilter((json) => readsAsTexts(json) || "must be a list of texts as JSON"),
);
export const VisibilityColumn = Schema.Literals(VISIBILITIES);

export const IdRow = Schema.Struct({ id: Schema.String });
export const Sha256Row = Schema.Struct({ sha256: Schema.String });
export const CountRow = Schema.Struct({ count: Schema.Int });
export const KeyRow = Schema.Struct({ key: Schema.String });
