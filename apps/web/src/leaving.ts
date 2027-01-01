/** Longer than it takes to get to another page. */
const STAYED_MS = 30_000;

/**
 * Loads a part of the page. When somebody leaves while that goes on, Safari breaks it off as if the
 * file were missing. The router would then load the same page again, and the link that was pressed
 * would do nothing. So that is only reported if the page stays after all, as with a download, or if
 * somebody comes back to it.
 */
export async function unlessLeaving<Part>(load: () => Promise<Part>): Promise<Part> {
  // On the server nobody leaves.
  if (typeof window === "undefined") return load();
  let leaving = false;
  const leave = () => {
    leaving = true;
  };
  window.addEventListener("beforeunload", leave);
  try {
    return await load();
  } catch (error) {
    if (leaving) await stayed();
    throw error;
  } finally {
    window.removeEventListener("beforeunload", leave);
  }
}

const stayed = () =>
  new Promise<void>((resolve) => {
    let timer = setTimeout(resolve, STAYED_MS);
    // Another link may be pressed while the first one is still on its way.
    window.addEventListener("beforeunload", () => {
      clearTimeout(timer);
      timer = setTimeout(resolve, STAYED_MS);
    });
    window.addEventListener("pageshow", ({ persisted }) => {
      if (persisted) resolve();
    });
  });
