// Runs before the first paint, so that a chosen theme never flashes. See theme.ts of the website.
{
  const system = matchMedia("(prefers-color-scheme: dark)");
  const apply = () => {
    let theme = null;
    try {
      theme = localStorage.getItem("keepstuff-theme");
    } catch {
      // Storage is blocked, for example inside another site's frame: follow the system.
    }
    if (theme !== "light" && theme !== "dark") theme = system.matches ? "dark" : "light";
    document.documentElement.dataset.theme = theme;
  };
  apply();
  system.addEventListener("change", apply);
  addEventListener("storage", apply);
  addEventListener("pageshow", apply);
}

// Puts the page behind a share link in its place, and leads it to the part that the address names,
// which only the browser knows. It must not happen later: a page may look for that part just once,
// when it starts. Loading it again would throw away what somebody has typed by then, and in Safari
// may need another press on "back". Nor may it wait for the styles, as the scripts of the page do.
//
// It is in here because this file is there first. One of its own could get stuck and hold up the
// page, and with `async` Safari may let it wait for others. Without this file, share.tsx does it.
{
  const place = () => {
    // Complete, as something follows it.
    const template = document.querySelector("[data-work] > template:not(:last-child)");
    if (!(template instanceof HTMLTemplateElement)) return;
    watch.disconnect();
    const work = template.content.firstElementChild;
    if (!(work instanceof HTMLIFrameElement)) return;
    work.src += location.hash;
    template.replaceWith(work);
  };
  const watch = new MutationObserver(place);
  watch.observe(document, { childList: true, subtree: true });
  document.addEventListener("DOMContentLoaded", () => watch.disconnect());
}
