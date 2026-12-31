import { LIMITS, MEMBER, TRIAL } from "@keepstuff/core";
import * as Context from "effect/Context";

/** What a workspace may hold. Null stands for no limit. */
export type Terms = {
  /**
   * The workspace of a guest, or null for the owner. Nothing of a guest is kept for a rescue: there
   * is no journal, and what is deleted is gone at once.
   */
  readonly guest: string | null;
  /** Whether the limits are those of a trial, so that whoever meets one is told. */
  readonly isTrial: boolean;
  /** Whom a message is about that says what there is too much of. */
  readonly holder: string;
  readonly pages: number | null;
  readonly versions: number | null;
  readonly tokens: number | null;
  readonly filesPerVersion: number;
  readonly fileBytes: number;
  readonly versionBytes: number;
};

const OWNER_TERMS: Terms = {
  guest: null,
  isTrial: false,
  holder: "This account",
  pages: null,
  versions: null,
  tokens: null,
  filesPerVersion: LIMITS.filesPerVersion,
  fileBytes: LIMITS.fileBytes,
  versionBytes: LIMITS.versionBytes,
};

const TRIAL_TERMS = {
  isTrial: true,
  holder: "A trial",
  pages: TRIAL.pages,
  versions: TRIAL.versions,
  tokens: TRIAL.tokens,
  filesPerVersion: TRIAL.filesPerVersion,
  fileBytes: TRIAL.versionBytes,
  versionBytes: TRIAL.versionBytes,
};

const MEMBER_TERMS = {
  pages: MEMBER.pages,
  versions: MEMBER.versions,
  tokens: MEMBER.tokens,
  filesPerVersion: MEMBER.filesPerVersion,
  versionBytes: MEMBER.versionBytes,
};

/** Those of the owner, unless `asGuest` says otherwise. */
export const CurrentTerms = Context.Reference<Terms>("keepstuff/Terms", {
  defaultValue: () => OWNER_TERMS,
});

/** Somebody else than the owner. A trial ends, and for a member `endsAt` is null. */
export type Guest = { readonly id: string; readonly endsAt: string | null };

export const termsOf = ({ id, endsAt }: Guest): Terms => ({
  ...OWNER_TERMS,
  ...(endsAt === null ? MEMBER_TERMS : TRIAL_TERMS),
  guest: id,
});
