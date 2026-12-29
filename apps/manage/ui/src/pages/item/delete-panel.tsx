import type { ItemDetail } from "@keepstuff/core";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useLocation } from "wouter";
import { api } from "../../api.ts";
import { ConfirmDialog, VISIBILITY_LABELS } from "../../components/basics.tsx";

export function DeletePanel({ item }: { item: ItemDetail }) {
  const [isOpen, setIsOpen] = useState(false);
  return (
    <section>
      <h2>刪除作品</h2>
      <p className="muted">所有版本、草稿和連結都會停止供應。</p>
      <button type="button" className="danger" onClick={() => setIsOpen(true)}>
        刪除作品…
      </button>
      {isOpen && <DeleteDialog item={item} onClose={() => setIsOpen(false)} />}
    </section>
  );
}

function DeleteDialog({ item, onClose }: { item: ItemDetail; onClose: () => void }) {
  const queryClient = useQueryClient();
  const [, navigate] = useLocation();
  const remove = useMutation({
    mutationFn: () => api.deleteItem(item.id, item.latestVersion, item.draftRevision),
    onSuccess: () => {
      navigate("/");
      queryClient.removeQueries({ queryKey: ["item", item.id] });
      return queryClient.invalidateQueries({ queryKey: ["items"] });
    },
    // Someone changed the item: show its current state before asking again.
    onError: () => queryClient.invalidateQueries({ queryKey: ["item", item.id] }),
  });
  return (
    <ConfirmDialog
      title={`刪除「${item.title}」？`}
      confirmLabel="刪除作品"
      danger
      pending={remove.isPending}
      error={remove.error}
      onConfirm={() => remove.mutate()}
      onClose={onClose}
    >
      <dl>
        <dt>ID</dt>
        <dd>{item.id}（刪除後不能再使用）</dd>
        <dt>可見範圍</dt>
        <dd>{VISIBILITY_LABELS[item.visibility]}</dd>
        <dt>版本</dt>
        <dd>{item.versions.length} 個</dd>
        <dt>未發布的草稿</dt>
        <dd>{item.hasUnpublishedChanges ? "有" : "無"}</dd>
      </dl>
      <p>
        已分享的連結和嵌入會立即失效。刪除後無法自行復原。私有檔案保留 30
        天後清除，備份中的副本依備份期限保留。
      </p>
    </ConfirmDialog>
  );
}
