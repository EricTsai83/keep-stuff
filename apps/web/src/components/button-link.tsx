import type { ItemSummary } from "@keepstuff/core";
import { createLink } from "@tanstack/react-router";
import type { VariantProps } from "class-variance-authority";
import { cn } from "cn";
import type { ComponentProps } from "react";
import { type Shown, searchFor } from "../library.ts";
import { buttonVariants } from "./ui/button.tsx";

type Props = ComponentProps<"a"> & VariantProps<typeof buttonVariants>;

/**
 * Looks like a button and is a real link, for screen readers and "open in new tab" alike. This one
 * loads its page anew, which public pages need, as they have other headers than those of the owner.
 */
export function ButtonAnchor({ variant, size, className, ...rest }: Props) {
  return (
    <a data-slot="button" className={cn(buttonVariants({ variant, size }), className)} {...rest} />
  );
}

/** The same, to another page for the owner. */
export const ButtonLink = createLink(ButtonAnchor);

type PageLinkProps = Props & {
  item: ItemSummary;
  /** None is the latest. */
  version: Shown | null;
};

/** To an item's page alone. Shared pages open at the address readers use, ready to be passed on. */
export function PageLink({ item, version, ...rest }: PageLinkProps) {
  if (version === null && item.shareUrl) return <ButtonAnchor href={item.shareUrl} {...rest} />;
  const { id } = item;
  return (
    <ButtonLink to="/artifact/$id/read" params={{ id }} search={searchFor(version)} {...rest} />
  );
}
