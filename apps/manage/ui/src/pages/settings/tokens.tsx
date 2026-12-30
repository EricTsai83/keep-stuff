import type { ApiTokenSummary } from "@keepstuff/core";
import { Plus } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { api } from "../../api.ts";
import { Confirm, type Question } from "../../components/confirm.tsx";
import { Failure } from "../../components/message.tsx";
import { Line } from "../../components/placeholder.tsx";
import { Button } from "../../components/ui/button.tsx";
import { inline, SCOPES } from "../../library.ts";
import { queryClient, useTokens } from "../../queries.ts";
import { NewToken } from "./new-token.tsx";
import { Section } from "./section.tsx";

const reload = () => queryClient.invalidateQueries({ queryKey: ["tokens"] });

/** The access tokens, and what to do with them. */
export function Tokens() {
  const { data, error, isPending, refetch } = useTokens();
  const tokens = data?.tokens ?? [];
  const [creating, setCreating] = useState(false);
  const [question, setQuestion] = useState<Question | null>(null);
  const revoke = (token: ApiTokenSummary) => {
    const at = tokens.indexOf(token);
    setQuestion({
      title: `Revoke “${token.name}”?`,
      body: "It can’t sign in any more, starting now. Pages it published stay as they are.",
      confirm: "Revoke",
      busy: "Revoking…",
      danger: true,
      rest: () => {
        const others = document.querySelectorAll<HTMLElement>("[data-revoke]");
        return others[Math.min(at, others.length - 1)] ?? document.getElementById("new-token");
      },
      act: async () => {
        await api.revokeToken(token.id);
        await reload();
      },
      done: () => toast.success(`Revoked: “${token.name}”`),
      refresh: reload,
    });
  };
  return (
    <Section
      title="Access tokens"
      text="Give every agent or device its own, so you can revoke one without the others."
      action={
        <Button
          id="new-token"
          variant="outline"
          disabled={!data}
          onClick={() => {
            toast.dismiss();
            setCreating(true);
          }}
        >
          <Plus />
          New token
        </Button>
      }
    >
      {error && !data ? (
        <div className="rounded-lg border">
          <Failure error={error} retry={() => refetch()} />
        </div>
      ) : isPending ? (
        <div role="status" aria-label="Loading" className="divide-y rounded-lg border">
          {[0, 1, 2].map((i) => (
            <div key={i} className="py-3 pr-2 pl-4">
              <Line className="w-40" />
              <span className="mt-0.5 block">
                <Line small className="w-64 max-w-[80%]" />
                {/* On phones, most lists of permissions need a second line. */}
                {i < 2 && (
                  <span className="min-[32rem]:hidden">
                    <Line small className="w-32" />
                  </span>
                )}
                {/* And on the smallest ones, yet another. */}
                {i !== 1 && (
                  <span className="min-[22rem]:hidden">
                    <Line small className="w-24" />
                  </span>
                )}
              </span>
            </div>
          ))}
        </div>
      ) : tokens.length === 0 ? (
        <p className="rounded-lg border border-dashed px-4 py-6 text-center text-muted-foreground">
          No tokens yet.
        </p>
      ) : (
        <ul className="divide-y rounded-lg border">
          {tokens.map((token) => (
            <li
              key={token.id}
              className="flex items-center gap-4 py-3 pr-2 pl-4 max-[18rem]:flex-col max-[18rem]:items-start max-[18rem]:gap-1"
            >
              <div className="min-w-0 flex-1">
                <p className="font-medium break-words">{token.name}</p>
                <p className="mt-0.5 text-[0.8125rem] leading-[1.1875rem] text-muted-foreground">
                  {token.scopes.map((scope) => SCOPES[scope].name).join(", ")}
                  <span className="fact leading-none!">
                    {" · "}
                    {token.lastUsedAt && (
                      <span className="min-[18rem]:whitespace-nowrap">
                        Last used {inline(token.lastUsedAt)}
                      </span>
                    )}
                  </span>
                  {!token.lastUsedAt && "Not used yet"}
                </p>
              </div>
              <Button
                variant="ghost"
                data-revoke
                aria-label={`Revoke ${token.name}`}
                className="text-muted-foreground"
                onClick={() => revoke(token)}
              >
                Revoke
              </Button>
            </li>
          ))}
        </ul>
      )}
      <NewToken
        open={creating}
        close={() => setCreating(false)}
        names={tokens.map(({ name }) => name)}
      />
      <Confirm question={question} close={() => setQuestion(null)} />
    </Section>
  );
}
