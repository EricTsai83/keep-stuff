import { VISIBILITIES } from "@keepstuff/core";
import * as Schema from "effect/Schema";

/** What the schemas of several rows have in common. D1 has no booleans, and keeps lists as JSON. */

export const TextOrNull = Schema.NullOr(Schema.String);
export const Flag = Schema.BooleanFromBit;
export const JsonTexts = Schema.fromJsonString(Schema.mutable(Schema.Array(Schema.String)));
export const VisibilityColumn = Schema.Literals(VISIBILITIES);

export const IdRow = Schema.Struct({ id: Schema.String });
export const Sha256Row = Schema.Struct({ sha256: Schema.String });
export const CountRow = Schema.Struct({ count: Schema.Int });
export const KeyRow = Schema.Struct({ key: Schema.String });
