import { Link, Navigate, Outlet } from "@tanstack/react-router";
import { type ReactNode, useEffect, useLayoutEffect } from "react";
import { ApiError } from "../api.ts";
import { Failure } from "../components/failure.tsx";
import { Attention } from "../components/header.tsx";
import { useSignedOut } from "../components/health.tsx";
import { Line } from "../components/placeholder.tsx";
import { isOwnerBrowser } from "../components/public-frame.tsx";
import { Shell } from "../components/shell.tsx";
import { useMaintenance, useSession } from "../queries.ts";
import { Rebuild } from "./settings/rebuild.tsx";
import { SignedIn } from "./settings/signed-in.tsx";
import { System } from "./settings/system.tsx";
import { Tokens } from "./settings/tokens.tsx";
import { Trials } from "./settings/trials.tsx";

/** Both tabs scroll in the same box, and each starts at its top. */
function useStartAtTop() {
  useLayoutEffect(() => {
    for (const box of document.querySelectorAll("[data-scroll]")) box.scrollTop = 0;
  }, []);
}

/**
 * What is around both tabs. Only the owner has a second one, so nobody else sees any, and neither
 * does anybody of whom it is not known yet.
 */
export function Settings() {
  const { data: session, isPending } = useSession();
  const signedOut = useSignedOut();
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
          {/* Where there will most likely be tabs, they push nothing down. */}
          {isPending && isOwnerBrowser() && <div className="-mt-4 h-10.5" />}
          {session && !session.guest && !signedOut && (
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
  useStartAtTop();
  return (
    <>
      <Tokens />
      <SignedIn />
    </>
  );
}

/** What the owner alone has, for the whole site. */
export function Admin() {
  useStartAtTop();
  const maintenance = useMaintenance();
  const { data: session, error, refetch } = useSession();
  // What was loaded before is still there then, also the addresses of other people.
  const problem = useSignedOut() ? new ApiError("UNAUTHORIZED") : session ? null : error;
  if (problem || !session) {
    return problem ? (
      <div className="rounded-lg border">
        <Failure error={problem} retry={() => refetch()} />
      </div>
    ) : (
      <div role="status" aria-label="Loading">
        <Line className="w-72 max-w-full" />
      </div>
    );
  }
  if (session.guest) return <Navigate to="/settings" replace />;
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
