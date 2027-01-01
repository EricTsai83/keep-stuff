import { cn } from "cn";
import { CircleCheck, Inbox, TriangleAlert } from "lucide-react";
import { Failure } from "../../components/failure.tsx";
import { useProblems } from "../../components/health.tsx";
import { Line } from "../../components/placeholder.tsx";
import { useSystem } from "../../queries.ts";
import { moment } from "../../time.ts";
import { Section } from "./section.tsx";
import { size } from "./size.ts";

const at = (iso: string | null) => (iso ? moment(iso) : "Not yet");

export function System() {
  const { data, error, refetch } = useSystem();
  const loading = !data;
  const all = useProblems();
  // The others are in the inbox, or on every page already.
  const problems = all.filter(({ where }) => where === "settings");
  const inInbox = all.some(({ where }) => where === "inbox");
  const facts = [
    ["Pages", data?.items],
    ["Versions", data?.versions],
    // Files of deleted pages stay for 30 days and count as well.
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
        {inInbox && (
          <p className="flex gap-2.5 border-b px-4 py-3">
            <Inbox className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
            Something needs attention. Your inbox says what.
          </p>
        )}
        {problems.map(({ name, title, text }) => (
          <div key={name} className="flex gap-2.5 border-b px-4 py-3">
            <TriangleAlert className="mt-0.5 size-4 shrink-0 text-warning" />
            <p>
              <strong className="font-medium">{title}</strong> {text}
            </p>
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
