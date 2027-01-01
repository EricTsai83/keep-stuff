type Listener = (event: PopStateEvent) => void;
let ask: Listener | null = null;
const onStep: Listener = (event) => ask?.(event);

/**
 * Browsers tell everybody about a step in the order in which they asked, whatever `capture` says. The
 * router shows the other page right then, and with this one goes what was on top of it. So this has
 * to be called before there is a router, and only then can something stop the step.
 */
export const listenBeforeRouter = () => addEventListener("popstate", onStep, { capture: true });

/** Hears of every step back or forward before the router does, until `signal` ends it. */
export function onStepFirst(listener: Listener, signal: AbortSignal) {
  ask = listener;
  signal.addEventListener("abort", () => {
    if (ask === listener) ask = null;
  });
}
