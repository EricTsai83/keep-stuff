import { type ItemSummary, managePath } from "@keepstuff/core";
import { keepPreviousData, useInfiniteQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { Link } from "wouter";
import { api } from "../api.ts";
import { ErrorMessage, Time, VisibilityBadge } from "../components/basics.tsx";

const SEARCH_DELAY_MS = 200;

export function LibraryPage() {
  const [search, setSearch] = useState("");
  const query = useSettled(search.trim(), SEARCH_DELAY_MS);
  const items = useInfiniteQuery({
    queryKey: ["items", query],
    queryFn: ({ pageParam, signal }) => api.listItems(query, pageParam, signal),
    initialPageParam: null as string | null,
    getNextPageParam: (page) => page.nextCursor,
    placeholderData: keepPreviousData,
  });
  const list = items.data?.pages.flatMap((page) => page.items) ?? [];

  return (
    <>
      <h1>作品</h1>
      <label className="search">
        <span>搜尋</span>
        <input
          type="search"
          value={search}
          onChange={(event) => setSearch(event.target.value)}
          placeholder="標題、摘要、標籤或 ID"
        />
      </label>
      <ErrorMessage error={items.error} />
      {items.isPending && <p className="muted">載入中…</p>}
      {items.isSuccess && list.length === 0 && (query ? <p>沒有符合的作品。</p> : <FirstSteps />)}
      <ul className="items" aria-label="作品清單">
        {list.map((item) => (
          <ItemRow key={item.id} item={item} />
        ))}
      </ul>
      {items.hasNextPage && (
        <button
          type="button"
          disabled={items.isFetchingNextPage}
          onClick={() => items.fetchNextPage()}
        >
          顯示更多
        </button>
      )}
    </>
  );
}

/** Follows a value once it stops changing, so that typing does not send a search per letter. */
function useSettled(value: string, delay: number): string {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(value), delay);
    return () => clearTimeout(timer);
  }, [value, delay]);
  return settled;
}

function ItemRow({ item }: { item: ItemSummary }) {
  return (
    <li>
      <div>
        {/* A shared item opens at the address that readers use, ready to be passed on. */}
        {item.shareUrl ? (
          <a href={item.shareUrl} className="title">
            {item.title}
          </a>
        ) : (
          <Link href={managePath(item.id)} className="title">
            {item.title}
          </Link>
        )}
        {item.summary && <p>{item.summary}</p>}
        {item.tags.length > 0 && (
          <p className="muted">{item.tags.map((tag) => `#${tag}`).join(" ")}</p>
        )}
      </div>
      <div className="state">
        <VisibilityBadge value={item.visibility} />
        {item.publishedAt && (
          <span>
            v{item.latestVersion} · <Time value={item.publishedAt} />
          </span>
        )}
        {item.hasUnpublishedChanges && item.draftUpdatedAt && (
          <span className="muted">
            草稿 · <Time value={item.draftUpdatedAt} />
          </span>
        )}
      </div>
    </li>
  );
}

function FirstSteps() {
  return (
    <section className="empty">
      <h2>還沒有作品</h2>
      <p>
        先到<Link href="/settings">設定</Link>建立 token，再請你的 AI 保存第一份作品：
      </p>
      <pre>keepstuff publish ./lesson.html</pre>
    </section>
  );
}
