import { LogIn, RotateCw, WifiOff } from "lucide-react";
import type { ReactNode } from "react";
import { ApiError } from "../api.ts";
import { Button } from "./ui/button.tsx";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "./ui/empty.tsx";

type MessageProps = { icon: ReactNode; title: string; text: string; children?: ReactNode };

export function Message({ icon, title, text, children }: MessageProps) {
  return (
    <Empty className="py-14 [@media(height<32rem)]:gap-2 [@media(height<32rem)]:py-2">
      <EmptyHeader>
        <EmptyMedia variant="icon" className="[@media(height<32rem)]:hidden">
          {icon}
        </EmptyMedia>
        <EmptyTitle className="break-anywhere">{title}</EmptyTitle>
        <EmptyDescription>{text}</EmptyDescription>
      </EmptyHeader>
      {children && <EmptyContent>{children}</EmptyContent>}
    </Empty>
  );
}

type FailureProps = { error: Error; retry: () => void };

/** No answer from the server, so nothing is claimed about what is there. */
export function Failure({ error, retry }: FailureProps) {
  const code = error instanceof ApiError ? error.code : null;
  if (code === "UNAUTHORIZED") {
    return (
      <Message
        icon={<LogIn />}
        title="Your sign-in has expired"
        text="Reload the page to sign in again."
      >
        <Button variant="outline" onClick={() => location.reload()}>
          <RotateCw />
          Reload
        </Button>
      </Message>
    );
  }
  const unreachable = code === "UNAVAILABLE";
  return (
    <Message
      icon={<WifiOff />}
      title={unreachable ? "KeepStuff can’t be reached" : "Something went wrong"}
      text={unreachable ? "Check your connection, then try again." : error.message}
    >
      <Button variant="outline" onClick={retry}>
        <RotateCw />
        Try again
      </Button>
    </Message>
  );
}
