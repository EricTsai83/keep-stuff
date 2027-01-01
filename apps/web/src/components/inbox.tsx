import { Inbox as InboxIcon, TriangleAlert } from "lucide-react";
import { useEffect, useState, useSyncExternalStore } from "react";
import { useSession, useSystem } from "../queries.ts";
import { Command } from "./copy.tsx";
import { type Problem, useProblems } from "./health.tsx";
import { Hint } from "./hint.tsx";
import { Button } from "./ui/button.tsx";
import { Popover, PopoverContent, PopoverTitle, PopoverTrigger } from "./ui/popover.tsx";

const READ = "keepstuff-inbox-read";
/** More than there can be at once. The oldest are of things that are long over. */
const MOST = 30;
const keyOf = ({ name, since }: Problem) => `${name} ${since ?? ""}`;

// What was read in this browser. As text, so that nothing changes as long as it is the same.
let read = "[]";
/** Storage is blocked or full. It is then remembered until the page is closed. */
let isBlocked = false;
const load = () => {
  if (isBlocked) return read;
  try {
    read = localStorage.getItem(READ) ?? "[]";
  } catch {
    isBlocked = true;
  }
  return read;
};
const listeners = new Set<() => void>();
const save = (keys: string[]) => {
  read = JSON.stringify(keys);
  try {
    localStorage.setItem(READ, read);
  } catch {
    isBlocked = true;
  }
  for (const listener of listeners) listener();
};
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  addEventListener("storage", listener);
  return () => {
    listeners.delete(listener);
    removeEventListener("storage", listener);
  };
};
const keysIn = (text: string): string[] => {
  try {
    const keys: unknown = JSON.parse(text);
    return Array.isArray(keys) ? keys : [];
  } catch {
    return [];
  }
};

/**
 * What the owner should know about but can wait. The dot only says that there is something new: it
 * goes once the inbox was opened, also if nothing was done about it, and the notice stays in there.
 */
export function Inbox() {
  const session = useSession().data;
  const { data, error } = useSystem();
  const notices = useProblems().filter(({ where }) => where === "inbox");
  const seen = keysIn(useSyncExternalStore(subscribe, load));
  const [isOpen, setOpen] = useState(false);
  const keys = notices.map(keyOf);
  const isNew = keys.some((key) => !seen.includes(key));
  // Only ever adds. Another tab may know about something else, and the two would undo each other.
  const next = isOpen && isNew ? JSON.stringify([...new Set([...seen, ...keys])]) : null;
  useEffect(() => {
    if (next) save(keysIn(next).slice(-MOST));
  }, [next]);
  // All of it is about the whole site. Nobody but the owner gets an answer about that.
  if (session ? session.guest : !data) return null;
  return (
    <Popover open={isOpen} onOpenChange={setOpen}>
      <Hint label="Inbox">
        <PopoverTrigger
          render={
            <Button
              variant="ghost"
              size="icon"
              aria-label={isNew ? "Inbox, something new" : "Inbox"}
              className="relative"
            />
          }
        >
          <InboxIcon />
          {isNew && (
            <span className="absolute top-1/2 left-1/2 size-2 translate-x-0.75 -translate-y-2.75 rounded-full bg-brand ring-2 ring-side" />
          )}
        </PopoverTrigger>
      </Hint>
      <PopoverContent className="w-88">
        <PopoverTitle className="px-3 pt-2 pb-1.5">Inbox</PopoverTitle>
        {notices.map(({ name, title, text, command }) => (
          <div key={name} className="flex gap-2.5 border-t px-3 py-3">
            <TriangleAlert className="mt-0.5 size-4 shrink-0 text-warning" />
            <div className="flex min-w-0 flex-1 flex-col gap-2.5">
              <p>
                <strong className="block font-medium">{title}</strong>
                <span className="text-muted-foreground">{text}</span>
              </p>
              {command && <Command>{command}</Command>}
            </div>
          </div>
        ))}
        {notices.length === 0 && (
          <p className="border-t px-3 py-3 text-muted-foreground">
            {data
              ? "Nothing here. If a backup is due or the upkeep stops, you find out here."
              : error
                ? "This couldn’t be loaded. Try again later."
                : "Loading…"}
          </p>
        )}
      </PopoverContent>
    </Popover>
  );
}
