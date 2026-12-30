import type { VariantProps } from "class-variance-authority";
import { cn } from "cn";
import type { ReactNode } from "react";
import { linkTo, type Route } from "../route.ts";
import { buttonVariants } from "./ui/button.tsx";

type Props = VariantProps<typeof buttonVariants> & {
  /** A page of this app, or the address of a public one. */
  to: Partial<Route> | string;
  current?: boolean;
  /** The way to the page itself, which is where the focus returns to from there. */
  mark?: boolean;
  /** In another tab, so that this one keeps what is in it. */
  apart?: boolean;
  className?: string;
  children: ReactNode;
};

/** Looks like a button and is a real link, for screen readers and "open in new tab" alike. */
export function ButtonLink({
  to,
  current,
  mark,
  apart,
  variant,
  size,
  className,
  children,
}: Props) {
  return (
    <a
      {...(typeof to === "string" ? { href: to } : linkTo(to))}
      {...(apart && { target: "_blank", rel: "noopener" })}
      data-slot="button"
      data-open={mark || undefined}
      aria-current={current ? "page" : undefined}
      className={cn(buttonVariants({ variant, size }), className)}
    >
      {children}
    </a>
  );
}
