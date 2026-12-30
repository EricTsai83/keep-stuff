import { LogIn, RotateCw, WifiOff } from "lucide-react";
import type { ComponentProps, ReactNode } from "react";
import { ApiError, isUnauthorized } from "../api.ts";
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

/** What to press after an error. Without a sign-in, nothing but signing in again helps. */
export function RetryButton({
  error,
  retry,
  ...rest
}: FailureProps & Omit<ComponentProps<typeof Button>, "onClick">) {
  const isOut = isUnauthorized(error);
  return (
    <Button variant="outline" onClick={isOut ? () => location.reload() : retry} {...rest}>
      <RotateCw />
      {isOut ? "Sign in again" : "Try again"}
    </Button>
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
        <RetryButton error={error} retry={retry} />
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
      <RetryButton error={error} retry={retry} />
    </Message>
  );
}
