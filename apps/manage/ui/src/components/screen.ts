/** One column: an item covers the list. The same width as `two:` in the styles, which grows with the
 * size of text that is set in the browser. */
export const NARROW = matchMedia("(width < 43.75rem)");

/** Hardly any room, as `tight:` in the styles. */
export const TIGHT = matchMedia("(width < 18rem) or (height < 24rem)");
