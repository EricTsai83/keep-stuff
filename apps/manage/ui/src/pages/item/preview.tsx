import {
  type ItemDetail,
  PREVIEW_LIFETIME_SECONDS,
  type PreviewTarget,
  WORK_SANDBOX,
} from "@keepstuff/core";
import { useQuery } from "@tanstack/react-query";
import { api } from "../../api.ts";
import { ErrorMessage } from "../../components/basics.tsx";

/** Get a new address shortly before the current one expires. */
const REFRESH_MS = (PREVIEW_LIFETIME_SECONDS - 5 * 60) * 1000;

type Props = {
  item: ItemDetail;
  target: PreviewTarget;
  onSelect: (target: PreviewTarget) => void;
};

export function Preview({ item, target, onSelect }: Props) {
  const preview = useQuery({
    queryKey: ["preview", item.id, target.type, target.number],
    queryFn: () => api.createPreview(item.id, target),
    staleTime: REFRESH_MS,
    refetchInterval: REFRESH_MS,
  });
  const label = target.type === "draft" ? "草稿" : `v${target.number}`;
  const canCompareDraft = item.latestVersion > 0 && item.hasUnpublishedChanges;

  return (
    <section className="preview" aria-label="預覽">
      <div className="toolbar">
        <strong>正在預覽 {label}</strong>
        {canCompareDraft && target.type === "version" && (
          <button
            type="button"
            onClick={() => onSelect({ type: "draft", number: item.draftRevision })}
          >
            改看草稿
          </button>
        )}
        {item.latestVersion > 0 &&
          (target.type === "draft" || target.number !== item.latestVersion) && (
            <button
              type="button"
              onClick={() => onSelect({ type: "version", number: item.latestVersion })}
            >
              改看最新版 v{item.latestVersion}
            </button>
          )}
      </div>
      <ErrorMessage error={preview.error} />
      {preview.data ? (
        <iframe
          key={preview.data.url}
          src={preview.data.url}
          title={`${item.title}（${label}）`}
          sandbox={WORK_SANDBOX}
          referrerPolicy="no-referrer"
        />
      ) : (
        <div className="placeholder" />
      )}
    </section>
  );
}
