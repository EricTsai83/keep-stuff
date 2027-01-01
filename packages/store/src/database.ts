import { D1Client } from "@effect/sql-d1/D1Client";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Statement from "effect/sql/Statement";

/** A statement or a part of one, together with its values. */
export type Sql = Statement.Fragment;

/**
 * Writes SQL. Other SQL becomes a part of it, and every other value a parameter. So nothing that comes
 * from outside can ever be taken for SQL. A statement only runs once it is given to the functions
 * below, and until then it can be passed around, and combined with others.
 */
export const sql = (
  text: TemplateStringsArray,
  ...values: readonly (Sql | string | number | null)[]
): Sql =>
  Statement.fragment(
    text.flatMap((part, i) => {
      const value = values[i];
      if (value === undefined) return [Statement.literal(part)];
      const segments = Statement.isFragment(value) ? value.segments : [Statement.parameter(value)];
      return [Statement.literal(part), ...segments];
    }),
  );

/** Takes a text for SQL. Only for names and constants from this code. */
export const raw = (text: string): Sql => Statement.fragment([Statement.literal(text)]);
/** The same for a constant that SQL compares something with. */
export const quoted = (constant: string): Sql => raw(`'${constant}'`);

export const join = (parts: readonly Sql[], separator: string): Sql =>
  Statement.join(separator, false)(parts);

/** A list to look something up in. It is one parameter, because D1 allows 100 of them per query. */
export const listOf = (values: readonly string[]) =>
  sql`(SELECT value FROM json_each(${JSON.stringify(values)}))`;

/** What a row looks like. Whatever differs from it is a mistake in KeepStuff, and fails. */
type RowSchema<Row> = Schema.ConstraintDecoder<Row>;

export const decodeAll = <Row>(row: RowSchema<Row>, rows: readonly unknown[] = []) =>
  Schema.decodeUnknownEffect(Schema.Array(row))(rows);

export const decodeFirst = <Row>(row: RowSchema<Row>, rows: readonly unknown[] = []) =>
  Effect.map(decodeAll(row, rows.slice(0, 1)), ([found]) => found ?? null);

const rowsOf = (statement: Sql) => Effect.flatMap(D1Client, (client) => client`${statement}`);

export const all = <Row>(row: RowSchema<Row>, statement: Sql) =>
  Effect.flatMap(rowsOf(statement), (rows) => decodeAll(row, rows));

export const first = <Row>(row: RowSchema<Row>, statement: Sql) =>
  Effect.flatMap(rowsOf(statement), (rows) => decodeFirst(row, rows));

/** Tells whether there is any row, whatever is in it. */
export const exists = (statement: Sql) => Effect.map(rowsOf(statement), (rows) => rows.length > 0);

/** Runs a write and returns how many rows it changed. */
export const run = (statement: Sql) =>
  Effect.flatMap(D1Client, (client) => client`${statement}`.raw).pipe(
    Effect.map((result) => (result as D1Result).meta.changes),
  );

/** Runs all statements in one transaction and returns the rows of each, for `decodeAll`. */
export const batch = (statements: readonly Sql[]) =>
  Effect.flatMap(D1Client, (client) =>
    client.batch(statements.map((statement) => client`${statement}`)),
  ).pipe(Effect.map((results): readonly (readonly unknown[])[] => results));
