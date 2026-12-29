import type { ApiTokenSummary, Scope } from "@keepstuff/core";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { type SubmitEvent, useState } from "react";
import { api } from "../../api.ts";
import { ConfirmDialog, CopyButton, ErrorMessage, Time } from "../../components/basics.tsx";

const SCOPE_LABELS: Record<Scope, { name: string; explanation: string }> = {
  read: { name: "讀取", explanation: "查找、下載作品，以及匯出備份" },
  write: { name: "保存草稿", explanation: "新增和更新私有草稿" },
  publish: { name: "發布", explanation: "新增版本。已分享的作品會立即更新" },
  share: { name: "變更分享", explanation: "讓別人看到作品。建議自己在這裡操作" },
  restore: {
    name: "匯入備份",
    explanation:
      "匯入的作品都會停止分享。請一併勾選「讀取」「保存草稿」，只在維護模式使用，完成後請撤銷",
  },
};
const SCOPE_ORDER = Object.keys(SCOPE_LABELS) as Scope[];
const DEFAULT_SCOPES: Scope[] = ["read", "write", "publish"];

export function TokensPanel() {
  const { data, error } = useQuery({ queryKey: ["tokens"], queryFn: api.listTokens });
  const [revoking, setRevoking] = useState<ApiTokenSummary | null>(null);
  return (
    <section>
      <h2>API token</h2>
      <p className="muted">每個 AI 或裝置各用一個，不用時可以單獨撤銷。</p>
      <ErrorMessage error={error} />
      <ul className="tokens">
        {data?.tokens.map((token) => (
          <li key={token.id}>
            <div>
              <strong>{token.name}</strong>
              <p className="muted">
                {token.scopes.map((scope) => SCOPE_LABELS[scope].name).join("、")} ·{" "}
                {token.lastUsedAt ? (
                  <>
                    最近使用 <Time value={token.lastUsedAt} />
                  </>
                ) : (
                  "尚未使用"
                )}
              </p>
            </div>
            <button type="button" onClick={() => setRevoking(token)}>
              撤銷
            </button>
          </li>
        ))}
      </ul>
      <CreateToken />
      {revoking && <RevokeDialog token={revoking} onClose={() => setRevoking(null)} />}
    </section>
  );
}

function CreateToken() {
  const queryClient = useQueryClient();
  const [name, setName] = useState("");
  const [scopes, setScopes] = useState(DEFAULT_SCOPES);
  const create = useMutation({
    mutationFn: () => api.createToken(name.trim(), scopes),
    onSuccess: () => {
      setName("");
      setScopes(DEFAULT_SCOPES);
      return queryClient.invalidateQueries({ queryKey: ["tokens"] });
    },
  });
  const submit = (event: SubmitEvent) => {
    event.preventDefault();
    create.mutate();
  };
  const toggle = (scope: Scope) =>
    setScopes((current) =>
      current.includes(scope) ? current.filter((value) => value !== scope) : [...current, scope],
    );

  return (
    <form onSubmit={submit}>
      <h3>建立 token</h3>
      <label>
        名稱
        <input
          value={name}
          onChange={(event) => setName(event.target.value)}
          placeholder="例如：MacBook 的 Codex"
          maxLength={80}
          required
        />
      </label>
      <fieldset>
        <legend>權限</legend>
        {SCOPE_ORDER.map((scope) => (
          <label key={scope} className="choice">
            <input
              type="checkbox"
              checked={scopes.includes(scope)}
              onChange={() => toggle(scope)}
            />
            <span>
              <strong>{SCOPE_LABELS[scope].name}</strong>
              <small>{SCOPE_LABELS[scope].explanation}</small>
            </span>
          </label>
        ))}
      </fieldset>
      <button type="submit" className="primary" disabled={create.isPending || scopes.length === 0}>
        建立 token
      </button>
      <ErrorMessage error={create.error} />
      {create.data && (
        <div className="secret" role="status">
          <p>
            <strong>現在就複製，離開後無法再次查看。</strong>
          </p>
          <code>{create.data.token}</code>
          <CopyButton text={create.data.token}>複製 token</CopyButton>
          <p className="muted">接著在終端機執行：</p>
          <pre>keepstuff login --url {location.origin}</pre>
        </div>
      )}
    </form>
  );
}

function RevokeDialog({ token, onClose }: { token: ApiTokenSummary; onClose: () => void }) {
  const queryClient = useQueryClient();
  const revoke = useMutation({
    mutationFn: () => api.revokeToken(token.id),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ["tokens"] });
      onClose();
    },
  });
  return (
    <ConfirmDialog
      title={`撤銷「${token.name}」？`}
      confirmLabel="撤銷"
      danger
      pending={revoke.isPending}
      error={revoke.error}
      onConfirm={() => revoke.mutate()}
      onClose={onClose}
    >
      <p>使用這個 token 的 AI 或裝置會立即失去存取權。</p>
    </ConfirmDialog>
  );
}
