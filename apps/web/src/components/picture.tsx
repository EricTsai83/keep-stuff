import { cn } from "cn";
import { FileText } from "lucide-react";
import { useEffect, useState } from "react";

type Props = {
  /** Nothing as long as there is no picture of the page. */
  url: string | undefined;
  /** Where there is room for it, the page looks out from a tray like a sheet of paper. */
  hasTray?: boolean;
  className?: string;
};

/** A picture of a page in a list, or an icon while there is none. */
export function Picture({ url, hasTray, className }: Props) {
  return (
    <span
      aria-hidden
      className={cn("relative block overflow-hidden", hasTray ? "bg-muted" : "border", className)}
    >
      <span
        className={cn(
          "absolute overflow-hidden bg-background",
          hasTray
            ? "inset-x-[7%] top-[14%] -bottom-px rounded-t-md border shadow-sm dark:border-foreground/15"
            : "inset-0",
        )}
      >
        <span className="absolute inset-0 grid place-items-center text-muted-foreground">
          <FileText className="size-[clamp(1rem,12%,2rem)]" strokeWidth={1.5} />
        </span>
        {url && <Loaded key={url} url={url} />}
      </span>
    </span>
  );
}

/** Covers the icon as soon as it is there. */
function Loaded({ url }: { url: string }) {
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!failed) return;
    // Another try helps after an outage, or after signing in again in another tab.
    const again = () => setFailed(false);
    const events = ["focus", "online"];
    for (const event of events) addEventListener(event, again);
    return () => {
      for (const event of events) removeEventListener(event, again);
    };
  }, [failed]);
  if (failed) return null;
  return (
    <img
      src={url}
      alt=""
      loading="lazy"
      decoding="async"
      draggable={false}
      onError={() => setFailed(true)}
      className="absolute inset-0 size-full object-cover object-top"
    />
  );
}
