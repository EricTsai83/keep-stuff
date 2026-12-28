import { managePath } from "@keepstuff/core";
import { useQuery } from "@tanstack/react-query";
import { Fragment } from "react";
import { Link, Redirect, Route, Switch } from "wouter";
import { api } from "./api.ts";
import { ItemPage } from "./pages/item-page.tsx";
import { LibraryPage } from "./pages/library-page.tsx";
import { SettingsPage } from "./pages/settings-page.tsx";

export function App() {
  return (
    <>
      <header className="top">
        <Link href="/" className="brand">
          <picture>
            <source
              media="(max-width: 480px)"
              srcSet="/_keepstuff/icon.svg"
              width="32"
              height="32"
            />
            <img src="/_keepstuff/logo.svg" alt="KeepStuff" width="138" height="32" />
          </picture>
        </Link>
        <nav>
          <Link href="/" className={(active) => (active ? "active" : "")}>
            作品
          </Link>
          <Link href="/settings" className={(active) => (active ? "active" : "")}>
            設定
          </Link>
          <a href="/explore/">公開清單</a>
        </nav>
      </header>
      <SystemNotice />
      <main>
        <Switch>
          <Route path="/" component={LibraryPage} />
          <Route path="/artifact/:id">{({ id }) => <ItemPage key={id} id={id} />}</Route>
          {/* The address of this page until v0.6. Old bookmarks and conversations still use it. */}
          <Route path="/items/:id">{({ id }) => <Redirect to={managePath(id)} replace />}</Route>
          <Route path="/settings" component={SettingsPage} />
          <Route>
            <h1>找不到這個頁面</h1>
            <Link href="/">回到作品</Link>
          </Route>
        </Switch>
      </main>
    </>
  );
}

/** Conditions the owner should know about on every page. One never hides another. */
function SystemNotice() {
  const { data } = useQuery({
    queryKey: ["system"],
    queryFn: api.getSystem,
    staleTime: 60_000,
    refetchInterval: 5 * 60_000,
  });
  if (!data) return null;
  return (
    <>
      {data.maintenance && (
        <p className="notice">維護模式已開啟。讀者看不到作品，也無法發布或修改。</p>
      )}
      {data.cleanupProblem === "DATABASE_BEHIND" && (
        <p className="notice">
          資料庫缺少備份紀錄中的內容，已停止分享的作品可能重新出現。清理工作已暫停，請依部署文件「還原」一節重建。
        </p>
      )}
      {data.missingFiles > 0 && (
        <p className="notice">
          有 {data.missingFiles} 個檔案遺失，部分作品無法正常開啟：
          <ItemLinks ids={data.damagedItems} />
          。處理方式見部署文件「還原」一節。
        </p>
      )}
      {data.pendingRecords > 0 && (
        <p className="notice">
          有 {data.pendingRecords} 筆備份紀錄待完成，系統會每小時重試。完成前請勿還原資料庫。
        </p>
      )}
    </>
  );
}

const ItemLinks = ({ ids }: { ids: readonly string[] }) =>
  ids.map((id, i) => (
    <Fragment key={id}>
      {i > 0 && "、"}
      <Link href={managePath(id)}>{id}</Link>
    </Fragment>
  ));
