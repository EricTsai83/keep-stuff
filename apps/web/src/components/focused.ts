import { type FocusEvent, type RefObject, useCallback, useEffect, useMemo, useRef } from "react";

/**
 * What has the focus in a box, also right after it was removed: the browser then only says that
 * nothing has it. Nothing, once the focus went somewhere else.
 */
export function useFocused(box: RefObject<HTMLElement | null>) {
  const last = useRef<HTMLElement>(null);
  // The server sent the page already, and React does not say what got the focus before it started.
  useEffect(() => {
    const now = document.activeElement;
    if (now instanceof HTMLElement && box.current?.contains(now)) last.current = now;
  }, [box]);
  const focused = useCallback(() => {
    const element = last.current;
    // Asked once is enough, as the focus is then given to something else.
    if (!element?.isConnected) last.current = null;
    const now = document.activeElement;
    return now === element || !now || now === document.body ? element : null;
  }, []);
  const watching = useMemo(
    () => ({
      // Menus and dialogs lie outside of the box, and give the focus back on their own.
      onFocus: ({ target }: FocusEvent<HTMLElement>) => {
        last.current = box.current?.contains(target) ? target : null;
      },
      // Not when only the window lost it. React does not say so for what it removes.
      onBlur: ({ target }: FocusEvent<HTMLElement>) => {
        if (document.activeElement !== target) last.current = null;
      },
    }),
    [box],
  );
  return [focused, watching] as const;
}
