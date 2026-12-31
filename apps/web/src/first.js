{
  const apply = () => {
    let theme = null;
    try {
      theme = localStorage.getItem("keepstuff-theme");
    } catch {
      return;
    }
    const { dataset } = document.documentElement;
    if (theme === "light" || theme === "dark") dataset.theme = theme;
    else delete dataset.theme;
  };
  apply();
  addEventListener("storage", apply);
  addEventListener("pageshow", apply);
}
{
  const place = () => {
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
