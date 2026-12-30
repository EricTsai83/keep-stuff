import { cn } from "cn";
import { CircleCheck, TriangleAlert } from "lucide-react";
import { Command } from "../../components/copy.tsx";
import { problemsOf } from "../../components/health.tsx";
import { Failure } from "../../components/message.tsx";
import { Line } from "../../components/placeholder.tsx";
import { moment } from "../../library.ts";
import { useSystem } from "../../queries.ts";
import { Section } from "./section.tsx";

/** Sizes as people read them. Files of deleted pages stay for 30 days and count as well. */
const size = (bytes: number) =>
  bytes < 1_000_000
    ? `${Math.ceil(bytes / 1000)} kB`
    : bytes < 1_000_000_000
      ? `${(bytes / 1_000_000).toFixed(1)} MB`
      : `${(bytes / 1_000_000_000).toFixed(1)} GB`;
const at = (iso: string | null) => (iso ? moment(iso) : "Not yet");

export function System() {
  const { data, error, refetch } = useSystem();
  const loading = !data;
  const all = problemsOf(data);
  // The urgent ones are already at the top of the page.
  const problems = all.filter(({ everywhere }) => !everywhere);
  const facts = [
    ["Items", data?.items],
    ["Versions", data?.versions],
    ["Storage used", data && size(data.storedBytes)],
    ["Last backup", data && at(data.lastBackupAt)],
    ["Last hourly check", data && at(data.lastMaintenanceAt)],
    ["Missing files", data?.missingFiles],
  ] as const;
  if (error && !data) {
    return (
      <Section title="System">
        <div className="rounded-lg border">
          <Failure error={error} retry={() => refetch()} />
          <p className="border-t px-4 py-3 text-center text-muted-foreground">
            If you have just restored the database, run{" "}
            <code className="font-mono text-[0.8125rem]">pnpm release --maintenance</code> once
            more.
          </p>
        </div>
      </Section>
    );
  }
  return (
    <Section title="System">
      <div className="rounded-lg border">
        {loading && (
          <div role="status" aria-label="Loading" className="border-b px-4 py-3">
            <Line className="w-72 max-w-full" />
            {/* Where the sentence that follows needs a second line. */}
            <span className="min-[26rem]:hidden">
              <Line className="w-32" />
            </span>
          </div>
        )}
        {all.length === 0 && !loading && (
          <p className="flex gap-2.5 border-b px-4 py-3">
            <CircleCheck className="mt-0.5 size-4 shrink-0 text-success" />
            {data?.items === 0
              ? "Everything is working."
              : "Everything is working, and the backup is up to date."}
          </p>
        )}
        {problems.map(({ name, title, text, command }) => (
          <div key={name} className="flex gap-2.5 border-b px-4 py-3">
            <TriangleAlert className="mt-0.5 size-4 shrink-0 text-warning" />
            <div className="flex min-w-0 flex-1 flex-col gap-2.5">
              <p>
                <strong className="font-medium">{title}</strong> {text}
              </p>
              {command && <Command>{command}</Command>}
            </div>
          </div>
        ))}
        <dl className="grid gap-x-10 px-4 py-2 two:grid-cols-2">
          {facts.map(([name, value]) => (
            <div key={name} className="flex min-h-8.5 items-baseline justify-between gap-4 py-1.5">
              <dt className="text-muted-foreground">{name}</dt>
              <dd className={cn("fact", loading && "self-center")}>
                {loading ? <Line className="w-20" /> : value}
              </dd>
            </div>
          ))}
        </dl>
      </div>
    </Section>
  );
}
