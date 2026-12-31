/**
 * Makes texts equal that differ only by letter case, in every alphabet. One direction alone is not
 * enough: "ς" and "σ" share a capital letter, and so do "ſ" and "s". It is for comparing only,
 * because the length can change: "ß" becomes "SS".
 */
export const foldCase = (text: string) => text.toLowerCase().toUpperCase();
