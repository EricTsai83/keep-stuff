import {
  type ItemDetail,
  type ItemSummary,
  PREVIEW_LIFETIME_SECONDS,
  type PreviewTarget,
} from "@keepstuff/core";
import { QueryClient, useQuery } from "@tanstack/react-query";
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

export const useItems = () =>
  useQuery({ queryKey: ["items"], queryFn: ({ signal }) => api.listItems(signal) });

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
export const isNewer = (one: ItemSummary, other: ItemSummary) =>
  one.updatedAt > other.updatedAt || isShareNewer(one, other);

/** The list and the item are fetched on their own, so either can be the newer one. */
export function newest(summary: ItemSummary | undefined, detail: ItemDetail | undefined) {
  if (!summary || !detail) return detail ?? summary;
  const latest = summary.updatedAt > detail.updatedAt ? summary : detail;
  // Sharing does not count as an update of the page. It has a number of its own.
  const { visibility, sharingRevision, shareUrl } = isShareNewer(summary, detail)
    ? summary
    : detail;
  return { ...latest, visibility, sharingRevision, shareUrl };
}
