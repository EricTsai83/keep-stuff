import { cn } from "cn";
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
export function PanelPlaceholder() {
  return (
    <div className="@container h-full overflow-hidden">
      <div className="border-b px-4 two:px-6">
        <div className="mx-auto flex min-h-14 max-w-[46rem] flex-wrap items-center gap-x-4 gap-y-2 py-3 @6xl:max-w-[60rem]">
          <span className="flex h-7 basis-full items-center @min-[36rem]:flex-1">
            <Skeleton className="h-4 w-48 max-w-full" />
          </span>
          <Skeleton className="h-8 w-44 max-w-full max-two:h-10 pointer-coarse:h-10" />
        </div>
      </div>
      <div className="mx-auto flex max-w-[49rem] @6xl:max-w-[63rem] flex-col gap-5 p-4 two:px-6 two:pb-6">
        <div className="flex items-center justify-between gap-4">
          <div className="min-w-0">
            <Line className="w-24 max-w-full" />
            <Line small className="w-40 max-w-full" />
          </div>
          <Skeleton className="h-8 w-28 max-two:h-10 pointer-coarse:h-10" />
        </div>
        <div className="overflow-hidden rounded-lg border">
          <Skeleton className="aspect-[8/5] w-full rounded-none" />
          <div className="flex min-h-[calc(2.5rem+1px)] items-center border-t px-3 max-two:min-h-[calc(3.25rem+1px)] pointer-coarse:min-h-[calc(3.25rem+1px)]">
            <Skeleton className="h-3 w-40" />
          </div>
        </div>
        <Skeleton className="h-4 w-3/5" />
      </div>
    </div>
  );
}
