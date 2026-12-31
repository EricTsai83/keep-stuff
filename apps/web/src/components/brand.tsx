import logoDark from "@keepstuff/theme/logo-dark.svg";
import logoLight from "@keepstuff/theme/logo-light.svg";
import { Moon, Sun } from "lucide-react";
import { setTheme, useTheme } from "../theme.ts";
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

/** The symbol alone, next to words that say what it stands for. */
export const LogoSymbol = () =>
  (["light", "dark"] as const).map((theme) => (
    <img
      key={theme}
      data-logo={theme}
      src={LOGOS[theme]}
      alt=""
      className="size-4 shrink-0 object-cover object-left"
    />
  ));

/**
 * Follows the system until it is used for the first time. Without scripts it could do nothing. Its
 * hint is the browser's own, because ours would be a third of what a reader has to load.
 */
export function ThemeButton() {
  const next = useTheme() === "dark" ? "light" : "dark";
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
      <Sun className="dark:hidden" />
      <Moon className="hidden dark:block" />
    </Button>
  );
}
