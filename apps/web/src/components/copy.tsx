import { Check, Copy } from "lucide-react";
import { Fragment, useSyncExternalStore } from "react";
import { toast } from "sonner";
import { copyText } from "../clipboard.ts";
import { ByHand } from "./by-hand.tsx";
import { useCopy } from "./copy-button.tsx";
import { Hint } from "./hint.tsx";
import { opener } from "./opener.ts";
import { Button } from "./ui/button.tsx";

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

/** For what was copied from a menu. */
export function CopyByHand() {
  const { text, from } = useSyncExternalStore(subscribe, () => refused);
  return <ByHand text={text} from={() => from} close={() => offer({ text: "", from })} />;
}

/** For menus, which are gone by the time there is something to say. */
export const copy = (text: string, what: string) => {
  const from = opener();
  return copyText(text).then(
    () => toast.success(`${what} copied`),
    () => {
      // The menu gives the focus back when it is gone, which would take it out of the dialog.
      const ask = () =>
        document.querySelector("[role=menu]") ? setTimeout(ask, 30) : offer({ text, from });
      setTimeout(ask, 30);
    },
  );
};

export function Command({ children, onCopied }: { children: string; onCopied?: () => void }) {
  const { self, done, run, beside } = useCopy({ text: children, onCopied });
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
      <Hint label="Copy command">
        <Button ref={self} variant="ghost" size="icon-sm" aria-label="Copy command" onClick={run}>
          {done ? <Check className="text-success" /> : <Copy />}
        </Button>
      </Hint>
      {beside}
    </div>
  );
}
