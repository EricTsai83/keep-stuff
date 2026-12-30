import type { ReactNode } from "react";

type SectionProps = { title: string; text?: string; action?: ReactNode; children: ReactNode };

export function Section({ title, text, action, children }: SectionProps) {
  return (
    <section>
      <div className="flex items-start justify-between gap-4 max-[14rem]:flex-col">
        <div>
          <h2 className="font-medium">{title}</h2>
          {text && <p className="mt-0.5 text-muted-foreground">{text}</p>}
        </div>
        {action}
      </div>
      <div className="mt-4">{children}</div>
    </section>
  );
}
