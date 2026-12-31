import type { ReactNode } from "react";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "./ui/empty.tsx";

type MessageProps = {
  icon: ReactNode;
  title: string;
  text: string;
  /** What to do about it. */
  children?: ReactNode;
  /** It is all there is on the page. */
  alone?: boolean;
};

export function Message({ icon, title, text, children, alone }: MessageProps) {
  return (
    <Empty className="py-14 [@media(height<32rem)]:gap-2 [@media(height<32rem)]:py-2">
      <EmptyHeader>
        <EmptyMedia variant="icon" className="[@media(height<32rem)]:hidden">
          {icon}
        </EmptyMedia>
        <EmptyTitle className="break-anywhere">
          {alone ? <h1>{title}</h1> : <h2>{title}</h2>}
        </EmptyTitle>
        <EmptyDescription>{text}</EmptyDescription>
      </EmptyHeader>
      {children && <EmptyContent>{children}</EmptyContent>}
    </Empty>
  );
}
