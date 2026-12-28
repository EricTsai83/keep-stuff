import { D1Client } from "@effect/sql-d1/D1Client";
import * as Effect from "effect/Effect";

/** SQL with numbered parameters, followed by their values. */
export type Statement = readonly [sql: string, ...values: unknown[]];

export const all = <Row extends object>(...[sql, ...values]: Statement) =>
  Effect.flatMap(D1Client, (client) => client.unsafe<Row>(sql, values));

export const first = <Row extends object>(...statement: Statement) =>
  Effect.map(all<Row>(...statement), (rows) => rows[0] ?? null);

/** Runs a write and returns how many rows it changed. */
export const run = (...[sql, ...values]: Statement) =>
  Effect.flatMap(D1Client, (client) => client.unsafe(sql, values).raw).pipe(
    Effect.map((result) => (result as D1Result).meta.changes),
  );

/** Runs all statements in one transaction and returns the rows of each. */
export const batch = <Row extends object = object>(statements: readonly Statement[]) =>
  Effect.flatMap(D1Client, (client) =>
    client.batch(statements.map(([sql, ...values]) => client.unsafe<Row>(sql, values))),
  );
