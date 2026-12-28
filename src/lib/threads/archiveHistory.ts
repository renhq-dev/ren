import { batch, createMemo, createSignal, type Accessor } from "solid-js";
import type { RenAgent } from "@ren/client";
import type {
  FetchAgentHistoryEntry,
  FetchRecentProviderSessionEntry,
  HistoryClient,
  HistoryImportClient,
  HistoryRestoreClient,
  HistoryResumeClient,
} from "../daemon/client";
import { readParentThreadId, threadDisplayName } from "../daemon/threads";
import { formatHarnessLabel } from "../harnesses/models";
import { i18n } from "../i18n/runtime";
import { shortDisplayPath } from "../locations/locationCatalog";
import { errorText } from "../errorText";

const HISTORY_PAGE_SIZE = 30;
const MAX_PAGE_SIZE = 200;

type ArchivedWorktreeEntry = Awaited<
  ReturnType<HistoryClient["listArchivedWorkspaces"]>
>["workspaces"][number];
type HarnessSessionError = NonNullable<
  Awaited<ReturnType<HistoryClient["fetchRecentProviderSessions"]>>["providerErrors"]
>[number];

export type { HistoryClient, HistoryRestoreClient, HistoryResumeClient };

interface HistoryItem {
  id: string;
  title: string;
  context: string;
  timestamp: string;
  searchText: string;
}

export interface ArchivedThread extends HistoryItem {
  harness: string;
  model: string | null;
  locationId: string | null;
  unavailableReason: string | null;
}

export interface ArchivedWorktree extends HistoryItem {
  isGit: boolean;
  lastThreadTitle: string | null;
  lastThreadId: string | null;
}

export interface RecentSession
  extends
    HistoryItem,
    Pick<FetchRecentProviderSessionEntry, "providerId" | "providerHandleId" | "cwd"> {
  harness: string;
}

interface HistoryPage<T, C> {
  items: T[];
  next: C | null;
  replacesPrevious?: boolean;
  notice?: string | null;
}

function collapseSpaces(value: string | null | undefined): string {
  return value?.replace(/\s+/g, " ").trim() ?? "";
}

function isSubagent(thread: RenAgent): boolean {
  return readParentThreadId(thread, null) !== null;
}

function formatLocation(
  project: string | null | undefined,
  location: string | null | undefined,
  fallback = "",
): string {
  const projectName = collapseSpaces(project);
  const locationName = collapseSpaces(location);
  if (!projectName) return locationName || fallback;
  if (!locationName || locationName.toLowerCase() === projectName.toLowerCase()) return projectName;
  return `${projectName} / ${locationName}`;
}

function toSearchText(...values: (string | null | undefined)[]): string {
  return values.filter(Boolean).join("\n").toLowerCase();
}

function describeUnavailable(thread: RenAgent, harness: string): string | null {
  if (thread.providerUnavailable) {
    return i18n().t("threads.history.harnessUnavailable", { harness });
  }
  if (!thread.persistence) return i18n().t("threads.history.noSavedSession");
  return null;
}

export function toArchivedThread({
  agent: thread,
  project,
}: FetchAgentHistoryEntry): ArchivedThread {
  const title = threadDisplayName(thread);
  const harness = formatHarnessLabel(thread.provider);
  const branch = project?.checkout.currentBranch;
  const path = shortDisplayPath(thread.cwd);
  return {
    id: thread.id,
    title,
    context: formatLocation(project?.projectName, branch || project?.workspaceName, path),
    timestamp: thread.archivedAt ?? thread.updatedAt,
    searchText: toSearchText(
      title,
      project?.projectName,
      project?.workspaceName,
      branch,
      path,
      thread.cwd,
      harness,
    ),
    harness: thread.provider,
    model: thread.model,
    locationId: thread.workspaceId ?? null,
    unavailableReason: describeUnavailable(thread, harness),
  };
}

export function toArchivedWorktree(entry: ArchivedWorktreeEntry): ArchivedWorktree {
  const branch = collapseSpaces(entry.branch);
  const title = collapseSpaces(entry.name) || branch || collapseSpaces(entry.projectName);
  const lastThreadTitle = collapseSpaces(entry.agents[0]?.title) || null;
  return {
    id: entry.workspaceId,
    title,
    context: formatLocation(entry.projectName, branch === title ? null : branch),
    timestamp: entry.archivedAt,
    searchText: toSearchText(
      entry.name,
      entry.projectName,
      branch,
      ...entry.agents.map((thread) => thread.title),
    ),
    isGit: Boolean(branch),
    lastThreadTitle,
    lastThreadId: entry.agents[0]?.id ?? null,
  };
}

export function toRecentSession(entry: FetchRecentProviderSessionEntry): RecentSession {
  const harness = formatHarnessLabel(entry.providerId, entry.providerLabel);
  const path = shortDisplayPath(entry.cwd);
  const title =
    collapseSpaces(entry.title) ||
    collapseSpaces(entry.firstPromptPreview) ||
    collapseSpaces(entry.lastPromptPreview) ||
    i18n().t("threads.history.untitledSession");
  return {
    id: `${entry.providerId}:${entry.providerHandleId}`,
    title,
    context: path,
    timestamp: entry.lastActivityAt,
    searchText: toSearchText(
      title,
      entry.firstPromptPreview,
      entry.lastPromptPreview,
      path,
      entry.cwd,
      harness,
    ),
    providerId: entry.providerId,
    providerHandleId: entry.providerHandleId,
    harness,
    cwd: entry.cwd,
  };
}

export function describeSessionErrors(
  errors: readonly Pick<HarnessSessionError, "provider">[] | undefined,
): string | null {
  if (!errors?.length) return null;
  const names = [...new Set(errors.map((error) => formatHarnessLabel(error.provider)))];
  const translator = i18n();
  return translator.t("threads.history.loadSessionsFailed", {
    harnesses: translator.format.list(names, { type: "unit", style: "short" }),
  });
}

const HISTORY_TERMS = { workspace: "worktree", workspaces: "worktrees" };

export function describeHistoryError(err: unknown): string {
  return errorText(err, { terms: HISTORY_TERMS });
}

export async function loadArchivedThreads(
  client: Pick<HistoryClient, "fetchAgentHistory">,
  query: string,
  cursor: string | null,
): Promise<HistoryPage<ArchivedThread, string>> {
  const { entries, pageInfo } = await client.fetchAgentHistory({
    filter: { archivedOnly: true, excludeSubagents: true },
    ...(query ? { search: query } : {}),
    sort: [{ key: "archived_at", direction: "desc" }],
    page: {
      limit: HISTORY_PAGE_SIZE,
      ...(cursor ? { cursor } : {}),
    },
  });
  return {
    items: entries
      .filter(({ agent }) => agent.archivedAt && !isSubagent(agent))
      .map(toArchivedThread),
    next: pageInfo.hasMore ? pageInfo.nextCursor : null,
  };
}

export async function loadArchivedWorktrees(
  client: Pick<HistoryClient, "listArchivedWorkspaces">,
  query: string,
  cursor: number | null,
): Promise<HistoryPage<ArchivedWorktree, number>> {
  const limit = cursor ?? HISTORY_PAGE_SIZE;
  const { workspaces: worktrees, hasMore } = await client.listArchivedWorkspaces({
    limit,
    ...(query ? { query } : {}),
  });
  return {
    items: worktrees.map(toArchivedWorktree),
    next:
      hasMore && limit < MAX_PAGE_SIZE ? Math.min(limit + HISTORY_PAGE_SIZE, MAX_PAGE_SIZE) : null,
    replacesPrevious: true,
  };
}

export async function loadRecentSessions(
  client: Pick<HistoryClient, "fetchRecentProviderSessions">,
  query: string,
): Promise<HistoryPage<RecentSession, never>> {
  const { entries, providerErrors } = await client.fetchRecentProviderSessions({
    limit: HISTORY_PAGE_SIZE,
    ...(query ? { query } : {}),
  });
  return {
    items: entries.map(toRecentSession),
    next: null,
    notice: describeSessionErrors(providerErrors),
  };
}

export function filterHistory<T extends Pick<HistoryItem, "searchText">>(
  items: readonly T[],
  query: string,
): readonly T[] {
  const tokens = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return items;
  return items.filter((item) => tokens.every((token) => item.searchText.includes(token)));
}

export function mergeHistoryItems<T extends Pick<HistoryItem, "id">>(
  prev: readonly T[],
  incoming: readonly T[],
): T[] {
  return [...new Map([...prev, ...incoming].map((item) => [item.id, item])).values()];
}

interface HistoryPageCache<T, C> {
  version: () => number;
  read: () => HistoryPage<T, C> | undefined;
  write: (page: HistoryPage<T, C>, expectedVersion?: number) => void;
}

interface HistoryCacheEntry {
  page?: HistoryPage<unknown, unknown>;
  version: number;
}

const historyPages = new WeakMap<object, Map<string, HistoryCacheEntry>>();

function cacheEntry(client: object, list: string): HistoryCacheEntry {
  let pages = historyPages.get(client);
  if (!pages) {
    pages = new Map();
    historyPages.set(client, pages);
  }
  let entry = pages.get(list);
  if (!entry) {
    entry = { version: 0 };
    pages.set(list, entry);
  }
  return entry;
}

export function historyPageCache<T, C>(client: object, list: string): HistoryPageCache<T, C> {
  const entry = cacheEntry(client, list);
  return {
    version: () => entry.version,
    read: () => entry.page as HistoryPage<T, C> | undefined,
    write: (page, expectedVersion) => {
      if (expectedVersion !== undefined && entry.version !== expectedVersion) return;
      entry.page = page;
      entry.version++;
    },
  };
}

function pruneCachedList<T>(
  client: object | null | undefined,
  list: string,
  keep: (item: T) => boolean,
): T[] {
  if (!client) return [];
  const entry = cacheEntry(client, list);
  entry.version++;
  const cached = entry.page as HistoryPage<T, unknown> | undefined;
  if (!cached) return [];
  const removed: T[] = [];
  const items = cached.items.filter((item) => {
    if (keep(item)) return true;
    removed.push(item);
    return false;
  });
  if (removed.length > 0) {
    entry.page = { ...cached, items };
  }
  return removed;
}

export function pruneResumedThread(
  client: object | null | undefined,
  thread: Pick<ArchivedThread, "id" | "locationId" | "timestamp">,
): void {
  const restoredWorktrees = thread.locationId
    ? pruneCachedList<ArchivedWorktree>(
        client,
        "worktrees",
        (item) => item.id !== thread.locationId,
      )
    : [];
  const restoredAt = thread.locationId
    ? (restoredWorktrees[0]?.timestamp ?? thread.timestamp)
    : undefined;
  pruneCachedList<ArchivedThread>(
    client,
    "threads",
    (item) =>
      item.id !== thread.id &&
      !(
        restoredAt !== undefined &&
        item.locationId === thread.locationId &&
        item.timestamp === restoredAt
      ),
  );
}

export function pruneRestoredWorktree(
  client: object | null | undefined,
  worktree: Pick<ArchivedWorktree, "id" | "timestamp">,
): void {
  pruneCachedList<ArchivedWorktree>(client, "worktrees", (item) => item.id !== worktree.id);
  pruneCachedList<ArchivedThread>(
    client,
    "threads",
    (item) => !(item.locationId === worktree.id && item.timestamp === worktree.timestamp),
  );
}

export function createHistoryList<T extends HistoryItem, C>(
  load: (query: string, cursor: C | null) => Promise<HistoryPage<T, C>>,
  cache?: HistoryPageCache<T, C>,
) {
  const seed = cache?.read();
  const [items, setItems] = createSignal<readonly T[]>(seed?.items ?? []);
  const [next, setNext] = createSignal<C | null>(seed?.next ?? null);
  const [notice, setNotice] = createSignal<string | null>(seed?.notice ?? null);
  const [loading, setLoading] = createSignal<"list" | "more" | null>(null);
  const [error, setError] = createSignal<string | null>(null);
  const [loadedQuery, setLoadedQuery] = createSignal<string | null>(seed ? "" : null);
  let requestedQuery: string | null = null;
  let requestId = 0;
  let indexed: readonly T[] | null = null;
  let ids = new Set<string>();
  const has = (id: string) => {
    const list = items();
    if (list !== indexed) {
      indexed = list;
      ids = new Set(list.map((item) => item.id));
    }
    return ids.has(id);
  };
  let retry = () => {};

  const request = async (query: string, cursor: C | null, background = false) => {
    const id = ++requestId;
    const writeVersion = cursor === null && query === "" ? cache?.version() : undefined;
    requestedQuery = query;
    retry = () => void request(query, cursor);
    batch(() => {
      if (!background) setLoading(cursor === null ? "list" : "more");
      setError(null);
    });
    try {
      const page = await load(query, cursor);
      if (id !== requestId) return;
      if (cursor === null && query === "") cache?.write(page, writeVersion);
      batch(() => {
        setItems((prev) =>
          mergeHistoryItems(cursor === null || page.replacesPrevious ? [] : prev, page.items),
        );
        setNext(() => page.next);
        setNotice(page.notice ?? null);
        setLoadedQuery(query);
        setLoading(null);
      });
    } catch (err) {
      if (id !== requestId || background) return;
      batch(() => {
        setError(describeHistoryError(err));
        setLoading(null);
      });
    }
  };

  return {
    loading,
    error,
    notice,
    visible: (query: string) =>
      loadedQuery() === query.trim() ? items() : filterHistory(items(), query),
    canLoadMore: () => next() !== null && loading() !== "list" && error() === null,
    isCurrent: (query: string, id?: string) =>
      loading() !== "list" && loadedQuery() === query.trim() && (id === undefined || has(id)),
    search: (query: string) => {
      const trimmed = query.trim();
      if (trimmed === requestedQuery) return;
      const revalidate = requestedQuery === null && loading() === null && loadedQuery() === trimmed;
      void request(trimmed, null, revalidate);
    },
    loadMore: () => {
      const cursor = next();
      const query = loadedQuery();
      if (cursor !== null && query !== null && loading() === null) void request(query, cursor);
    },
    retry: () => retry(),
    invalidate: () => {
      requestId++;
      requestedQuery = null;
      batch(() => {
        setLoading("list");
        setError(null);
      });
    },
  };
}

export function createHeldRows<T extends Record<string, readonly unknown[]>>(
  read: Accessor<T>,
  isWaiting: Accessor<boolean>,
  lists: readonly { loading: Accessor<"list" | "more" | null> }[] = [],
): Accessor<T> {
  const isEmpty = (rows: T) => Object.values(rows).every((group) => group.length === 0);
  const isPartlyLoaded = createMemo<boolean>((wasPartlyLoaded) => {
    const loadingCount = lists.filter((list) => list.loading() === "list").length;
    return loadingCount > 0 && (wasPartlyLoaded || loadingCount < lists.length);
  }, true);
  return createMemo<T>((shown) => {
    const rows = read();
    if (!shown) return rows;
    const isHeld = isEmpty(shown) ? isPartlyLoaded() : isEmpty(rows) && isWaiting();
    return isHeld ? shown : rows;
  });
}

function sharePendingRestore<Client extends object, Result>(
  restore: (client: Client, id: string) => Promise<Result>,
) {
  const pending = new WeakMap<Client, Map<string, Promise<Result>>>();
  return (client: Client, id: string) => {
    const requests = pending.get(client) ?? new Map<string, Promise<Result>>();
    const existing = requests.get(id);
    if (existing) return existing;
    const request = restore(client, id).finally(() => requests.delete(id));
    requests.set(id, request);
    pending.set(client, requests);
    return request;
  };
}

export const resumeArchivedThread = sharePendingRestore(
  async (client: HistoryResumeClient, threadId) => {
    const thread = (await client.fetchAgent(threadId))?.agent;
    if (thread && !thread.archivedAt) return thread;
    if (!thread?.persistence) throw new Error(i18n().t("threads.history.resumeFailed"));
    return client.resumeAgent(thread.persistence, undefined, { agentId: threadId });
  },
);

const recoverWorktree = sharePendingRestore(async (client: HistoryRestoreClient, id) => {
  const recovery = await client.inspectWorkspaceRecovery(id);
  if (recovery.kind === "recoverable") await client.restoreWorkspace(id);
  else if (recovery.reason !== "workspace_not_archived") throw new Error(recovery.message);
});

export async function restoreArchivedWorktree(
  client: HistoryRestoreClient,
  worktree: Pick<ArchivedWorktree, "id" | "lastThreadId">,
): Promise<RenAgent | null> {
  await recoverWorktree(client, worktree.id);
  const restored: RenAgent[] = [];
  let cursor: string | null = null;
  do {
    const { entries, pageInfo }: Awaited<ReturnType<typeof client.fetchAgents>> =
      await client.fetchAgents({
        filter: { workspaceId: worktree.id },
        page: { limit: MAX_PAGE_SIZE, ...(cursor ? { cursor } : {}) },
      });
    restored.push(...entries.map((entry) => entry.agent));
    cursor = pageInfo.hasMore ? pageInfo.nextCursor : null;
  } while (cursor);
  const topLevel = restored.filter((thread) => !isSubagent(thread));
  const threads = topLevel.length > 0 ? topLevel : restored;
  return threads.find((thread) => thread.id === worktree.lastThreadId) ?? threads.at(0) ?? null;
}

export function importRecentSession(
  client: HistoryImportClient,
  {
    providerId,
    providerHandleId,
    cwd,
  }: Pick<RecentSession, "providerId" | "providerHandleId" | "cwd">,
): Promise<RenAgent> {
  return client.importAgent({ providerId, providerHandleId, cwd });
}
