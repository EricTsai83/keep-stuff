import type { ComponentProps } from "react";
import g from "../google/g.webp";
import { Button } from "./ui/button.tsx";

type Props = Omit<ComponentProps<typeof Button>, "children"> & {
  /** On the way there. It says so, and does nothing more. */
  busy: boolean;
};

/**
 * What it says and how it looks follows Google's rules, in both themes: its own colours for the G, on
 * white, and its own typeface. The font only has the letters of these two texts.
 * https://developers.google.com/identity/branding-guidelines
 */
export const GoogleButton = ({ busy, ...props }: Props) => (
  <Button
    disabled={busy}
    // Whoever uses the keyboard keeps their place if it fails.
    focusableWhenDisabled
    className="h-12 w-full min-w-65 gap-3 rounded-[0.625rem] border-[#747775] bg-white pr-5 pl-4 font-[Google_Sans,var(--sans)] text-base text-[#1f1f1f] hover:bg-[#f2f2f2] aria-disabled:cursor-progress aria-disabled:hover:bg-white two:w-auto"
    {...props}
  >
    <img src={g} alt="" width={22} height={22} />
    {busy ? "Opening Google…" : "Continue with Google"}
  </Button>
);
