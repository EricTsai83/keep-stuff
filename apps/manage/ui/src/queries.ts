import {
  type ItemDetail,
  type ItemSummary,
  PREVIEW_LIFETIME_SECONDS,
  type PreviewTarget,
  type PublishResult,
  type ShareResult,
  type VersionSummary,
} from "@keepstuff/core";
import { QueryClient, queryOptions, useQuery } from "@tanstack/react-query";
import { useEffect, useRef } from "react";
import { ApiError, api } from "./api.ts";

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 10_000,
      // Only an outage is worth another try. Every other answer would be the same.
      retry: (failures, error) =>
        failures < 2 && !(error instanceof ApiError && error.code !== "UNAVAILABLE"),
    },
  },
});

const ITEMS = queryOptions({
  queryKey: ["items"],
  queryFn: ({ signal }) => api.listItems(signal),
});
export const useItems = () => useQuery(ITEMS);
/** What the list said about an item, without asking for the whole library. */
export const useListed = (id: string) =>
  useQuery({ ...ITEMS, enabled: false }).data?.find((item) => item.id === id);

export const useItem = (id: string | null) =>
  useQuery({
    queryKey: ["item", id],
    queryFn: () => api.getItem(id as string),
    enabled: id !== null,
  });

export const useTokens = () => useQuery({ queryKey: ["tokens"], queryFn: api.listTokens });

export const useSystem = () =>
  useQuery({
    queryKey: ["system"],
    queryFn: api.getSystem,
    staleTime: 60_000,
    refetchInterval: 5 * 60_000,
  });

/** While it is on, readers see nothing, and the owner can only stop sharing. */
export const useMaintenance = () => useSystem().data?.maintenance ?? false;

/** Get a new address shortly before the current one expires. */
const PREVIEW_MS = (PREVIEW_LIFETIME_SECONDS - 5 * 60) * 1000;

/** The address of a version or draft that only works for a while, and needs no sign-in. */
export function usePreview(id: string, target: PreviewTarget, options: { on: boolean }) {
  const { data, isStale, isFetching, ...rest } = useQuery({
    queryKey: ["preview", id, target.type, target.number],
    queryFn: () => api.createPreview(id, target),
    enabled: options.on,
    staleTime: PREVIEW_MS,
    refetchInterval: PREVIEW_MS,
  });
  // One from long ago may not work any more, so it is not worth a try while another is on its way.
  return { ...rest, url: isStale && isFetching ? undefined : data?.url };
}

/**
 * After a change, and when someone else changed something. Previews stay: a version never changes,
 * and a new address would load the page again.
 */
export const refresh = () =>
  Promise.all(
    ["items", "item", "system"].map((name) => queryClient.invalidateQueries({ queryKey: [name] })),
  );

/** The page is gone, so nothing should ask for it again. */
export function forget(id: string) {
  queryClient.setQueryData<ItemSummary[]>(["items"], (all) =>
    all?.filter((item) => item.id !== id),
  );
  queryClient.removeQueries({ queryKey: ["item", id] });
  queryClient.removeQueries({ queryKey: ["preview", id] });
  return refresh();
}

const isShareNewer = (one: ItemSummary, other: ItemSummary) =>
  (one.sharingRevision ?? 0) > (other.sharingRevision ?? 0);
/** Whether `one` says something that `other` does not know yet. */
const isNewer = (one: ItemSummary, other: ItemSummary) =>
  one.updatedAt > other.updatedAt || isShareNewer(one, other);

/** The list and the item are fetched on their own, so either can be the newer one. */
function newest(summary: ItemSummary | undefined, detail: ItemDetail | undefined) {
  if (!summary || !detail) return detail ?? summary;
  const latest = summary.updatedAt > detail.updatedAt ? summary : detail;
  // Sharing does not count as an update of the page. It has a number of its own.
  const { visibility, sharingRevision, shareUrl } = isShareNewer(summary, detail)
    ? summary
    : detail;
  return { ...latest, visibility, sharingRevision, shareUrl };
}

/** Everything that is known about an item, and what is behind and has to be asked for again. */
export function together(summary: ItemSummary | undefined, detail: ItemDetail | undefined) {
  const item = newest(summary, detail);
  const isOutdated = !!detail && !!item && detail.sharingRevision !== item.sharingRevision;
  /** Without versions that are only in the list so far. */
  const isComplete = !!detail && detail.latestVersion === item?.latestVersion;
  return {
    item,
    // A version stays what it is, but its link may not work any more.
    versions: isOutdated
      ? detail.versions.map((version) => ({ ...version, versionUrl: null }))
      : detail?.versions,
    isComplete,
    itemBehind: !!detail && (!isComplete || isOutdated) && item,
    listBehind: !!summary && !!item && isNewer(item, summary) && item,
  };
}

/** Asks again for what is older than `known`, but only once, as it may stay that way. */
export function useCatchUp(
  known: ItemSummary | false | undefined,
  { isFetching, refetch }: { isFetching: boolean; refetch: () => unknown },
) {
  const state = known && `${known.id} ${known.updatedAt} ${known.sharingRevision}`;
  const asked = useRef<typeof state>(false);
  useEffect(() => {
    if (!state || isFetching || asked.current === state) return;
    asked.current = state;
    refetch();
  }, [state, isFetching, refetch]);
}

/** Writes down what a change has brought. Asking for it afterwards may fail. */
function settle(id: string, known: Partial<ItemSummary>, versions: ItemDetail["versions"] | null) {
  queryClient.setQueryData<ItemSummary[]>(["items"], (all) =>
    all?.map((item) => (item.id === id ? { ...item, ...known } : item)),
  );
  queryClient.setQueryData<ItemDetail>(
    ["item", id],
    (item) => item && { ...item, ...known, versions: versions ?? item.versions },
  );
}

const versionsOf = (id: string) =>
  queryClient.getQueryData<ItemDetail>(["item", id])?.versions ?? null;

export async function shared(result: ShareResult) {
  const { id, visibility, shareUrl, sharingRevision, versionUrl } = result;
  // The links of the others come with the next answer.
  const versions = versionsOf(id)?.map((one, i) => ({ ...one, versionUrl: i ? null : versionUrl }));
  settle(id, { visibility, shareUrl, sharingRevision }, versions ?? null);
  await refresh();
}

export async function restored(old: VersionSummary, result: PublishResult) {
  const { id, version, publishedAt, versionUrl } = result;
  const { title } = old;
  const versions = versionsOf(id);
  settle(
    id,
    {
      ...{ title, publishedAt, latestVersion: version, updatedAt: publishedAt },
      ...{ hasUnpublishedChanges: false, draft: undefined },
    },
    versions && [{ ...old, version, publishedAt, versionUrl }, ...versions],
  );
  await refresh();
}
