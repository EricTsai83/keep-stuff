import { Check, Copy } from "lucide-react";
import { Fragment, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { toast } from "sonner";
import { Hint } from "./hint.tsx";
import { opener } from "./opener.ts";
import { Button } from "./ui/button.tsx";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "./ui/dialog.tsx";
import { Input } from "./ui/input.tsx";

let refused = { text: "", from: null as HTMLElement | null };
const listeners = new Set<() => void>();
const offer = (next: typeof refused) => {
  refused = next;
  for (const listener of listeners) listener();
};
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

type ByHandProps = { text: string; from: () => HTMLElement | null; close: () => void };

/** When the browser refuses to copy, the text is shown so that it can be copied by hand. */
function ByHand({ text, from, close }: ByHandProps) {
  const [last, setLast] = useState("");
  if (text && text !== last) setLast(text);
  return (
    <Dialog open={!!text} onOpenChange={(open) => !open && close()}>
      <DialogContent finalFocus={() => from() ?? true}>
        <DialogHeader className="pr-8">
          <DialogTitle>Copy it by hand</DialogTitle>
          <DialogDescription>This browser doesn’t let the page copy for you.</DialogDescription>
        </DialogHeader>
        <Input
          readOnly
          autoFocus
          aria-label="Text to copy"
          value={last}
          className="font-mono"
          onFocus={(event) => event.target.select()}
        />
        <DialogFooter>
          <Button variant="outline" onClick={close}>
            Close
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** For what was copied from a menu. */
export function CopyByHand() {
  const { text, from } = useSyncExternalStore(subscribe, () => refused);
  return <ByHand text={text} from={() => from} close={() => offer({ text: "", from })} />;
}

/** What was copied last, so that no button says "Copied" about something else. */
let clipboard = "";
const write = async (text: string) => {
  if (!navigator.clipboard) throw new Error("No clipboard");
  await navigator.clipboard.writeText(text);
  clipboard = text;
  for (const listener of listeners) listener();
};

/** For menus, which are gone by the time there is something to say. */
export const copy = (text: string, what: string) => {
  const from = opener();
  return write(text).then(
    () => toast.success(`${what} copied`),
    () => {
      // The menu gives the focus back when it is gone, which would take it out of the dialog.
      const ask = () =>
        document.querySelector("[role=menu]") ? setTimeout(ask, 30) : offer({ text, from });
      setTimeout(ask, 30);
    },
  );
};

type Props = {
  text: string;
  label: string;
  icon?: boolean;
  /** The one thing to do here. */
  main?: boolean;
  className?: string;
  onCopied?: () => void;
};

/** Says so in place. The width stays, so nothing next to it moves. */
export function CopyButton({ text, label, icon, main, className, onCopied }: Props) {
  const [copied, setCopied] = useState(false);
  const [byHand, setByHand] = useState(false);
  const self = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 2000);
    return () => clearTimeout(timer);
  }, [copied]);
  // Not any more, once something else took its place, or this button is about another address.
  const current = useSyncExternalStore(subscribe, () => clipboard === text);
  const done = copied && current && !main;
  const run = () =>
    write(text).then(
      () => {
        setCopied(true);
        onCopied?.();
      },
      () => setByHand(true),
    );
  const button = (
    <Button
      ref={self}
      variant={icon ? "ghost" : main ? "default" : "outline"}
      size={icon ? "icon-sm" : "default"}
      className={className}
      aria-label={icon ? label : undefined}
      onClick={run}
    >
      {icon ? (
        done ? (
          <Check className="text-success" />
        ) : (
          <Copy />
        )
      ) : (
        <span className="grid justify-items-center *:flex *:items-center *:gap-1.5 *:[grid-area:1/1]">
          <span className={done ? "invisible" : ""}>
            <Copy />
            <span>{label}</span>
          </span>
          <span className={done ? "" : "invisible"}>
            <Check className="text-success" />
            Copied
          </span>
        </span>
      )}
    </Button>
  );
  return (
    <>
      {icon ? <Hint label={label}>{button}</Hint> : button}
      {/* Belongs to the button, so that it also works on top of another dialog. */}
      <ByHand text={byHand ? text : ""} from={() => self.current} close={() => setByHand(false)} />
      <span role="status" className="sr-only">
        {done ? "Copied" : ""}
      </span>
    </>
  );
}

export function Command({ children, onCopied }: { children: string; onCopied?: () => void }) {
  return (
    <div className="flex min-w-0 items-center gap-1 rounded-lg border bg-side py-1 pr-1 pl-3 max-[14rem]:flex-col max-[14rem]:items-end max-[14rem]:gap-0 max-[14rem]:pl-2">
      {/* Breaks between the words, and inside one only if it is wider than the line. */}
      <code className="min-w-0 flex-1 max-[14rem]:w-full py-1 font-mono text-[0.8125rem] leading-5">
        {children.split(" ").map((word, i) => {
          const key = `${i}${word}`;
          return (
            <Fragment key={key}>
              {i > 0 && " "}
              <span className="inline-block max-w-full align-top break-all">{word}</span>
            </Fragment>
          );
        })}
      </code>
      <CopyButton text={children} label="Copy command" icon onCopied={onCopied} />
    </div>
  );
}
