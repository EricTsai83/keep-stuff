import type { SystemStatus } from "@keepstuff/core";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { ApiError, api, type RebuildStep } from "../../api.ts";
import { ErrorMessage, Time } from "../../components/basics.tsx";

const BACKUP_WARNING_MS = 2 * 24 * 60 * 60 * 1000;
/** The scheduled work runs every hour. */
const SCHEDULE_WARNING_MS = 3 * 60 * 60 * 1000;

export function SystemPanel() {
  const { data, error } = useQuery({ queryKey: ["system"], queryFn: api.getSystem });
  return (
    <section>
      <h2>系統狀態</h2>
      <ErrorMessage error={error} />
      {error && !data && (
        <p>
          剛還原過資料庫時，請先再執行一次 <code>pnpm release --maintenance</code>
          ，補上資料表的變更。
        </p>
      )}
      {data && <Status status={data} />}
      {data?.maintenance && <Rebuild />}
    </section>
  );
}

function Status({ status }: { status: SystemStatus }) {
  const { lastBackupAt, lastMaintenanceAt } = status;
  const isOverdue = !lastBackupAt || Date.now() - Date.parse(lastBackupAt) > BACKUP_WARNING_MS;
  const hasStopped =
    !status.maintenance &&
    lastMaintenanceAt !== null &&
    Date.now() - Date.parse(lastMaintenanceAt) > SCHEDULE_WARNING_MS;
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
        <dt>遺失的檔案</dt>
        <dd>{status.missingFiles}</dd>
        <dt>上次排程工作</dt>
        <dd>{lastMaintenanceAt ? <Time value={lastMaintenanceAt} /> : "尚未執行"}</dd>
        <dt>上次異地備份</dt>
        <dd>{lastBackupAt ? <Time value={lastBackupAt} /> : "從未備份"}</dd>
      </dl>
      {hasStopped && (
        <p className="error">每小時的排程工作已停止，請查看 Cloudflare 的 Workers Logs。</p>
      )}
      {status.cleanupProblem === "FAILED" && (
        <p className="error">
          上次清理工作沒有完成，明天會重試。原因在 Cloudflare 的 Workers Logs。
        </p>
      )}
      {isOverdue && (
        <p className="error">
          超過兩天沒有異地備份。請執行 <code>keepstuff export --out ./backup</code>。
        </p>
      )}
    </>
  );
}

const PHASE_LABELS: Record<RebuildStep["phase"], string> = {
  revocations: "停用已撤銷的 token",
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
      const conflicts: string[] = [];
      let processed = 0;
      let cursor: string | null = null;
      do {
        const step: RebuildStep = await api.rebuild(cursor);
        processed += step.processed;
        missing.push(...step.missingFiles);
        conflicts.push(...step.conflicts);
        setProgress(`${PHASE_LABELS[step.phase]}，已處理 ${processed} 筆`);
        cursor = step.nextCursor;
      } while (cursor);
      return { missing, conflicts };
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
          ? rebuild.data.missing.length === 0
            ? "重建完成，所有檔案都在。確認內容後即可關閉維護模式。"
            : `重建完成，但缺少 ${rebuild.data.missing.length} 個檔案。請從異地備份匯入後再關閉維護模式。`
          : progress}
      </p>
      {rebuild.isSuccess && rebuild.data.conflicts.length > 0 && (
        <p className="error">
          這些版本沒有還原，因為版本號已用於其他內容：
          {rebuild.data.conflicts.join("、")}
          。這些作品保留目前的內容，不會因還原而對更多人開放。處理方式見部署文件「還原」一節。
        </p>
      )}
      {rebuild.error instanceof ApiError && rebuild.error.code === "VERSION_CONFLICT" ? (
        <p className="error" role="alert">
          這次重建已經結束，或被另一次重建取代。如果沒有其他重建正在進行，請再執行一次確認結果。
        </p>
      ) : (
        <ErrorMessage error={rebuild.error} />
      )}
      {rebuild.error instanceof ApiError && rebuild.error.code === "INTERNAL" && (
        <p className="muted">
          <code>{rebuild.error.detail}</code>。處理方式見部署文件「還原」一節。
        </p>
      )}
    </div>
  );
}
