import type { ItemDetail, PreviewTarget, VersionSummary } from "@keepstuff/core";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { api } from "../../api.ts";
import { ConfirmDialog, CopyButton, Time } from "../../components/basics.tsx";

type Props = {
  item: ItemDetail;
  shown: PreviewTarget;
  onPreview: (target: PreviewTarget | null) => void;
};

export function VersionHistory({ item, shown, onPreview }: Props) {
  const [restoring, setRestoring] = useState<VersionSummary | null>(null);
  if (item.versions.length === 0) return null;

  return (
    <section>
      <h2>版本歷史</h2>
      <ol className="versions">
        {item.versions.map((version) => {
          const isLatest = version.version === item.latestVersion;
          const isShown = shown.type === "version" && shown.number === version.version;
          return (
            <li key={version.version} aria-current={isShown || undefined}>
              <p>
                <strong>v{version.version}</strong> · <Time value={version.publishedAt} />
                {isLatest && <span className="badge">目前版本</span>}
              </p>
              <p className="muted">{version.title}</p>
              <div className="actions">
                <button
                  type="button"
                  disabled={isShown}
                  onClick={() => onPreview({ type: "version", number: version.version })}
                >
                  {isShown ? "預覽中" : "預覽"}
                </button>
                {version.versionUrl && (
                  <CopyButton text={version.versionUrl}>複製固定連結</CopyButton>
                )}
                {!isLatest && (
                  <button type="button" onClick={() => setRestoring(version)}>
                    還原此版本
                  </button>
                )}
              </div>
            </li>
          );
        })}
      </ol>
      {restoring && (
        <RestoreDialog
          item={item}
          version={restoring}
          onRestored={() => onPreview(null)}
          onClose={() => setRestoring(null)}
        />
      )}
    </section>
  );
}

type DialogProps = {
  item: ItemDetail;
  version: VersionSummary;
  onRestored: () => void;
  onClose: () => void;
};

function RestoreDialog({ item, version, onRestored, onClose }: DialogProps) {
  const queryClient = useQueryClient();
  const restore = useMutation({
    mutationFn: () => api.restoreVersion(item.id, version.version, item.latestVersion),
    onSettled: () => queryClient.invalidateQueries(),
    onSuccess: () => {
      onRestored();
      onClose();
    },
  });
  const next = item.latestVersion + 1;
  return (
    <ConfirmDialog
      title={`還原 v${version.version}？`}
      confirmLabel={`發布為 v${next}`}
      pending={restore.isPending}
      error={restore.error}
      onConfirm={() => restore.mutate()}
      onClose={onClose}
    >
      <p>
        v{version.version}（<Time value={version.publishedAt} />
        ）的內容會重新發布成 v{next}。目前的 v{item.latestVersion} 會保留在歷史中。
      </p>
      {item.visibility !== "private" && <p>這件作品正在分享，讀者會立即看到還原後的內容。</p>}
    </ConfirmDialog>
  );
}
