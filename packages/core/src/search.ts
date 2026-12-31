/**
 * Every word has to appear somewhere, in any order. The API and the website both ask this, so that
 * they find the same. SQLite could not: it only knows the lower case of the letters A to Z.
 */
export function hasWords(texts: readonly string[], query: string): boolean {
  const text = texts.join(" ").toLowerCase();
  return query
    .toLowerCase()
    .split(/\s+/)
    .every((word) => text.includes(word));
}
