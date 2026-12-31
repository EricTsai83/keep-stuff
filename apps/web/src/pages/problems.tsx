import { FileX, Wrench } from "lucide-react";
import type { ComponentProps } from "react";
import { Message } from "../components/message.tsx";
import { PublicFrame } from "../components/public-frame.tsx";
import type { Outage } from "../read-public.ts";

/** A message instead of a page, for anyone. */
export function Problem(message: ComponentProps<typeof Message>) {
  return (
    <PublicFrame>
      <main className="grid flex-1 place-items-center pb-24 [@media(height<32rem)]:pb-4">
        <Message alone {...message} />
      </main>
    </PublicFrame>
  );
}

export const NotFound = () => (
  <Problem icon={<FileX />} title="Page not found" text="There is nothing at this address." />
);

export const Unavailable = ({ outage }: { outage: Outage }) =>
  outage === "closed" ? (
    <Problem
      icon={<Wrench />}
      title="Closed for maintenance"
      text="Links will work again afterwards."
    />
  ) : (
    <Problem
      icon={<Wrench />}
      title="This can’t be opened right now"
      text="Please try again in a moment."
    />
  );
