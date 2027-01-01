import { RotateCw } from "lucide-react";
import { ButtonAnchor } from "./button-link.tsx";
import { Spinner } from "./ui/spinner.tsx";

/**
 * React puts another one in place of what the server sent, and may do so again. Each would begin anew,
 * and take back what the one before had said already. So it counts from when the page was opened, which
 * is never later than the one before did.
 */
const sinceOpened = (shown: HTMLElement | null) => {
  for (const animation of shown?.getAnimations({ subtree: true }) ?? []) animation.startTime = 0;
};

/**
 * What the server sends for pages that only the browser can draw, until their scripts are there. They
 * may never come, so the styles alone say when it takes long, and the way out is a plain link.
 */
export const Starting = () => (
  <main
    ref={sinceOpened}
    // Or what appears would be gone for a moment, as the button lets its visibility change gradually.
    className="still fixed inset-0 flex flex-col items-center overflow-auto bg-side p-4 text-center"
  >
    {/* Until all is loaded, Safari draws nothing at all if there is this little on the page. It goes by
        the size, also of what cannot be seen. */}
    <svg aria-hidden className="absolute size-16" />
    {/* Most of the time it is over before anybody would see it, and should not flash. */}
    <div className="my-auto flex animate-[appears_1ms_300ms_backwards] flex-col items-center gap-4">
      <Spinner className="size-5 text-muted-foreground" />
      {/* It has its room from the start, so nothing moves. */}
      <div className="flex animate-[appears_1ms_8s_backwards] flex-col items-center gap-4">
        <p className="text-muted-foreground">
          This is taking longer than usual. Check your connection, or reload the page.
        </p>
        {/* To the same address. */}
        <ButtonAnchor variant="outline" href="">
          <RotateCw />
          Reload
        </ButtonAnchor>
      </div>
    </div>
  </main>
);
