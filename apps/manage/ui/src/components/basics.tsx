import type { Visibility } from "@keepstuff/core";
import { type ReactNode, useEffect, useRef, useState } from "react";

const dateTime = new Intl.DateTimeFormat("sv-SE", { dateStyle: "short", timeStyle: "short" });

/** A stored UTC time, shown in the viewer's own time zone. */
export function Time({ value }: { value: string }) {
  return (
    <time dateTime={value} title={value}>
      {dateTime.format(new Date(value))}
    </time>
  );
}

export const VISIBILITY_LABELS: Record<Visibility, string> = {
  private: "只有自己",
  link: "知道連結的人",
  public: "公開",
};

export function VisibilityBadge({ value }: { value: Visibility }) {
  return <span className={`badge ${value}`}>{VISIBILITY_LABELS[value]}</span>;
}

export function ErrorMessage({ error }: { error: Error | null }) {
  return error ? (
    <p className="error" role="alert">
      {error.message}
    </p>
  ) : null;
}

export function CopyButton({ text, children }: { text: string; children: ReactNode }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 2000);
    return () => clearTimeout(timer);
  }, [copied]);
  const copy = () => navigator.clipboard.writeText(text).then(() => setCopied(true));
  return (
    <button type="button" onClick={copy} aria-live="polite">
      {copied ? "已複製" : children}
    </button>
  );
}

type DialogProps = {
  title: string;
  confirmLabel: string;
  danger?: boolean;
  pending: boolean;
  error: Error | null;
  onConfirm: () => void;
  onClose: () => void;
  children: ReactNode;
};

/** A modal question. Closing it in any way changes nothing. */
export function ConfirmDialog(props: DialogProps) {
  const { title, confirmLabel, danger, pending, error, onConfirm, onClose, children } = props;
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => dialog.current?.showModal(), []);
  return (
    <dialog ref={dialog} onClose={onClose} aria-labelledby="dialog-title">
      <h2 id="dialog-title">{title}</h2>
      {children}
      <ErrorMessage error={error} />
      <div className="actions">
        <button type="button" onClick={() => dialog.current?.close()}>
          取消
        </button>
        <button
          type="button"
          className={danger ? "danger" : "primary"}
          disabled={pending}
          onClick={onConfirm}
        >
          {pending ? "處理中…" : confirmLabel}
        </button>
      </div>
    </dialog>
  );
}
