import type * as Schema from "effect/Schema";
import * as SchemaIssue from "effect/SchemaIssue";
import { InvalidInput } from "./errors.ts";

const format = SchemaIssue.makeFormatterStandardSchemaV1();

/** Says what is wrong with an input, and where. */
export function toInvalidInput({ issue }: Schema.SchemaError): InvalidInput {
  const issues = format(closestTo(issue)).issues.map(({ path = [], message }) => ({
    path: path.map((part) => String(typeof part === "object" ? part.key : part)).join("."),
    message,
  }));
  const [first] = issues;
  const message = first ? [first.path, first.message].filter(Boolean).join(": ") : "Invalid input";
  return new InvalidInput({ message, details: { issues } });
}

/**
 * An input with alternatives reports what each of them misses. If only some lack a field, the
 * caller meant one of the others, and would be misled by hearing of that field.
 */
function closestTo(issue: SchemaIssue.Issue): SchemaIssue.Issue {
  if (issue._tag !== "AnyOf") return issue;
  const [meant, ...others] = issue.issues.filter((alternative) => !lacksField(alternative));
  return meant && others.length === 0 ? meant : issue;
}

const lacksField = (issue: SchemaIssue.Issue) =>
  issue._tag === "Composite" &&
  issue.issues.some((part) => part._tag === "Pointer" && part.issue._tag === "MissingKey");
