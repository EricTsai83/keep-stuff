import { useEffect } from "react";
import { Shell } from "../components/shell.tsx";
import { useMaintenance, useSession } from "../queries.ts";
import { Rebuild } from "./settings/rebuild.tsx";
import { SignedIn } from "./settings/signed-in.tsx";
import { System } from "./settings/system.tsx";
import { Tokens } from "./settings/tokens.tsx";
import { Trials } from "./settings/trials.tsx";

export function Settings() {
  const maintenance = useMaintenance();
  const { data: session, isError } = useSession();
  const isOwner = session ? !session.guest : isError;
  useEffect(() => {
    document.title = "Settings · KeepStuff";
  }, []);
  return (
    <Shell>
      <main
        data-part="page"
        data-scroll
        data-fades=""
        className="min-h-0 flex-1 overflow-auto small:flex-none small:overflow-visible"
      >
        <div className="mx-auto flex max-w-3xl flex-col gap-10 px-5 pt-8 pb-20 two:px-8 two:pt-10">
          <h1 className="title-page">Settings</h1>
          <Tokens />
          {maintenance && <Rebuild />}
          {isOwner && <System />}
          <SignedIn />
          {/* The list of people can arrive later and grow while the settings are in use. */}
          {isOwner && <Trials />}
        </div>
      </main>
    </Shell>
  );
}
