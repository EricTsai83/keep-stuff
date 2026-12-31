import { MEMBER } from "@keepstuff/core";
import { LogOut } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { HOME } from "../../addresses.ts";
import { signOut } from "../../api.ts";
import { Button } from "../../components/ui/button.tsx";
import { useSession } from "../../queries.ts";
import { inline } from "../../time.ts";
import { Section } from "./section.tsx";

/**
 * Which account it is, and the way out. Cloudflare Access has its own, so there is nothing to show
 * for it.
 */
export function SignedIn() {
  const { data } = useSession();
  const [busy, setBusy] = useState(false);
  if (data?.signIn !== "google") return null;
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
  };
  return (
    <Section
      title="Account"
      text={
        <>
          {data.email && <span className="block text-foreground">{data.email}</span>}
          Signed in with Google.{" "}
          {data.guest?.endsAt
            ? `Your trial ends ${inline(data.guest.endsAt)}.`
            : data.guest
              ? `The owner of this site gives you room for ${MEMBER.pages} pages and ${MEMBER.storedBytes / 1_000_000}\u00a0MB.`
              : "In this browser, that lasts for 30 days."}
        </>
      }
      action={
        <Button variant="outline" disabled={busy} onClick={leave}>
          <LogOut />
          {busy ? "Signing out…" : "Sign out"}
        </Button>
      }
    />
  );
}
