/** The button to return to. A menu is gone by then, but the button that opened it is not. */
export function opener() {
  const active = document.activeElement as HTMLElement | null;
  const popup = active?.closest("[role=menu]")?.getAttribute("aria-labelledby");
  return popup ? document.getElementById(popup) : active;
}
