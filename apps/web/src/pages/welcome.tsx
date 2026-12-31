import type { ReactNode } from "react";
import { WELCOME } from "../addresses.ts";
import { Logo } from "../components/brand.tsx";
import { ButtonAnchor } from "../components/button-link.tsx";
import { CopyButton } from "../components/copy-button.tsx";
import { MANAGE, ManageLink } from "../components/public-frame.tsx";
import contrast from "../wall/contrast.webp";
import grid from "../wall/grid.webp";
import kana from "../wall/kana.webp";
import room from "../wall/room.webp";
import search from "../wall/search.webp";
import tcp from "../wall/tcp.webp";
import waterfall from "../wall/waterfall.webp";

const REPOSITORY = "https://github.com/EricTsai83/keepstuff";
const SETUP_GUIDE = `${REPOSITORY}/blob/main/docs/operations.md`;
const TRY_IT = `git clone ${REPOSITORY}.git
cd keepstuff
pnpm install
pnpm dev`;

/** By column. The same page never has itself as a neighbour. */
const WALL = [
  [room, grid, kana, tcp],
  [tcp, contrast, waterfall, room],
  [kana, search, grid, contrast],
  [waterfall, room, tcp, search],
];

const MARGIN = "mx-auto w-full max-w-[100rem] px-5 two:px-10 lg:px-14";
const LARGE = "h-12 rounded-[0.625rem] px-5 text-base";

/** Always dark, whatever the reader chose for the rest. See .wall in styles.css. */
export function Welcome() {
  return (
    <div data-theme="dark" data-always-dark className="bg-background text-foreground">
      <div className="relative isolate flex min-h-[min(100svh,50rem)] flex-col overflow-clip two:min-h-[clamp(40rem,100svh,60rem)]">
        <Wall />
        <header className={`${MARGIN} flex min-h-18 flex-wrap items-center gap-1 py-3 two:gap-2`}>
          <a href={WELCOME} className="mr-auto">
            <Logo />
          </a>
          <Quiet href="/explore/" className="max-two:hidden">
            Public pages
          </Quiet>
          <Quiet href={REPOSITORY} className="max-two:hidden">
            GitHub
          </Quiet>
          <ManageLink to={MANAGE} otherwise={<Quiet href="/sign-in">Sign in</Quiet>} />
        </header>
        <div className={`${MARGIN} mt-auto pt-[19rem] pb-9 two:pt-10 two:pb-16`}>
          <h1 className="text-[min(14.5vw,3.625rem)] leading-[0.95] font-semibold tracking-[-0.055em] max-w-[6.1em] two:text-[clamp(4rem,7.2vw,7.5rem)]">
            Create with AI. Keep <span className="whitespace-nowrap">what matters.</span>
          </h1>
          <p className="mt-5 max-w-[32rem] text-[1.0625rem] leading-[1.5] text-balance text-[#b4b8c0] two:mt-7 two:text-xl">
            Every tutorial, diagram and prototype your agent makes gets a page of its own. Share it,
            embed it, come back to it.
          </p>
          <div className="mt-6 flex flex-wrap gap-2.5 two:mt-8">
            <ButtonAnchor
              href="#host"
              className={`${LARGE} bg-foreground text-background hover:bg-white`}
            >
              Host your own
            </ButtonAnchor>
            <ButtonAnchor
              href="/explore/"
              className={`${LARGE} bg-white/12 text-foreground hover:bg-white/20`}
            >
              See public pages
            </ButtonAnchor>
          </div>
        </div>
      </div>

      <main className={`${MARGIN} pb-24 two:pb-32`}>
        <Part title="One sentence to your agent, and it’s on the wall.">
          <ol className="grid gap-x-14 gap-y-10 lg:grid-cols-3">
            <Step says="“Keep this in KeepStuff.”" title="Say it in any conversation">
              Claude Code, Codex, or any other agent that can run a command. It publishes the page
              for you, and only you can see it at first.
            </Step>
            <Step says="v1 → v2 → v3" title="One link, always the latest">
              Ask for a change next month, from any conversation. The link stays the same and shows
              the new version.
            </Step>
            <Step says="private → link → public" title="Shared when you say so">
              With whoever has the link, or with everyone. Stop sharing, and all links and embeds
              stop working right away.
            </Step>
          </ol>
        </Part>

        <Part title="What’s on it stays on it.">
          <dl className="grid gap-x-14 gap-y-10 two:grid-cols-2">
            <Fact title="Pages keep working">
              They bring everything along and load nothing from other sites, so nothing they depend
              on can disappear.
            </Fact>
            <Fact title="Versions never change">
              Cite or embed one, and it stays exactly as it was. Every version shows its date.
            </Fact>
            <Fact title="Pages are kept apart">
              Each runs in a sandbox on a separate host name. It can’t reach your account or your
              other pages.
            </Fact>
            <Fact title="You can always leave">
              Export everything as plain files with one command, and import it elsewhere.
            </Fact>
          </dl>
        </Part>

        <Part id="host" title="Put up a wall of your own.">
          <div className="grid items-start gap-x-14 gap-y-10 lg:grid-cols-2">
            <div className="max-w-[36rem] text-[1.0625rem] leading-7 text-pretty text-muted-foreground *:mb-4">
              <p>
                KeepStuff is open source under the MIT license, and runs on your own Cloudflare
                account. Your pages, your database, your domain.
              </p>
              <p>
                KeepStuff itself costs nothing. Cloudflare’s paid Workers plan starts at US$5 a
                month, and the first 10 GB of files are free. The AI is the agent that you already
                use.
              </p>
              <div className="flex flex-wrap gap-2.5 pt-3">
                <ButtonAnchor
                  href={REPOSITORY}
                  className={`${LARGE} bg-foreground text-background hover:bg-white`}
                >
                  View on GitHub
                </ButtonAnchor>
                <ButtonAnchor
                  href={SETUP_GUIDE}
                  className={`${LARGE} bg-white/12 text-foreground hover:bg-white/20`}
                >
                  Setup guide (in Chinese)
                </ButtonAnchor>
              </div>
            </div>
            <div className="min-w-0 rounded-2xl bg-muted p-5 two:p-7">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <h3 className="text-base font-medium tracking-[-0.02em] two:text-lg">
                  Try it on your computer first
                </h3>
                <CopyButton text={TRY_IT} label="Copy" className="noscript:hidden" />
              </div>
              <pre className="mt-4 overflow-x-auto font-mono text-sm leading-7 text-brand">
                <code>{TRY_IT}</code>
              </pre>
              <p className="mt-4 text-muted-foreground">
                Needs Node.js 22.18 or later and pnpm. No Cloudflare account.
              </p>
            </div>
          </div>
        </Part>
      </main>
    </div>
  );
}

/** Only to look at: what such pages can be, in pictures that are part of the website. */
const Wall = () => (
  <div className="wall" aria-hidden="true">
    <div>
      {WALL.map((column) => (
        <div key={column.join()}>
          {column.map((picture) => (
            <img key={picture} src={picture} alt="" width={960} height={707} decoding="async" />
          ))}
        </div>
      ))}
    </div>
  </div>
);

type QuietProps = { href: string; className?: string; children: ReactNode };

const Quiet = ({ href, className = "", children }: QuietProps) => (
  <ButtonAnchor variant="ghost" href={href} className={`text-[0.9375rem] ${className}`}>
    {children}
  </ButtonAnchor>
);

type PartProps = { id?: string; title: string; children: ReactNode };

const Part = ({ id, title, children }: PartProps) => (
  <section id={id} className="scroll-mt-10 pt-20 two:pt-32">
    <h2 className="mb-10 max-w-[16em] text-4xl leading-[1.05] font-semibold tracking-[-0.045em] text-balance two:mb-14 two:text-[3.25rem]">
      {title}
    </h2>
    {children}
  </section>
);

const BELOW_LINE = "border-t border-white/20 pt-5";
const NAME = "text-xl leading-7 font-medium tracking-[-0.02em]";
const TEXT = "mt-2 max-w-[36rem] text-base leading-6 text-pretty text-muted-foreground";

type StepProps = { says: string; title: string; children: ReactNode };

const Step = ({ says, title, children }: StepProps) => (
  <li className={BELOW_LINE}>
    <p className="mb-5 font-mono text-[0.9375rem] tracking-[-0.03em] text-brand">{says}</p>
    <h3 className={NAME}>{title}</h3>
    <p className={TEXT}>{children}</p>
  </li>
);

const Fact = ({ title, children }: { title: string; children: ReactNode }) => (
  <div className={BELOW_LINE}>
    <dt className={NAME}>{title}</dt>
    <dd className={TEXT}>{children}</dd>
  </div>
);
