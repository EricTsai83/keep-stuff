/**
 * The address of a page that is shown next to other things, and cannot take the focus from them. See
 * calm.ts.
 */
export const calmly = (url: string) => {
  const { origin, pathname } = new URL(url);
  return `${origin}/calm${pathname}`;
};

/**
 * Nobody outside can tell a page from the answer that a draft was replaced, so that answer says so
 * itself. See replaced.js.
 */
export function onReplaced(frame: HTMLIFrameElement, act: () => void) {
  const listen = ({ source, data }: MessageEvent) => {
    if (source === frame.contentWindow && data === "keepstuff:replaced") act();
  };
  addEventListener("message", listen);
  return () => removeEventListener("message", listen);
}
