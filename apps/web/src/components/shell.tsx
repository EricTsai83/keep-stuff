import { cn } from "cn";
import type { ReactNode, RefObject } from "react";
import { Header, SystemNotice } from "./header.tsx";

type Props = {
  children: ReactNode;
  /** Something covers the page on a narrow screen, and scrolls on its own. */
  hideHeader?: boolean;
  self?: RefObject<HTMLDivElement | null>;
};

/** What every page has around it. */
export function Shell({ children, hideHeader, self }: Props) {
  return (
    <div
      ref={self}
      data-scroll
      data-fades=""
      className={cn(
        "fixed inset-0 flex flex-col bg-side",
        !hideHeader &&
          "small:overflow-auto small:*:shrink-0 small:has-[>.sticky]:[--fade-bottom-most:0px]",
      )}
    >
      <div className={hideHeader ? "contents max-two:hidden" : "contents"}>
        <Header />
      </div>
      <SystemNotice at="top" along={!hideHeader} />
      {children}
      <SystemNotice at="bottom" along={!hideHeader} />
    </div>
  );
}
