import { Link, Navigate, Outlet } from "@tanstack/react-router";
import { type ReactNode, useEffect } from "react";
import { Attention } from "../components/header.tsx";
import { isOwnerBrowser } from "../components/public-frame.tsx";
import { Shell } from "../components/shell.tsx";
import { useMaintenance, useSession } from "../queries.ts";
import { Rebuild } from "./settings/rebuild.tsx";
import { SignedIn } from "./settings/signed-in.tsx";
import { System } from "./settings/system.tsx";
import { Tokens } from "./settings/tokens.tsx";
import { Trials } from "./settings/trials.tsx";

/** Until the answer is there, what this browser remembers, so that the tabs push nothing down. */
function useIsOwner() {
  const { data, isError } = useSession();
  return data ? !data.guest : isError || isOwnerBrowser();
}

/** What is around both tabs. Only the owner has a second one, so nobody else sees any. */
export function Settings() {
  const isOwner = useIsOwner();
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
          {isOwner && (
            <nav aria-label="Settings" className="-mt-4 flex gap-6 border-b">
              <Tab to="/settings">Personal</Tab>
              <Tab to="/settings/admin">
                Admin
                <Attention />
              </Tab>
            </nav>
          )}
          <Outlet />
        </div>
      </main>
    </Shell>
  );
}

function Tab({ to, children }: { to: "/settings" | "/settings/admin"; children: ReactNode }) {
  return (
    <Link
      to={to}
      activeOptions={{ exact: true }}
      className="-mb-px flex items-center gap-2 border-b-2 border-transparent py-2.5 font-medium text-muted-foreground hover:text-foreground aria-[current]:border-foreground aria-[current]:text-foreground"
    >
      {children}
    </Link>
  );
}

/** What everybody has for themselves. */
export function Personal() {
  return (
    <>
      <Tokens />
      <SignedIn />
    </>
  );
}

/** What the owner alone has, for the whole site. */
export function Admin() {
  const maintenance = useMaintenance();
  const { isPending } = useSession();
  const isOwner = useIsOwner();
  if (!isOwner) return isPending ? null : <Navigate to="/settings" replace />;
  return (
    <>
      <p className="-mt-4 text-muted-foreground">Only you, the owner, can see and change this.</p>
      {maintenance && <Rebuild />}
      <System />
      {/* The list of people can arrive later and grow while the settings are in use. */}
      <Trials />
    </>
  );
}
