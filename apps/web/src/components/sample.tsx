import { Link2 } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";

/** In minutes after four o’clock, from the afternoon to the time after sunset. */
const [START, SUNSET, END] = [48, 125, 160];
const ARRIVAL_MS = 1800;
/** Each holds until the time that comes with it. The last bit of the sun is gone at 156. */
const REASONS = [
  [58, "Air scatters blue light in all directions. That’s why the sky looks blue."],
  [109, "As the sun sinks, its light travels through more air."],
  [156, "More blue light scatters away, leaving mostly reds and oranges."],
  [END + 1, "Even after sunset, sunlight still reaches the air high above us."],
] as const;
const clock = (time: number) =>
  `${16 + Math.floor(time / 60)}:${String(time % 60).padStart(2, "0")}`;

/**
 * Somebody asks their agent to change a page, and the link stays the same. The page is a small one
 * that works, drawn without any picture. See .sample in styles.css.
 */
export const Sample = () => (
  <section aria-label="Example" className="sample flex w-full min-w-0 max-w-150 flex-col">
    <p className="self-end rounded-xl bg-accent px-3.5 py-2 text-[0.9375rem] leading-6 text-pretty">
      Add a time slider to my sunset page.
    </p>
    <p className="mt-4 mb-3.5 flex items-center gap-2.5 text-[0.9375rem] leading-6 two:mt-5 two:mb-4">
      <svg viewBox="0 0 24 24" className="size-4 shrink-0 fill-brand" aria-hidden="true">
        <path d="M12 2c.9 6.2 3.8 9.1 10 10-6.2.9-9.1 3.8-10 10-.9-6.2-3.8-9.1-10-10 6.2-.9 9.1-3.8 10-10z" />
      </svg>
      Done. The same link now opens version 2.
    </p>
    <div className="overflow-hidden rounded-xl border border-field">
      <Sunset />
      <p className="fact flex items-center gap-4 border-t px-4 py-3 text-muted-foreground">
        <span className="flex min-w-0 flex-1 items-center gap-2 text-foreground">
          <Link2 className="size-3.5 shrink-0 text-brand" />
          <span className="truncate">keep.example.com/a/4rwfs8bwqfs9cgqd</span>
        </span>
        <span>Public · v2</span>
      </p>
    </div>
  </section>
);

/** The evening passes once, which also shows what the slider does. Then it is up to the reader. */
function Sunset() {
  const [time, setTime] = useState(START);
  const page = useRef<HTMLDivElement>(null);
  const passing = useRef(0);
  const caption = useId();
  // Not as an attribute, which the policy of the website forbids.
  useEffect(() => page.current?.style.setProperty("--time", String((time / END) * 100)), [time]);
  useEffect(() => {
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) return setTime(SUNSET);
    let start = 0;
    const pass = (now: number) => {
      start ||= now;
      const done = Math.min(1, (now - start) / ARRIVAL_MS);
      setTime(Math.round(START + (SUNSET - START) * (1 - (1 - done) ** 3)));
      if (done < 1) passing.current = requestAnimationFrame(pass);
    };
    passing.current = requestAnimationFrame(pass);
    return () => cancelAnimationFrame(passing.current);
  }, []);
  const reason = REASONS.find(([until]) => time < until)?.[1];
  return (
    <div ref={page} className="relative isolate flex min-h-58 flex-col text-white two:min-h-80">
      <Evening />
      <div data-words className="max-w-[21rem] px-4 pt-4 two:px-6 two:pt-5.5">
        <h2 className="text-xl leading-7 font-semibold tracking-[-0.035em] two:text-2xl two:leading-8">
          Why sunsets are red
        </h2>
        <p
          id={caption}
          className="mt-1 text-[0.8125rem] leading-5 text-pretty two:text-[0.9375rem] two:leading-[1.375rem]"
        >
          {reason}
        </p>
      </div>
      <label className="mt-auto flex items-center gap-3 px-4 pb-2.5 noscript:hidden two:px-6 two:pb-4">
        <span className="sr-only">Time of day</span>
        <input
          type="range"
          min={0}
          max={END}
          value={time}
          aria-valuetext={clock(time)}
          aria-describedby={caption}
          onPointerDown={() => cancelAnimationFrame(passing.current)}
          onChange={(event) => {
            cancelAnimationFrame(passing.current);
            setTime(event.target.valueAsNumber);
          }}
        />
        <span className="fact w-9 text-right" aria-hidden="true">
          {clock(time)}
        </span>
      </label>
    </div>
  );
}

const HORIZON = 172;
/** What lies on top of what as the evening goes by: the colours of the sky, and of the sea. */
const LIGHT = [
  ["day", ["#2563a8", "#5d9fd0", "#b9dcea"], ["#3f86b5", "#123f69"]],
  ["gold", ["#3a5a9b", "#c98f98", "#ffd28c"], ["#c98a78", "#2c3f70"]],
  ["red", ["#2b2f68", "#a04a70", "#ff8a57"], ["#b9565c", "#1f2350"]],
  ["dusk", ["#0f1638", "#38366c", "#a8607a"], ["#54406f", "#0b1130"]],
] as const;

const Evening = () => (
  <svg
    viewBox="0 0 480 256"
    preserveAspectRatio="xMaxYMax slice"
    className="absolute inset-0 -z-1 size-full"
    aria-hidden="true"
  >
    <defs>
      {LIGHT.map(([name, sky, sea]) => (
        <g key={name}>
          <linearGradient id={`sky-${name}`} x2="0" y2="1">
            <stop stopColor={sky[0]} />
            <stop offset=".6" stopColor={sky[1]} />
            <stop offset="1" stopColor={sky[2]} />
          </linearGradient>
          <linearGradient id={`sea-${name}`} x2="0" y2="1">
            <stop stopColor={sea[0]} />
            <stop offset="1" stopColor={sea[1]} />
          </linearGradient>
        </g>
      ))}
      <radialGradient id="glow">
        <stop stopColor="#ffe3a1" stopOpacity=".85" />
        <stop offset=".35" stopColor="#ffc06a" stopOpacity=".35" />
        <stop offset="1" stopColor="#ffa24d" stopOpacity="0" />
      </radialGradient>
      <linearGradient id="veil" x2="0" y2="1">
        <stop offset=".56" stopColor="#0a1036" />
        <stop offset=".94" stopColor="#0a1036" stopOpacity="0" />
      </linearGradient>
      <clipPath id="sky">
        <path d={`M0 0H480V${HORIZON}H0z`} />
      </clipPath>
    </defs>
    {LIGHT.map(([name]) => (
      <path key={name} data-light={name} fill={`url(#sky-${name})`} d={`M0 0H480V${HORIZON}H0z`} />
    ))}
    <g clipPath="url(#sky)">
      <g data-sun>
        <circle cx="352" cy="0" r="120" fill="url(#glow)" />
      </g>
      {/* Keeps the words readable, but leaves the sun as bright as it is. */}
      <path data-veil fill="url(#veil)" d={`M0 0H480V${HORIZON}H0z`} />
      <g data-sun>
        <circle cx="352" cy="0" r="23" fill="#fffae0" />
        <circle cx="352" cy="0" r="23" fill="#ffc27a" data-light="red" />
      </g>
    </g>
    {LIGHT.map(([name]) => (
      <path
        key={name}
        data-light={name}
        fill={`url(#sea-${name})`}
        d={`M0 ${HORIZON}H480V256H0z`}
      />
    ))}
    <path
      data-glitter
      stroke="#ffe9bd"
      strokeLinecap="round"
      strokeWidth="2"
      d="M330 177h44M338 183h34M326 189h26M360 189h14M334 195h40M344 202h20M334 209h30"
    />
    <path
      fill="#151a3d"
      opacity=".55"
      d={`M0 146c30-9 52-6 78 4s48 6 74 13 40 6 58 ${HORIZON - 163}H0z`}
    />
    <path fill="#0d1230" opacity=".8" d={`M0 158c24-4 44 0 62 6s34 4 52 ${HORIZON - 164}H0z`} />
  </svg>
);
