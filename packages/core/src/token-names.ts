/** Characters without a shape, and the empty Braille pattern. */
const INVISIBLE = /[\p{Cf}\p{Cc}\p{Default_Ignorable_Code_Point}\u2800]/gu;

export const TOKEN_NAME_TAKEN = "Another token has this name";

/**
 * The same for two names that nobody could tell apart, and empty if there is nothing to see. A
 * token is revoked by its name, so two that look alike would invite revoking the wrong one.
 */
export const tokenNameKey = (name: string): string =>
  name
    .normalize("NFKC")
    .replace(INVISIBLE, (character) => (/\s/.test(character) ? " " : ""))
    // An accent needs a letter to sit on.
    .replace(/^\s*\p{M}+/u, "")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
