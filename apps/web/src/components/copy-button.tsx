import { Check, Copy } from "lucide-react";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { copyText, onCopy, wasCopied } from "../clipboard.ts";
import { ByHand } from "./by-hand.tsx";
import { useInBrowser } from "./in-browser.ts";
import { Button } from "./ui/button.tsx";

type CopyProps = { text: string; onCopied?: (() => void) | undefined };

/** What a button that copies needs, and what goes next to it. */
export function useCopy({ text, onCopied }: CopyProps) {
  const [copied, setCopied] = useState(false);
  const [byHand, setByHand] = useState(false);
  const self = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 2000);
    return () => clearTimeout(timer);
  }, [copied]);
  // Not any more, once something else took its place, or this button is about another address.
  const current = useSyncExternalStore(
    onCopy,
    () => wasCopied(text),
    () => false,
  );
  const done = copied && current;
  const run = () =>
    copyText(text).then(
      () => {
        setCopied(true);
        onCopied?.();
      },
      () => setByHand(true),
    );
  const beside = (
    <>
      {/* Belongs to the button, so that it also works on top of another dialog. */}
      <ByHand text={byHand ? text : ""} from={() => self.current} close={() => setByHand(false)} />
      <span role="status" className="sr-only">
        {done ? "Copied" : ""}
      </span>
    </>
  );
  return { self, done, run, beside };
}

type Props = CopyProps & {
  label: string;
  /** The one thing to do here. */
  main?: boolean;
  /** What exactly is copied, where the label may be hidden or not say it. Begins with the label. */
  name?: string;
  /** Without a line around it, next to a button that matters more. */
  quiet?: boolean;
  /** Where there is only room for its icon, this hides the label. It is still read out. */
  labelClass?: string;
  className?: string;
};

/** Says so in place. The width stays, so nothing next to it moves. */
export function CopyButton({
  text,
  onCopied,
  label,
  name,
  main,
  quiet,
  labelClass,
  className,
}: Props) {
  const { self, done, run, beside } = useCopy({ text, onCopied });
  const says = done && !main;
  // Pressed earlier it would do nothing, and what gets pasted is something that was copied before.
  const isReady = useInBrowser();
  return (
    <>
      <Button
        ref={self}
        variant={main ? "default" : quiet ? "ghost" : "outline"}
        title={name}
        aria-label={name && (says ? "Copied" : name)}
        className={className}
        disabled={!isReady}
        onClick={run}
      >
        <span className="grid justify-items-center *:flex *:items-center *:gap-1.5 *:[grid-area:1/1]">
          <span className={says ? "invisible" : ""}>
            <Copy />
            <span className={labelClass}>{label}</span>
          </span>
          <span className={says ? "" : "invisible"}>
            <Check className="text-success" />
            <span className={labelClass}>Copied</span>
          </span>
        </span>
      </Button>
      {beside}
    </>
  );
}
