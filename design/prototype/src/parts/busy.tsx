import type { ReactNode } from "react"

import { Spinner } from "@/components/ui/spinner"

type Props = { busy: boolean; children: ReactNode; meanwhile: ReactNode }

/** The words on a button. It is as wide as the longer ones, so nothing moves under the pointer. */
export function Busy({ busy, children, meanwhile }: Props) {
  return (
    <span className="grid justify-items-center *:flex *:items-center *:gap-1.5 *:[grid-area:1/1]">
      <span className={busy ? "invisible" : ""}>{children}</span>
      <span className={busy ? "" : "invisible"}>
        <Spinner aria-hidden />
        {meanwhile}
      </span>
    </span>
  )
}
