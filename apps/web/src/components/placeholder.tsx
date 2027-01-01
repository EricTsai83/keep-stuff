import { cn } from "cn";
import type { ReactNode } from "react";
import { Skeleton } from "./ui/skeleton.tsx";

/** As high as a line of text, with a bar that is not. */
export function Line({ className, small }: { className: string; small?: boolean }) {
  return (
    <span className={cn("flex items-center", small ? "h-[1.1875rem]" : "h-5")}>
      <Skeleton className={cn(small ? "h-3" : "h-3.5", className)} />
    </span>
  );
}

const ROWS = [0, 1, 2, 3, 4, 5, 6, 7];

/** Takes the same room as what comes, so that nothing jumps when it is there. */
export function ListPlaceholder({ view }: { view: "list" | "grid" }) {
  return (
    <div role="status" aria-label="Loading">
      <div
        className={
          view === "grid"
            ? "grid grid-cols-2 gap-1 max-[14rem]:grid-cols-1 @3xl:grid-cols-3 @6xl:grid-cols-4"
            : "flex flex-col gap-0.5"
        }
      >
        {ROWS.map((row) =>
          view === "grid" ? (
            <div key={row} className="flex flex-col gap-2 p-2">
              <Skeleton className="aspect-[8/5] w-full rounded-md flat:aspect-[3/1]" />
              <div className="flex flex-col gap-0.5 px-0.5">
                <span>
                  <Line className="w-3/4" />
                  {/* In narrow columns most titles need a second line. */}
                  <span className="@lg:hidden">
                    <Line className="w-2/5" />
                  </span>
                </span>
                <span>
                  <Line small className="w-1/2" />
                  {/* The newest is often a draft, which has more to say. */}
                  {row === 0 && (
                    <span className="@lg:hidden">
                      <Line small className="w-2/5" />
                    </span>
                  )}
                </span>
              </div>
            </div>
          ) : (
            <div key={row} className="flex items-center gap-3 p-2">
              <Skeleton className="h-10 w-16 rounded-sm" />
              <div className="flex flex-1 flex-col">
                <Line className="w-3/5" />
                <Line small className="w-2/5" />
              </div>
            </div>
          ),
        )}
      </div>
    </div>
  );
}

/** The same for an item. */
export function PanelPlaceholder({ isLarge, unfold }: { isLarge: boolean; unfold?: ReactNode }) {
  return (
    <div className={cn("@container h-full overflow-hidden", isLarge && "flex flex-col")}>
      <div className="shrink-0 border-b px-4">
        <div className="flex min-h-14 flex-wrap items-center gap-x-3 gap-y-2 py-3">
          {unfold}
          <span className="flex h-10 basis-full items-center two:hidden">
            <Skeleton className="h-4 w-48 max-w-full" />
          </span>
          <span className="basis-full max-two:hidden @min-[23.75rem]:basis-auto">
            <Skeleton className="h-8 w-24 pointer-coarse:h-10" />
          </span>
          <span className="-mt-1 -mb-1.5 order-2 flex h-8 basis-full items-center max-two:h-11 pointer-coarse:h-11 row:order-none row:my-0 row:basis-auto">
            <Skeleton className="h-3 w-40" />
          </span>
          <Skeleton className="h-8 w-44 max-w-full max-two:h-10 pointer-coarse:h-10 two:ml-auto" />
        </div>
      </div>
      <div
        className={cn(
          "flex flex-col",
          isLarge
            ? "min-h-0 flex-1"
            : "mx-auto max-w-[49rem] @6xl:max-w-[63rem] gap-5 p-4 two:px-6 two:pb-6",
        )}
      >
        <div
          className={isLarge ? "flex min-h-0 flex-1 flex-col" : "overflow-hidden rounded-lg border"}
        >
          <Skeleton className={cn("w-full rounded-none", isLarge ? "flex-1" : "aspect-[8/5]")} />
        </div>
        {!isLarge && <Skeleton className="h-4 w-3/5" />}
      </div>
    </div>
  );
}
