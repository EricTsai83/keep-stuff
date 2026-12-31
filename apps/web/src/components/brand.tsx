import logoDark from "@keepstuff/theme/logo-dark.svg";
import logoLight from "@keepstuff/theme/logo-light.svg";
import { Monitor, Moon, Sun } from "lucide-react";
import { setTheme, useNextTheme } from "../theme.ts";
import { Button } from "./ui/button.tsx";

const LOGOS = { light: logoLight, dark: logoDark };

/**
 * Narrow screens only have room for the symbol, which is the left end of the logo. The server does
 * not know the theme, so both are in the page, and the styles show one of them.
 */
export function Logo({ short = false }: { short?: boolean }) {
  return (
    <span
      className={
        short
          ? "block w-6 shrink-0 overflow-hidden two:w-28"
          : "block w-28 shrink-0 overflow-hidden max-[18rem]:w-6"
      }
    >
      {(["light", "dark"] as const).map((theme) => (
        <img
          key={theme}
          data-logo={theme}
          src={LOGOS[theme]}
          alt="KeepStuff"
          className="h-[1.625rem] w-28 max-w-none"
        />
      ))}
    </span>
  );
}

/**
 * Follows the system until it is used for the first time. Without scripts it could do nothing. Its
 * hint is the browser's own, because ours would be a third of what a reader has to load.
 */
export function ThemeButton() {
  const next = useNextTheme();
  const label = `Switch to ${next} mode`;
  return (
    <Button
      variant="ghost"
      size="icon"
      title={label}
      aria-label={label}
      onClick={() => setTheme(next)}
      className="noscript:hidden"
    >
      {/* What it is now. The server does not know it, so the styles show one of them. */}
      <Monitor className="in-data-theme:hidden" />
      <Sun className="hidden in-data-[theme=light]:block" />
      <Moon className="hidden in-data-[theme=dark]:block" />
    </Button>
  );
}
