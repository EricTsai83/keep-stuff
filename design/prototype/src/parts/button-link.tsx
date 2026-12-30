import { cn } from "cn"
import type { VariantProps } from "class-variance-authority"
import type { ReactNode } from "react"

import { buttonVariants } from "@/components/ui/button"
import { linkTo, type Route } from "../route"

type Props = VariantProps<typeof buttonVariants> & {
  to: Partial<Route>
  current?: boolean
  /** The way to the reader, which is where the focus returns to from there. */
  mark?: boolean
  className?: string
  children: ReactNode
}

/** Looks like a button and is a real link, for screen readers and "open in new tab" alike. */
export function ButtonLink({ to, current, mark, variant, size, className, children }: Props) {
  return (
    <a
      {...linkTo(to)}
      data-slot="button"
      data-open={mark || undefined}
      aria-current={current ? "page" : undefined}
      className={cn(buttonVariants({ variant, size }), className)}
    >
      {children}
    </a>
  )
}
