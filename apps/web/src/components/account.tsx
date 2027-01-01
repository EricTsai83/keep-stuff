import { MEMBER, type OwnerSession } from "@keepstuff/core";
import { LogOut } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { HOME, PRIVACY } from "../addresses.ts";
import { signOut, stayedSignedOut } from "../api.ts";
import { useSession } from "../queries.ts";
import { inline } from "../time.ts";
import { Hint } from "./hint.tsx";
import { Button } from "./ui/button.tsx";
import { Popover, PopoverContent, PopoverTitle, PopoverTrigger } from "./ui/popover.tsx";

/** Their picture at Google, over the first letter of their name in case it does not load. */
function Face({ name, email, picture }: OwnerSession) {
  const [broken, setBroken] = useState<string>();
  const [letter = ""] = name || email || "";
  return (
    <span className="relative flex size-7 items-center justify-center overflow-hidden rounded-full bg-accent text-[0.8125rem] text-foreground">
      {letter.toUpperCase()}
      {picture && picture !== broken && (
        <img
          src={picture}
          alt=""
          className="absolute inset-0 size-full object-cover"
          onError={() => setBroken(picture)}
        />
      )}
    </span>
  );
}

const roomOf = ({ guest }: OwnerSession) =>
  guest?.endsAt
    ? `Your trial ends ${inline(guest.endsAt)}.`
    : guest
      ? `The owner of this site gives you room for ${MEMBER.pages} pages and ${MEMBER.storedBytes / 1_000_000}\u00a0MB.`
      : "In this browser, that lasts for 30 days.";

/**
 * Which account it is, and the way out. Cloudflare Access has its own, so there is nothing to show
 * for it.
 */
export function Account() {
  const { data, isPending } = useSession();
  const [busy, setBusy] = useState(false);
  // Nearly everybody has one, and nothing should move when it comes.
  if (isPending) return <span className="size-8 shrink-0 max-two:size-10 pointer-coarse:size-10" />;
  if (data?.signIn !== "google") return null;
  const { name, email } = data;
  const leave = async () => {
    setBusy(true);
    try {
      await signOut();
    } catch (error) {
      setBusy(false);
      toast.error((error as Error).message);
      return;
    }
    try {
      localStorage.removeItem("keepstuff-owner");
    } catch {
      // Storage is blocked, so there was no mark. See app.tsx.
    }
    location.assign(HOME);
    // While a rebuild runs, the browser asks first, and they may stay. Not right away, or everybody
    // who signs out would read for a moment that their sign-in has expired.
    setTimeout(stayedSignedOut, 1000);
  };
  return (
    <Popover>
      <Hint label="Account">
        <PopoverTrigger
          render={
            <Button variant="ghost" size="icon" aria-label="Account" className="rounded-full" />
          }
        >
          <Face {...data} />
        </PopoverTrigger>
      </Hint>
      <PopoverContent className="w-72">
        <div className="px-3 pt-2 pb-3">
          <PopoverTitle className="break-words">{name || email || "Account"}</PopoverTitle>
          {name && email && <p className="break-words text-muted-foreground">{email}</p>}
          <p className="mt-2 text-muted-foreground">
            Signed in with Google. {roomOf(data)}{" "}
            {/* The home page has the link as well, but leads whoever is signed in on to the library. */}
            <a href={PRIVACY} className="underline underline-offset-3">
              What is stored about you
            </a>
          </p>
        </div>
        <div className="border-t pt-1">
          <Button
            variant="ghost"
            disabled={busy}
            onClick={leave}
            className="w-full justify-start px-3"
          >
            <LogOut />
            {busy ? "Signing out…" : "Sign out"}
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  );
}
