import type { ItemDetail, PreviewTarget } from "@keepstuff/core";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Link } from "wouter";
import { ApiError, api } from "../api.ts";
import { ErrorMessage, Time, VisibilityBadge } from "../components/basics.tsx";
import { DeletePanel } from "./item/delete-panel.tsx";
import { Preview } from "./item/preview.tsx";
import { SharingPanel } from "./item/sharing-panel.tsx";
import { VersionHistory } from "./item/version-history.tsx";

export function ItemPage({ id }: { id: string }) {
  const { data: item, error } = useQuery({
    queryKey: ["item", id],
    queryFn: () => api.getItem(id),
  });
  // An outage during a refresh must not close a page, or a dialog, that is already open.
  const isStale = item && error instanceof ApiError && error.code === "UNAVAILABLE";
  if (error && !isStale) {
    return (
      <>
        <ErrorMessage error={error} />
        <Link href="/">回到作品</Link>
      </>
    );
  }
  return item ? <Item item={item} /> : <p className="muted">載入中…</p>;
}

function Item({ item }: { item: ItemDetail }) {
  // Follows new versions until the owner picks one.
  const [chosen, setChosen] = useState<PreviewTarget | null>(null);
  const latest: PreviewTarget =
    item.latestVersion > 0
      ? { type: "version", number: item.latestVersion }
      : { type: "draft", number: item.draftRevision };
  const shown =
    chosen?.type === "draft"
      ? { type: "draft" as const, number: item.draftRevision }
      : (chosen ?? latest);

  return (
    <article className="item">
      <header>
        <h1>{item.title}</h1>
        <p className="state">
          <VisibilityBadge value={item.visibility} />
          {item.publishedAt ? (
            <span>
              v{item.latestVersion} · <Time value={item.publishedAt} /> 發布
            </span>
          ) : (
            <span>尚未發布</span>
          )}
          {item.hasUnpublishedChanges && item.draftUpdatedAt && (
            <span>
              有未發布的草稿 · <Time value={item.draftUpdatedAt} /> 保存
            </span>
          )}
          <code>{item.id}</code>
        </p>
        {item.summary && <p>{item.summary}</p>}
      </header>
      <Preview item={item} target={shown} onSelect={setChosen} />
      <div className="panels">
        <SharingPanel item={item} />
        <VersionHistory item={item} shown={shown} onPreview={setChosen} />
        <DeletePanel item={item} />
      </div>
    </article>
  );
}
