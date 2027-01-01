import { History, Lock, type LucideIcon, MessagesSquare } from "lucide-react";
import type { ReactNode } from "react";
import { DASHBOARD, HOME, PRIVACY } from "../addresses.ts";
import { Logo, ThemeButton } from "../components/brand.tsx";
import { ButtonAnchor } from "../components/button-link.tsx";
import { CopyButton } from "../components/copy-button.tsx";
import { Sample } from "../components/sample.tsx";

const REPOSITORY = "https://github.com/EricTsai83/keepstuff";
const SETUP_GUIDE = `${REPOSITORY}/blob/main/docs/operations.md`;
const TRY_IT = `git clone ${REPOSITORY}.git
cd keepstuff
pnpm install
pnpm dev`;

/** Room at the sides, the same for everything below the menu bar. */
const SIDES = "px-5 two:px-8 xl:px-[4.6vw]";
/** Like the list and the selected item in the dashboard. */
const SPLIT = "lg:grid lg:grid-cols-[minmax(0,45fr)_minmax(0,55fr)]";
const LARGE = "h-10 px-4 text-[0.9375rem]";
const QUIET = "text-muted-foreground hover:bg-hover max-two:hidden";

/** Looks like the dashboard, which it leads to: the same bar, lines, buttons and themes. */
export function Home({ canTry }: { canTry: boolean }) {
  return (
    <>
      <header className="flex min-h-14 flex-wrap items-center gap-2 border-b px-3 py-1.5 two:px-5">
        <a href={HOME}>
          <Logo />
        </a>
        <nav aria-label="Main" className="mr-auto flex gap-0.5 two:ml-3">
          <ButtonAnchor variant="ghost" size="sm" href="/explore/" className={QUIET}>
            Explore
          </ButtonAnchor>
          <ButtonAnchor variant="ghost" size="sm" href={REPOSITORY} className={QUIET}>
            GitHub
          </ButtonAnchor>
        </nav>
        <ThemeButton />
        <ButtonAnchor variant="outline" href={DASHBOARD}>
          Sign in
        </ButtonAnchor>
      </header>

      <main>
        <div className={`${SPLIT} lg:min-h-[clamp(34rem,71svh,43rem)]`}>
          <div
            className={`${SIDES} flex flex-col justify-center pt-10 pb-8 two:py-14 lg:border-r lg:py-10`}
          >
            <h1 className="text-[min(10.8vw,3.75rem)] leading-[1.04] font-semibold tracking-[-0.055em] lg:text-[clamp(2.75rem,4.45vw,4.25rem)]">
              Good AI answers <br />
              deserve{" "}
              {/* biome-ignore lint/a11y/noAmbiguousAnchorText: the title is about a link, so it has one. */}
              <a
                href="/explore/"
                title="Explore pages"
                className="text-brand underline decoration-[0.05em] underline-offset-[0.11em]"
              >
                a link.
              </a>
            </h1>
            <p className="mt-4.5 max-w-108 text-base text-pretty text-muted-foreground two:mt-6 two:text-[1.0625rem] two:leading-[1.625rem]">
              An open-source alternative to Claude Artifacts. Keep the pages you make with Claude
              Code, Codex or another agent, and share one link that always opens the latest version.
            </p>
            <div className="mt-5.5 flex flex-wrap gap-2 two:mt-7">
              {canTry && (
                <ButtonAnchor href="/sign-in" className={LARGE}>
                  Try it for a day
                </ButtonAnchor>
              )}
              <ButtonAnchor variant={canTry ? "outline" : "default"} href="#host" className={LARGE}>
                Host your own
              </ButtonAnchor>
              {/* With a trial, the menu bar and the title are enough to get there. */}
              {!canTry && (
                <ButtonAnchor variant="outline" href="/explore/" className={LARGE}>
                  Explore pages
                </ButtonAnchor>
              )}
            </div>
            <p className="mt-4 text-[0.8125rem] text-muted-foreground">
              {canTry
                ? "Pages from a trial stay private. To share, host your own: it’s open source."
                : "Open source · Runs on your own Cloudflare account"}
            </p>
          </div>
          <div
            className={`${SIDES} flex items-center py-7 lg:justify-center max-lg:border-t two:py-12 lg:py-10`}
          >
            <Sample />
          </div>
        </div>

        <ul className="border-t max-lg:divide-y lg:grid lg:grid-cols-3 lg:divide-x">
          <Fact icon={Lock} title="Private by default">
            Only you can see a new page. Share it by link or make it public, and stop whenever you
            like.
          </Fact>
          <Fact icon={MessagesSquare} title="Pick up where you left off">
            Say “keep this in KeepStuff” in any conversation. Start a new one next month, and ask
            your agent to update the page.
          </Fact>
          <Fact icon={History} title="Link to a fixed version">
            Cite or embed the exact version you saw. Later changes leave it as it is.
          </Fact>
        </ul>

        <Part
          id="host"
          title="Host your own."
          text={
            <>
              <p>
                Your pages, your database, your domain. KeepStuff costs nothing under the MIT
                license. Cloudflare’s paid Workers plan starts at US$5 a month, and the first 10 GB
                of files are free.
              </p>
              <p>You can always leave: one command exports everything as plain files.</p>
              <div className="flex flex-wrap gap-2 pt-2">
                <ButtonAnchor href={REPOSITORY} className={LARGE}>
                  View on GitHub
                </ButtonAnchor>
                <ButtonAnchor
                  variant="outline"
                  href={SETUP_GUIDE}
                  className={`${LARGE} text-foreground`}
                >
                  Setup guide (in Chinese)
                </ButtonAnchor>
              </div>
            </>
          }
        >
          <div className={`${SIDES} py-10 two:py-14`}>
            <div className="overflow-hidden rounded-xl border border-field">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b py-2.5 pr-2.5 pl-4 two:pl-4.5">
                <h3 className="text-base font-semibold tracking-[-0.022em]">
                  Try it on your computer first
                </h3>
                <CopyButton text={TRY_IT} label="Copy" className="noscript:hidden" />
              </div>
              <pre className="bg-muted/60 px-4 py-4 font-mono text-[0.8125rem] leading-6 break-all whitespace-pre-wrap two:px-4.5">
                <code>{TRY_IT}</code>
              </pre>
              <p className="fact border-t px-4 py-3 text-muted-foreground two:px-4.5">
                Needs Node.js 22.19 or later and pnpm. No Cloudflare account.
              </p>
            </div>
          </div>
        </Part>
      </main>

      <footer className={`${SIDES} border-t py-6`}>
        <a href={PRIVACY} className="text-muted-foreground underline underline-offset-3">
          Privacy
        </a>
      </footer>
    </>
  );
}

type PartProps = { id: string; title: string; text: ReactNode; children: ReactNode };

const Part = ({ id, title, text, children }: PartProps) => (
  <section id={id} className={`${SPLIT} border-t`}>
    <div className={`${SIDES} pt-10 two:pt-14 lg:border-r lg:pb-14`}>
      <h2 className="text-3xl leading-[1.1] font-semibold tracking-[-0.04em] two:text-4xl two:leading-[1.1]">
        {title}
      </h2>
      <div className="mt-4 max-w-120 space-y-3 text-base text-pretty text-muted-foreground">
        {text}
      </div>
    </div>
    {children}
  </section>
);

type FactProps = { icon: LucideIcon; title: string; children: ReactNode };

const Fact = ({ icon: Icon, title, children }: FactProps) => (
  <li className={`${SIDES} py-6 lg:py-8`}>
    <h2 className="flex items-center gap-2.5 text-[1.0625rem] leading-7 font-semibold tracking-[-0.022em]">
      <Icon className="size-4.5 shrink-0" aria-hidden="true" />
      {title}
    </h2>
    <p className="mt-1.5 max-w-[26rem] text-[0.9375rem] leading-6 text-pretty text-muted-foreground">
      {children}
    </p>
  </li>
);
