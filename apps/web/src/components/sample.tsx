import { cn } from "cn";
import { ArrowUp, Link2, Lock, Paperclip } from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { ClaudeIcon, OpenAIIcon } from "./agent-icons.tsx";
import { LogoSymbol } from "./brand.tsx";

type Scene = {
  name: string;
  project: string;
  badge: { text: string; color: string };
  thread: string;
  /** When it takes place, if that is not right away. */
  when?: string;
  agent: "Opus 5.6" | "GPT-6.3";
  turns: readonly { ask: string; answer: ReactNode }[];
  page: { title: string; version: ReactNode; shared?: boolean; body: ReactNode };
};

/** What people do with KeepStuff, each in a conversation of its own. Agents really answer to it. */
const SCENES: readonly Scene[] = [
  {
    name: "Keep",
    project: "notes",
    badge: {
      text: "NO",
      color:
        "bg-[light-dark(#dceaf9,#0e2439)] text-[light-dark(#1e558f,#69a8e8)] forced-colors:border",
    },
    thread: "Phases of the moon",
    agent: "Opus 5.6",
    turns: [
      {
        ask: "Why does the moon change shape?",
        answer: "It doesn’t. We just see more or less of its sunny side.",
      },
      { ask: "Nice. Keep that in KeepStuff.", answer: "Kept as a draft. Only you can open it." },
    ],
    page: {
      title: "Phases of the moon",
      version: "Draft",
      body: (
        <div className="grid items-center gap-2.5 @min-[14rem]:grid-cols-[minmax(0,1fr)_auto] @min-[21rem]:gap-5">
          <div>
            <PageTitle>Phases of the moon</PageTitle>
            <p className="mt-1 max-w-60 text-muted-foreground">
              Half of it is always lit. We see more or less of that half.
            </p>
          </div>
          <MoonPicture />
        </div>
      ),
    },
  },
  {
    name: "Share",
    project: "trips",
    badge: {
      text: "TR",
      color:
        "bg-[light-dark(#dcf9ea,#0e3924)] text-[light-dark(#1a6b43,#69e8a8)] forced-colors:border",
    },
    thread: "Three days in Lisbon",
    agent: "GPT-6.3",
    turns: [
      {
        ask: "Plan three days in Lisbon as a page.",
        answer: (
          <>
            Here it is: <PageName title="Three days in Lisbon" version="v1" />
          </>
        ),
      },
      {
        ask: "Give me a link for Mia.",
        answer: (
          <span className="block w-fit max-w-full truncate font-medium text-brand underline decoration-1 underline-offset-4">
            ks.ericts.com/a/4rwfs8bwqfs9cgqd?sk=7n2kd9xw5hq3tm8b
          </span>
        ),
      },
    ],
    page: {
      title: "Three days in Lisbon",
      version: "v1",
      shared: true,
      body: (
        <>
          <PageTitle>Three days in Lisbon</PageTitle>
          <ol className="relative mt-1.5 before:absolute before:inset-y-3.5 before:left-[0.21875rem] before:w-px before:bg-control/60">
            <Day day="Fri" place="Alfama" by="on foot" />
            <Day day="Sat" place="Belém" by="tram 15" />
            <Day day="Sun" place="Sintra" by="by train" />
          </ol>
        </>
      ),
    },
  },
  {
    name: "Update",
    project: "home",
    badge: {
      text: "HO",
      color:
        "bg-[light-dark(#f2dcf9,#2c0e39)] text-[light-dark(#701e8f,#c869e8)] forced-colors:border",
    },
    thread: "Our budget",
    agent: "Opus 5.6",
    turns: [
      {
        ask: "Make a page of our budget: rent 1,050, food 450, fun 250.",
        answer: (
          <>
            Here it is: <PageName title="Our budget" version="v1" />
          </>
        ),
      },
      { ask: "Oh, the rent is 1,200 now.", answer: "Updated. The link stays the same." },
    ],
    page: {
      title: "Our budget",
      version: <New>v2</New>,
      body: (
        <>
          <PageTitle>Our budget</PageTitle>
          <div className="mt-2.5 flex h-5.5 gap-[3px] *:rounded-[0.3125rem] *:bg-brand forced-colors:hidden">
            <span className="flex-[1200]" />
            <span className="flex-[450] opacity-55" />
            <span className="flex-[250] opacity-30" />
          </div>
          <dl className="mt-2.5 grid grid-cols-[minmax(0,1fr)_auto_auto] gap-3.5 @min-[21rem]:gap-7">
            <Amount of="Rent">
              <s className="mr-1 font-normal text-muted-foreground">1,050</s> 1,200
            </Amount>
            <Amount of="Food">450</Amount>
            <Amount of="Fun">250</Amount>
          </dl>
        </>
      ),
    },
  },
  {
    name: "Find again",
    project: "shop-api",
    badge: {
      text: "SA",
      color:
        "bg-[light-dark(#f9e8dc,#391f0e)] text-[light-dark(#8f491e,#e89e69)] forced-colors:border",
    },
    thread: "New thread",
    when: "One month later",
    agent: "GPT-6.3",
    turns: [
      {
        ask: "Find the page about how sign-in works.",
        answer: (
          <>
            Found it: <PageName title="How sign-in works" version="v3" />
          </>
        ),
      },
      { ask: "Add the email code.", answer: "Added. It is version 4 of the same page." },
    ],
    page: {
      title: "How sign-in works",
      version: <New>v4</New>,
      body: (
        <>
          <PageTitle>How sign-in works</PageTitle>
          <div className="mt-5 flex items-center font-medium @max-[20rem]:mt-2 @max-[20rem]:flex-col @max-[20rem]:items-start @max-[20rem]:gap-1 *:data-box:rounded-[0.625rem] *:data-box:border *:data-box:border-control/60 *:data-box:bg-background *:data-box:px-2 *:data-box:py-1.75 @min-[21rem]:*:data-box:px-3">
            <span data-box="">Browser</span>
            <Arrow />
            <span data-box="" className="border-primary! bg-primary/12!">
              Email code
            </span>
            <Arrow />
            <span data-box="">Server</span>
          </div>
        </>
      ),
    },
  },
];

/** One look at a conversation, and for how long. */
type Moment = {
  ms: number;
  /** How much of it is there: a question, its answer, …, the page. */
  shown: number;
  typed?: string;
  sending?: boolean;
  working?: boolean;
};

const REST_MS = 5000;

const moments = ({ turns }: Scene): Moment[] => [
  { ms: 300, shown: 0 },
  ...turns.flatMap(({ ask }, turn): Moment[] => {
    const before = turn * 2;
    const last = turn === turns.length - 1;
    return [
      ...Array.from(ask, (_, at) => ({ ms: 24, shown: before, typed: ask.slice(0, at + 1) })),
      { ms: 250, shown: before, typed: ask },
      { ms: 120, shown: before, typed: ask, sending: true },
      { ms: 250, shown: before + 1 },
      { ms: last ? 1000 : 700, shown: before + 2, working: true },
      ...(last ? [] : [{ ms: 1100, shown: before + 2 }]),
    ];
  }),
  { ms: REST_MS, shown: turns.length * 2 + 1 },
];

const MOMENTS = SCENES.map(moments);
const LAST = MOMENTS.map((all) => all.length - 1);

/**
 * Conversations in which an agent uses KeepStuff. They take turns until somebody chooses one, or
 * wait while somebody looks at one or none can be seen. All words are there at any time, only not
 * visible yet, so that nothing moves, and nobody who listens to the page misses any.
 */
export function Sample() {
  const [{ scene, moment }, setNow] = useState({ scene: 0, moment: LAST[0] ?? 0 });
  const [calm, setCalm] = useState(false);
  const [chosen, setChosen] = useState(false);
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const [visible, setVisible] = useState(false);
  const box = useRef<HTMLElement>(null);
  const last = LAST[scene] ?? 0;
  const now = MOMENTS[scene]?.[moment];
  const resting = moment === last;
  const waiting = calm || (resting && (chosen || hovered || focused || !visible));

  useEffect(() => {
    const reduced = matchMedia("(prefers-reduced-motion: reduce)");
    const follow = () => {
      setCalm(reduced.matches);
      if (reduced.matches) setNow(({ scene }) => ({ scene, moment: LAST[scene] ?? 0 }));
    };
    follow();
    reduced.addEventListener("change", follow);
    const seen = new IntersectionObserver(([entry]) => setVisible(!!entry?.isIntersecting));
    if (box.current) seen.observe(box.current);
    return () => {
      reduced.removeEventListener("change", follow);
      seen.disconnect();
    };
  }, []);

  useEffect(() => {
    if (!now || waiting) return;
    const timer = setTimeout(() => {
      setNow(
        resting ? { scene: (scene + 1) % SCENES.length, moment: 0 } : { scene, moment: moment + 1 },
      );
    }, now.ms);
    return () => clearTimeout(timer);
  }, [now, resting, waiting, scene, moment]);

  const choose = (scene: number) => {
    setChosen(true);
    setNow({ scene, moment: calm ? (LAST[scene] ?? 0) : 0 });
  };

  const current = SCENES[scene];
  if (!now || !current) return null;
  return (
    <section
      ref={box}
      aria-label="Examples"
      className="@container w-full max-w-136 min-w-0"
      onPointerEnter={() => setHovered(true)}
      onPointerLeave={() => setHovered(false)}
      onFocus={() => setFocused(true)}
      onBlur={() => setFocused(false)}
    >
      {/* biome-ignore lint/a11y/useSemanticElements: a fieldset is for forms. */}
      <div
        role="group"
        aria-label="These take turns until you choose one"
        className="mb-3 grid grid-cols-2 gap-[3px] rounded-[0.6875rem] bg-accent p-[3px] @min-[16rem]:grid-cols-4 noscript:hidden"
      >
        {SCENES.map(({ name }, index) => (
          <button
            key={name}
            type="button"
            aria-pressed={index === scene}
            onClick={() => choose(index)}
            className="cursor-pointer rounded-md px-0.5 py-2.25 text-[0.8125rem] leading-5 whitespace-nowrap text-muted-foreground transition-colors hover:text-foreground aria-pressed:bg-[light-dark(#fff,#3a3a3f)] aria-pressed:font-medium aria-pressed:text-foreground aria-pressed:shadow-xs @min-[26.25rem]:py-1.5"
          >
            {name}
          </button>
        ))}
      </div>
      <Conversation key={scene} scene={current} now={now} />
    </section>
  );
}

const Conversation = ({ scene, now }: { scene: Scene; now: Moment }) => (
  <div className="flex min-h-143 flex-col overflow-hidden rounded-xl border border-field bg-[light-dark(#fff,#050505)] shadow-[0_24px_60px_-30px_light-dark(#0003,#000)] @min-[20.625rem]:min-h-132.5 @min-[26.25rem]:min-h-127">
    <p className="flex h-11 shrink-0 items-center gap-2 border-b px-4 text-[0.8125rem] whitespace-nowrap text-muted-foreground">
      <span
        aria-hidden="true"
        className={cn(
          "grid h-[0.9375rem] w-[1.0625rem] shrink-0 place-items-center rounded-sm text-[0.5rem] leading-none font-bold",
          scene.badge.color,
        )}
      >
        {scene.badge.text}
      </span>
      <span className="@max-[20.625rem]:hidden">{scene.project} /</span>
      <strong className="truncate font-medium text-foreground">{scene.thread}</strong>
      {scene.when && <span className="ml-auto text-xs">{scene.when}</span>}
    </p>

    <div className="flex grow flex-col px-3.5 pt-3.5 text-sm leading-5.5 @min-[26.25rem]:px-4.5 @min-[26.25rem]:pt-4">
      {scene.turns.map(({ ask, answer }, turn) => {
        const working = now.working && now.shown === turn * 2 + 2;
        return (
          <div key={ask} className="contents">
            <Appearing
              shown={now.shown > turn * 2}
              className="max-w-full self-end rounded-xl bg-accent px-3.25 py-1.75 text-pretty forced-colors:border"
            >
              {ask}
            </Appearing>
            <Appearing shown={now.shown > turn * 2 + 1} className="relative mt-2.5 mb-3.5">
              {working && (
                <span className="absolute animate-pulse text-muted-foreground" aria-hidden="true">
                  Working…
                </span>
              )}
              {/* As slow as in T3 Code, or the words pop up where “Working…” just was. */}
              <span
                className={cn(
                  "block",
                  working ? "opacity-0" : "transition-opacity duration-600 ease-out",
                )}
              >
                {answer}
              </span>
            </Appearing>
          </div>
        );
      })}
      <Appearing
        shown={now.shown > scene.turns.length * 2}
        className="overflow-hidden rounded-[0.6875rem] border border-field"
      >
        <PageCard {...scene.page} />
      </Appearing>
    </div>

    <Composer agent={scene.agent} typed={now.typed} sending={now.sending} />
  </div>
);

type AppearingProps = { shown: boolean; className: string; children: ReactNode };

const Appearing = ({ shown, className, children }: AppearingProps) => (
  <div
    className={cn(
      className,
      shown ? "transition-[opacity,translate] duration-250 ease-out" : "translate-y-2 opacity-0",
    )}
  >
    {children}
  </div>
);

const PageCard = ({ title, version, shared, body }: Scene["page"]) => (
  <>
    <p className="flex h-9.25 items-center gap-2 border-b px-3 text-[0.8125rem] whitespace-nowrap">
      <LogoSymbol />
      <span className="truncate">{title}</span>
      <span className="font-mono text-xs text-muted-foreground">{version}</span>
      <span className="ml-auto flex items-center gap-1.5 text-xs text-muted-foreground [&_svg]:size-3.25">
        {shared ? <Link2 aria-hidden="true" /> : <Lock aria-hidden="true" />}
        <span className="@max-[20.625rem]:sr-only">
          {shared ? (
            <>
              Anyone with <span className="@max-[23rem]:sr-only">the </span>link
            </>
          ) : (
            "Only you"
          )}
        </span>
      </span>
    </p>
    <div className="min-h-37 bg-[light-dark(#f4f4f5,#111)] px-3.25 py-3.5 text-[0.8125rem] leading-[1.1875rem] @min-[21rem]:px-4.5">
      {body}
    </div>
  </>
);

type ComposerProps = { agent: Scene["agent"]; typed?: string; sending?: boolean };

/** Only a picture of one. What is typed there comes up in the conversation. */
const Composer = ({ agent, typed, sending }: ComposerProps) => (
  <div
    aria-hidden="true"
    className="m-2.5 rounded-xl border bg-[light-dark(#fafafb,#111113)] py-2.25 pr-2.5 pl-3.25 text-[0.8125rem] leading-5.5 text-muted-foreground @min-[26.25rem]:m-3.5 @min-[26.25rem]:mt-3"
  >
    {/* The end of a long text is in view, as in a real one. */}
    <p className={cn("flex overflow-hidden whitespace-nowrap", typed && "justify-end")}>
      <span className={cn("min-w-full shrink-0", typed && "text-foreground")}>
        {typed ?? (
          <>
            Ask anything
            <span className="@max-[20rem]:hidden">. @ files, $ skills, / commands</span>
          </>
        )}
        {typed && <span className="ml-px inline-block h-3.5 w-px bg-foreground align-[-2px]" />}
      </span>
    </p>
    <p className="mt-1 flex items-center gap-2.5">
      <Paperclip className="size-3.25" />
      <span className="ml-auto flex items-center gap-1.5 text-xs text-foreground">
        {agent === "Opus 5.6" ? <ClaudeIcon /> : <OpenAIIcon />}
        {agent}
      </span>
      <span
        className={cn(
          "grid size-6.25 place-items-center rounded-full transition-[background-color,scale] duration-150",
          typed ? "bg-primary text-primary-foreground" : "bg-accent",
          sending && "scale-90",
        )}
      >
        <ArrowUp className="size-3.5" />
      </span>
    </p>
  </div>
);

function PageName({ title, version }: { title: string; version: string }) {
  return (
    <span className="inline-flex h-5.5 max-w-full items-center gap-1.5 rounded-md border border-field px-2 align-top text-xs whitespace-nowrap">
      <LogoSymbol />
      {title}
      <span className="font-mono text-[0.6875rem] text-muted-foreground">{version}</span>
    </span>
  );
}

function New({ children }: { children: ReactNode }) {
  return (
    <mark className="rounded-[0.3125rem] bg-primary/22 px-1.5 py-0.5 text-foreground">
      {children}
    </mark>
  );
}

function PageTitle({ children }: { children: ReactNode }) {
  return (
    <p className="text-[0.9375rem] leading-5 font-semibold tracking-[-0.03em] @min-[21rem]:text-[1.0625rem] @min-[21rem]:leading-6">
      {children}
    </p>
  );
}

function Day({ day, place, by }: { day: string; place: string; by: string }) {
  return (
    <li className="grid h-7 grid-cols-[0.5rem_2.125rem_minmax(0,1fr)_auto] items-center gap-1.5 text-muted-foreground @min-[16rem]:gap-3">
      <span className="relative size-2 rounded-full bg-brand" />
      <span>{day}</span>
      <span className="font-medium text-foreground">{place}</span>
      <span className="@max-[14rem]:hidden">{by}</span>
    </li>
  );
}

function Amount({ of, children }: { of: string; children: ReactNode }) {
  return (
    <div>
      <dt className="text-muted-foreground">{of}</dt>
      <dd className="font-medium tabular-nums">{children}</dd>
    </div>
  );
}

function Arrow() {
  return (
    <span className="relative mx-1.5 h-px min-w-2 grow @max-[20rem]:hidden bg-control/60 after:absolute after:-top-[3px] after:right-0 after:size-1.75 after:rotate-45 after:border-t after:border-r after:border-control" />
  );
}

function MoonPicture() {
  return (
    <svg
      viewBox="-78 -78 156 156"
      className="size-22 @max-[14rem]:hidden @min-[24rem]:size-28"
      aria-hidden="true"
    >
      <defs>
        <filter id="blurred" x="-20%" y="-20%" width="140%" height="140%">
          <feGaussianBlur stdDeviation="3.2" />
        </filter>
        <clipPath id="lit">
          <path d="M0-76A76 76 0 0 1 0 76A53.7 76 0 0 1 0-76Z" />
        </clipPath>
      </defs>
      <circle r="76" className="fill-[light-dark(#dcdce1,#1f1f22)]" />
      <g clipPath="url(#lit)">
        <circle r="76" className="fill-[light-dark(#fff,#ececee)]" />
        <g filter="url(#blurred)" className="fill-[light-dark(#e9e9ed,#cfcfd4)]">
          <path d="M-52-34C-40-56-14-52-8-36C2-46 22-48 24-34C40-36 50-20 44-8C56 0 54 20 42 20C30 20 30 4 24-6C12-8 6-20-6-22C-16-12-26-14-30-6C-26 10-34 30-48 26C-64 18-62-16-52-34Z" />
          <ellipse cx="-20" cy="32" rx="17" ry="10" />
        </g>
      </g>
      <circle r="75.5" className="fill-none stroke-[light-dark(#c4c4cc,#38383d)]" />
    </svg>
  );
}
