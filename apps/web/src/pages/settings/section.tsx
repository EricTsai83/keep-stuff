import type { ReactNode } from "react";

type SectionProps = { title: string; text?: ReactNode; action?: ReactNode; children?: ReactNode };

export function Section({ title, text, action, children }: SectionProps) {
  return (
    <section>
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
        <div className="min-w-0 flex-1 basis-44">
          <h2 className="font-medium">{title}</h2>
          {text && <p className="mt-0.5 text-muted-foreground">{text}</p>}
        </div>
        {action}
      </div>
      {children && <div className="mt-4">{children}</div>}
    </section>
  );
}
