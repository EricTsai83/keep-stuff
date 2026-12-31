import { useState } from "react";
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

type ByHandProps = { text: string; from: () => HTMLElement | null; close: () => void };

/** When the browser refuses to copy, the text is shown so that it can be copied by hand. */
export function ByHand({ text, from, close }: ByHandProps) {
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
