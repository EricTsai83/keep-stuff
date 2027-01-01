import { RotateCw } from "lucide-react";
import { ButtonAnchor } from "./button-link.tsx";
import { Spinner } from "./ui/spinner.tsx";

/**
 * What the server sends for pages that only the browser can draw, until their scripts are there. They
 * may never come, so the styles alone say when it takes long, and the way out is a plain link.
 */
export const Starting = () => (
  <main className="fixed inset-0 flex flex-col items-center overflow-auto bg-side p-4 text-center">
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
