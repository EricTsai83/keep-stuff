/** Text for the inside of a quoted attribute, where markup is written as a text itself. */
export const inAttribute = (text: string) =>
  text.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;");
