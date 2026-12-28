import type { SystemStatus } from "@keepstuff/core";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { api, type RebuildStep } from "../../api.ts";
import { ErrorMessage, Time } from "../../components/basics.tsx";

const BACKUP_WARNING_MS = 2 * 24 * 60 * 60 * 1000;

export function SystemPanel() {
  const { data, error } = useQuery({ queryKey: ["system"], queryFn: api.getSystem });
  return (
    <section>
      <h2>系統狀態</h2>
      <ErrorMessage error={error} />
      {data && <Status status={data} />}
      {data?.maintenance && <Rebuild />}
    </section>
  );
}

function Status({ status }: { status: SystemStatus }) {
  const { lastBackupAt } = status;
  const isOverdue = !lastBackupAt || Date.now() - Date.parse(lastBackupAt) > BACKUP_WARNING_MS;
  return (
    <>
      <dl>
        <dt>作品</dt>
        <dd>{status.items}</dd>
        <dt>版本</dt>
        <dd>{status.versions}</dd>
        <dt>檔案容量</dt>
        <dd>{(status.storedBytes / 1_000_000).toFixed(1)} MB</dd>
        <dt>待完成的備份紀錄</dt>
        <dd>{status.pendingRecords}</dd>
        <dt>上次異地備份</dt>
        <dd>{lastBackupAt ? <Time value={lastBackupAt} /> : "從未備份"}</dd>
      </dl>
      {isOverdue && (
        <p className="error">
          超過兩天沒有異地備份。請執行 <code>keepstuff export --out ./backup</code>。
        </p>
      )}
    </>
  );
}

const PHASE_LABELS: Record<RebuildStep["phase"], string> = {
  deletions: "套用刪除紀錄",
  versions: "重建版本",
  sharing: "重建分享設定",
  files: "檢查檔案",
};

/** Replays the journal, one small step at a time, until nothing is left. */
function Rebuild() {
  const queryClient = useQueryClient();
  const [progress, setProgress] = useState("");
  const rebuild = useMutation({
    mutationFn: async () => {
      const missing: string[] = [];
      let processed = 0;
      let cursor: string | null = null;
      do {
        const step: RebuildStep = await api.rebuild(cursor);
        processed += step.processed;
        missing.push(...step.missingFiles);
        setProgress(`${PHASE_LABELS[step.phase]}，已處理 ${processed} 筆`);
        cursor = step.nextCursor;
      } while (cursor);
      return missing;
    },
    onSuccess: () => queryClient.invalidateQueries(),
  });
  return (
    <div className="rebuild">
      <h3>從備份紀錄重建</h3>
      <p className="muted">還原資料庫後執行。可以重複執行，已刪除的作品不會重新出現。</p>
      <button
        type="button"
        className="primary"
        disabled={rebuild.isPending}
        onClick={() => rebuild.mutate()}
      >
        {rebuild.isPending ? "重建中…" : "開始重建"}
      </button>
      <p role="status">
        {rebuild.isSuccess
          ? rebuild.data.length === 0
            ? "重建完成，所有檔案都在。確認內容後即可關閉維護模式。"
            : `重建完成，但缺少 ${rebuild.data.length} 個檔案。請從異地備份匯入後再關閉維護模式。`
          : progress}
      </p>
      <ErrorMessage error={rebuild.error} />
    </div>
  );
}
