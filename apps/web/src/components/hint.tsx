import type { ReactElement } from "react";

import { Tooltip, TooltipContent, TooltipTrigger } from "./ui/tooltip.tsx";

/**
 * For a button whose icon does not say enough. None where it is clear, as for a menu, or where the
 * name can be read already. The button still needs its own aria-label.
 */
export function Hint({ label, children }: { label: string; children: ReactElement }) {
  return (
    <Tooltip>
      <TooltipTrigger render={children} />
      <TooltipContent side="bottom">{label}</TooltipContent>
    </Tooltip>
  );
}
