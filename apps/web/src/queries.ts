import {
  type ApiTokenSummary,
  type ItemDetail,
  type ItemSummary,
  type OwnerSession,
  PREVIEW_LIFETIME_SECONDS,
  type PreviewTarget,
  type ShareResult,
  type TrialsStatus,
} from "@keepstuff/core";
import { QueryClient, queryOptions, usePrefetchQuery, useQuery } from "@tanstack/react-query";
import { useEffect, useRef } from "react";
import {
  ApiError,
  api,
  confirmSignIn,
  isForOwner,
  isUnauthorized,
  onReturn,
  turnsSoFar,
} from "./api.ts";

/** Only that is worth another try. Every other answer would be the same. */
const isOutage = (error: unknown) => !(error instanceof ApiError && error.code !== "UNAVAILABLE");
/** What was asked for is not there any more, and will not come back. */
const isOver = (error: unknown) =>
  error instanceof ApiError && ["NOT_FOUND", "ITEM_DELETED", "DRAFT_CONFLICT"].includes(error.code);

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 10_000,
      retry: (failures, error) => failures < 2 && isOutage(error),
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

/**
 * If somebody has left or returned since it was asked, the answer may be from before that. One that
 * nobody waits for any more says nothing at all.
 */
async function askWhoItIs(signal: AbortSignal): Promise<OwnerSession> {
  const turns = turnsSoFar();
  try {
    const session = await api.getSession(signal);
    signal.throwIfAborted();
    if (turns === turnsSoFar()) return session;
  } catch (error) {
    if (signal.aborted || turns === turnsSoFar() || !isUnauthorized(error)) throw error;
  }
  return askWhoItIs(signal);
}

/**
 * Who is signed in stays the same until the page is loaded anew. In another tab somebody else may
 * have signed in since, and what is on screen would not be theirs.
 */
const SESSION = queryOptions({
  queryKey: ["session"],
  queryFn: async ({ signal }) => {
    const session = await askWhoItIs(signal);
    const known = queryClient.getQueryData<OwnerSession>(["session"]);
    if (known && known.guest?.id !== session.guest?.id) location.reload();
    else confirmSignIn();
    return session;
  },
  staleTime: Number.POSITIVE_INFINITY,
  refetchOnWindowFocus: "always",
});
onReturn(() => {
  queryClient.refetchQueries({ queryKey: SESSION.queryKey }, { cancelRefetch: false });
});
export const useSession = () => useQuery(SESSION);
/** Set for everybody but the owner. Everything the owner alone can do is left out then. */
export const useGuest = () => useSession().data?.guest;

export const useTokens = () => useQuery({ queryKey: ["tokens"], queryFn: api.listTokens });

const SYSTEM = queryOptions({
  queryKey: ["system"],
  // Asked together with who is signed in, as nearly always that is the owner.
  queryFn: () =>
    api.getSystem().catch((error: unknown) => {
      if (isForOwner(error)) return null;
      throw error;
    }),
  staleTime: 60_000,
});
export const useSystem = () =>
  useQuery({
    ...SYSTEM,
    refetchInterval: ({ state }) => (state.data === null ? false : 5 * 60_000),
  });

/** On the first visit, asks while the library is being drawn, and not only afterwards. */
export function useLibraryAhead() {
  usePrefetchQuery(ITEMS);
  usePrefetchQuery(SESSION);
  usePrefetchQuery(SYSTEM);
}

/** While it is on, readers see nothing, and the owner can only stop sharing. */
export const useMaintenance = () => useSystem().data?.maintenance ?? false;

/** Get a new address shortly before the current one expires. */
const PREVIEW_MS = (PREVIEW_LIFETIME_SECONDS - 5 * 60) * 1000;
/** In an outage, as the page on screen is about to be cut off. */
const PREVIEW_AGAIN_MS = 60_000;

const previewKey = (id: string, { type, number }: PreviewTarget) => ["preview", id, type, number];

/** The address of a version or draft that only works for a while, and needs no sign-in. */
export function usePreview(id: string, target: PreviewTarget, options: { on: boolean }) {
  const { data, isStale, ...rest } = useQuery({
    queryKey: previewKey(id, target),
    queryFn: () => api.createPreview(id, target),
    enabled: options.on,
    staleTime: PREVIEW_MS,
    refetchOnWindowFocus: ({ state }) => !isOver(state.error),
    refetchInterval: ({ state }) => {
      if (isOver(state.error)) return false;
      if (state.error) return state.data && isOutage(state.error) ? PREVIEW_AGAIN_MS : PREVIEW_MS;
      // Counted from the last one, which `renewPreview` may have got in between.
      const age = state.data ? Date.now() - state.dataUpdatedAt : 0;
      return Math.max(PREVIEW_MS - age, 1000);
    },
  });
  // One from long ago may not work any more, so it is not worth a try while another is on its way,
  // or if there is none.
  const isDoubtful = isStale && (rest.fetchStatus !== "idle" || rest.isError);
  return { ...rest, last: data?.url, url: isDoubtful ? undefined : data?.url };
}

/**
 * An address that works right now, or an error: there may be no connection, and a draft may have been
 * replaced meanwhile.
 */
export async function renewPreview(id: string, target: PreviewTarget, signal: AbortSignal) {
  const preview = await api.createPreview(id, target, signal);
  signal.throwIfAborted();
  const queryKey = previewKey(id, target);
  await queryClient.cancelQueries({ queryKey });
  queryClient.setQueryData(queryKey, preview);
  return preview.url;
}

/** Asks again. An answer that is still on its way may be from before the change, so it is not used. */
async function renew(name: string) {
  const queryKey = [name];
  // The others are asked again anyway, and would lose what was written into them since.
  await queryClient.cancelQueries({ queryKey, predicate: ({ state }) => !state.data });
  const asked = Date.now();
  await queryClient.invalidateQueries({ queryKey });
  // Without a connection nothing was asked, and that is no error.
  return queryClient
    .getQueryCache()
    .findAll({ queryKey, type: "active" })
    .every(({ state }) => state.status === "success" && state.dataUpdatedAt >= asked);
}

/**
 * After a change, and when someone else changed something. Previews stay: a version never changes,
 * and a new address would load the page again. Waits only for the open item, and returns whether it
 * is up to date now.
 */
export function refresh() {
  renew("items");
  renew("system");
  return renew("item");
}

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
function newest(one: ItemSummary, other: ItemSummary): ItemSummary {
  const latest = one.updatedAt > other.updatedAt ? one : other;
  // Sharing does not count as an update of the page. It has a number of its own.
  const { visibility, sharingRevision, shareUrl } = isShareNewer(one, other) ? one : other;
  return { ...latest, visibility, sharingRevision, shareUrl };
}

const isSame = ({ tags }: ItemSummary, other: ItemSummary) =>
  tags.length === other.tags.length && tags.every((tag) => other.tags.includes(tag));

/** Everything that is known about an item, and what is behind and has to be asked for again. */
export function together(summary: ItemSummary | undefined, detail: ItemDetail | undefined) {
  const item = summary && detail ? newest(summary, detail) : (detail ?? summary);
  const isOutdated = !!detail && !!item && detail.sharingRevision !== item.sharingRevision;
  /** Without versions that are only in the list so far. */
  const isComplete = !!detail && detail.latestVersion === item?.latestVersion;
  // Changing the tags is no update, so nothing says which of the two is the newer one.
  const differs =
    !!summary && !!detail && summary.updatedAt === detail.updatedAt && !isSame(summary, detail);
  return {
    item,
    differs: differs && `${detail.id} ${summary.tags.join()} | ${detail.tags.join()}`,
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

/** Asks for both again if the list and the item differ, but only once about the same difference. */
export function useAgreement(differs: string | false, isFetching: boolean) {
  const asked = useRef<string | false>(false);
  useEffect(() => {
    // Most often the other answer is on its way already.
    if (isFetching || asked.current === differs) return;
    asked.current = differs;
    if (differs) refresh();
  }, [differs, isFetching]);
}

/** Writes what is newer about an item into the list, which is fetched on its own. */
function learnRow(known: ItemSummary) {
  queryClient.setQueryData<ItemSummary[]>(["items"], (all) =>
    all?.map((row) =>
      // Only the list knows about the picture.
      row.id === known.id ? { ...newest(row, known), thumbnailUrl: row.thumbnailUrl } : row,
    ),
  );
}

/** Or the row would go on saying who could see the item before. */
export function useRow(known: ItemSummary | false | undefined) {
  useEffect(() => {
    if (known) learnRow(known);
  }, [known]);
}

/**
 * Writes down who can view an item now. Asking for it afterwards may fail or take long, so nothing
 * waits for that. Returns false if a later decision is known already, which then stays.
 */
export function shared(result: ShareResult) {
  const { id, visibility, shareUrl, sharingRevision, latestVersion, versionUrl } = result;
  const detail = queryClient.getQueryData<ItemDetail>(["item", id]);
  const row = queryClient.getQueryData<ItemSummary[]>(["items"])?.find((item) => item.id === id);
  const now = { visibility, shareUrl, sharingRevision };
  const stands = [detail, row].every((item) => !item || !isShareNewer(item, { ...item, ...now }));
  if (row) learnRow({ ...row, ...now });
  if (detail && isShareNewer({ ...detail, ...now }, detail)) {
    // The links of the others come with the next answer.
    const versions = detail.versions.map((one) => ({
      ...one,
      versionUrl: one.version === latestVersion ? versionUrl : null,
    }));
    queryClient.setQueryData<ItemDetail>(["item", id], { ...detail, ...now, versions });
  }
  refresh();
  return stands;
}

/** Whether `one` is the later state. Changing the tags does not count as an update of the page. */
function isLater(one: ItemDetail, other: ItemDetail) {
  if (one.updatedAt !== other.updatedAt) return one.updatedAt > other.updatedAt;
  const [its, others] = [one.tagsRecord?.changedAt ?? "", other.tagsRecord?.changedAt ?? ""];
  // As long as there is only a draft, that is what the tags belong to.
  return its === others ? one.draftRevision > other.draftRevision : its > others;
}

/** Writes down how an item is after a change, as in `shared`. The answers may come in any order. */
export async function changed({ item }: { item: ItemDetail }) {
  // An answer that is still on its way may be from before, also if nobody looks at the item any more.
  await queryClient.cancelQueries({ queryKey: ["item", item.id] });
  const known = queryClient.getQueryData<ItemDetail>(["item", item.id]);
  const [older, newer] = known && isLater(known, item) ? [item, known] : [known ?? item, item];
  const now = {
    ...newer,
    ...newest(older, newer),
    versions: together(older, newer).versions ?? [],
  };
  queryClient.setQueryData<ItemDetail>(["item", item.id], now);
  learnRow(now);
  refresh();
}

type Retagged = { readonly tags?: readonly string[]; readonly draft?: readonly string[] };
/**
 * Writes down which tags a change of many items has left them with, and asks for all of it again.
 * Returns whether the list is up to date, or without a change, as soon as that is known.
 */
export async function retagged(change?: (item: ItemSummary) => Retagged | undefined) {
  if (!change) return (await Promise.all([renew("items"), renew("item")])).every(Boolean);
  // What is still on its way may be from before.
  await Promise.all(
    [["items"], ["item"]].map((queryKey) => queryClient.cancelQueries({ queryKey })),
  );
  const learn = <Item extends ItemSummary>(item: Item): Item => {
    const { tags = item.tags, draft } = change(item) ?? {};
    return { ...item, tags, ...(item.draft && draft && { draft: { ...item.draft, tags: draft } }) };
  };
  queryClient.setQueryData<ItemSummary[]>(["items"], (all) => all?.map(learn));
  queryClient.setQueriesData<ItemDetail>({ queryKey: ["item"] }, (item) => item && learn(item));
  refresh();
  return true;
}

const changeTokens = (change: (tokens: ApiTokenSummary[]) => ApiTokenSummary[]) => {
  queryClient.setQueryData<{ tokens: ApiTokenSummary[] }>(
    ["tokens"],
    (all) => all && { tokens: change(all.tokens) },
  );
  return renewTokens();
};
export const renewTokens = () => renew("tokens");
const without = (all: ApiTokenSummary[], id: string) => all.filter((token) => token.id !== id);
export const created = (token: ApiTokenSummary) =>
  changeTokens((all) => [token, ...without(all, token.id)]);
export const revoked = (id: string) => changeTokens((all) => without(all, id));

const TRIALS = ["trials"];
/** People who try KeepStuff here. They come and go while the page is open. */
export const useTrials = () =>
  useQuery({ queryKey: TRIALS, queryFn: api.getTrials, refetchInterval: 60_000 });
export async function trialsChanged(status: TrialsStatus) {
  await queryClient.cancelQueries({ queryKey: TRIALS });
  queryClient.setQueryData(TRIALS, status);
}
