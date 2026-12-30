// Runs before the first paint, so that a chosen theme never flashes. The management UI starts with
// it as well, and keeps the choice under the same name. See theme.ts there.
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
