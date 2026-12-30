/** What was copied last, so that no button says "Copied" about something else. */
let last = "";
const listeners = new Set<() => void>();

export const wasCopied = (text: string) => last === text;
export const onCopy = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

/** Fails where the browser refuses, as it does inside another site's frame. */
export async function copyText(text: string) {
  if (!navigator.clipboard) throw new Error("No clipboard");
  await navigator.clipboard.writeText(text);
  last = text;
  for (const listener of listeners) listener();
}
