import { type ItemDetail, VISIBILITIES, type Visibility, WORK_SANDBOX } from "@keepstuff/core";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { api } from "../../api.ts";
import { ConfirmDialog, CopyButton, Time, VISIBILITY_LABELS } from "../../components/basics.tsx";

const EXPLANATIONS: Record<Visibility, string> = {
  private: "登入後才能查看",
  link: "拿到連結就能看，不會出現在公開清單",
  public: "任何人都能看，會列在公開清單",
};

export function SharingPanel({ item }: { item: ItemDetail }) {
  const [selected, setSelected] = useState<Visibility | null>(null);
  const isPublished = item.latestVersion > 0;

  return (
    <section>
      <h2>誰可以看</h2>
      {!isPublished && <p className="muted">發布第一個版本後才能分享。</p>}
      <fieldset disabled={!isPublished}>
        <legend className="visually-hidden">可見範圍</legend>
        {VISIBILITIES.map((visibility) => (
          <label key={visibility} className="choice">
            <input
              type="radio"
              name="visibility"
              checked={(selected ?? item.visibility) === visibility}
              onChange={() => setSelected(visibility === item.visibility ? null : visibility)}
            />
            <span>
              <strong>{VISIBILITY_LABELS[visibility]}</strong>
              <small>{EXPLANATIONS[visibility]}</small>
            </span>
          </label>
        ))}
      </fieldset>
      {selected && (
        <ShareDialog item={item} visibility={selected} onClose={() => setSelected(null)} />
      )}
      {item.shareUrl && <Links item={item} shareUrl={item.shareUrl} />}
    </section>
  );
}

function Links({ item, shareUrl }: { item: ItemDetail; shareUrl: string }) {
  const fixedUrl = item.versions[0]?.versionUrl;
  return (
    <div className="links">
      <label>
        共同連結（永遠顯示最新版）
        <input readOnly value={shareUrl} onFocus={(event) => event.target.select()} />
      </label>
      <div className="actions">
        <CopyButton text={shareUrl}>複製共同連結</CopyButton>
        <a className="button" href={shareUrl} target="_blank" rel="noreferrer">
          開啟
        </a>
        {fixedUrl && (
          <CopyButton text={embedCode(fixedUrl, item.title)}>
            複製 v{item.latestVersion} 的嵌入碼
          </CopyButton>
        )}
      </div>
    </div>
  );
}

/** Embeds a fixed version, so an article keeps showing what it was written about. */
function embedCode(url: string, title: string): string {
  const safeTitle = title
    .replaceAll("&", "&amp;")
    .replaceAll('"', "&quot;")
    .replaceAll("<", "&lt;");
  return `<iframe src="${url}" title="${safeTitle}" loading="lazy" sandbox="${WORK_SANDBOX}" referrerpolicy="no-referrer" style="width:100%;height:640px;border:0"></iframe>`;
}

type DialogProps = { item: ItemDetail; visibility: Visibility; onClose: () => void };

function ShareDialog({ item, visibility, onClose }: DialogProps) {
  const queryClient = useQueryClient();
  const share = useMutation({
    mutationFn: () => api.share(item.id, visibility, item.latestVersion),
    onSettled: () => queryClient.invalidateQueries(),
    onSuccess: onClose,
  });
  const isFirstShare = item.visibility === "private";

  return (
    <ConfirmDialog
      title={visibility === "private" ? "停止分享？" : `改為「${VISIBILITY_LABELS[visibility]}」？`}
      confirmLabel={visibility === "private" ? "停止分享" : "確認分享"}
      danger={visibility === "private"}
      pending={share.isPending}
      error={share.error}
      onConfirm={() => share.mutate()}
      onClose={onClose}
    >
      {visibility === "private" ? (
        <p>
          共同連結、所有固定版本和已嵌入的網頁都會立即失效，而且<strong>無法恢復</strong>
          。之後再次分享會產生新連結，需要重新傳送和嵌入。
        </p>
      ) : (
        <>
          <p>
            讀者會看到 v{item.latestVersion}
            {item.publishedAt && (
              <>
                （<Time value={item.publishedAt} />）
              </>
            )}
            ，之後發布的新版也會立即出現在同一個連結。
          </p>
          {item.visibility === "public" && (
            <p>公開時的網址和嵌入的網頁會停止運作，並改用一個新的連結。拿到新連結的人才能查看。</p>
          )}
          {isFirstShare && item.versions.length > 1 && (
            <>
              <p>這些舊版也能用固定連結開啟，請確認沒有不該公開的內容：</p>
              <ul className="compact">
                {item.versions.slice(1).map((version) => (
                  <li key={version.version}>
                    v{version.version} · <Time value={version.publishedAt} /> · {version.title}
                  </li>
                ))}
              </ul>
            </>
          )}
        </>
      )}
    </ConfirmDialog>
  );
}
