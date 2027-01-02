import { createSignal } from "solid-js";
import type {
  RenAgent,
  RenAgentUpdate,
  RenApi,
  RenWorkspace,
  RenWorkspaceUpdate,
} from "@ren/client";
import { isRecord } from "@ren/protocol/ren/records";
import { asRawId, type RawId, type RawIdInput } from "./hostRef";
import { mergeOptionValues } from "./profileRecords";
import { compareThreadOrder, sortThreads, upsertThread } from "./threads";

function sameJsonValue(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== typeof b || a === null || b === null) {
    return typeof a === "number" && typeof b === "number" && Number.isNaN(a) && Number.isNaN(b);
  }
  if (Array.isArray(a)) {
    if (!Array.isArray(b) || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) {
      if (!sameJsonValue(a[i], b[i])) return false;
    }
    return true;
  }
  if (!isRecord(a) || !isRecord(b)) return false;
  const aKeys = Object.keys(a);
  const bKeys = Object.keys(b);
  if (aKeys.length === bKeys.length) {
    let hasUndefined = false;
    for (let i = 0; i < aKeys.length; i++) {
      const key = aKeys[i];
      if (key === undefined) continue;
      const av = a[key];
      if (av === undefined) {
        hasUndefined = true;
        continue;
      }
      if (!Object.hasOwn(b, key)) return false;
      const bv = b[key];
      if (bv === undefined || !sameJsonValue(av, bv)) return false;
    }
    if (!hasUndefined) return true;
  }
  let aDefined = 0;
  for (let i = 0; i < aKeys.length; i++) {
    const key = aKeys[i];
    if (key === undefined) continue;
    const av = a[key];
    if (av === undefined) continue;
    aDefined++;
    if (!Object.hasOwn(b, key) || !sameJsonValue(av, b[key])) return false;
  }
  let bDefined = 0;
  for (let i = 0; i < bKeys.length; i++) {
    const key = bKeys[i];
    if (key !== undefined && b[key] !== undefined) bDefined++;
  }
  return aDefined === bDefined;
}

export function applyThreadDelta(
  prev: RenAgent[],
  update: RenAgentUpdate,
  admitThread: (thread: RenAgent) => RenAgent,
): RenAgent[] {
  return update.kind === "upsert"
    ? upsertThread(prev, admitThread(update.agent))
    : prev.filter((a) => a.id !== update.agentId);
}

export function applyLocationDelta(
  prev: RenWorkspace[],
  update: RenWorkspaceUpdate,
): RenWorkspace[] {
  if (update.kind === "remove") return prev.filter((w) => w.id !== update.id);
  const { workspace } = update;
  const idx = prev.findIndex((w) => w.id === workspace.id);
  return idx === -1 ? [workspace, ...prev] : prev.map((w, i) => (i === idx ? workspace : w));
}

function reuseUnchanged<T extends { id: string }>(prev: T[], next: readonly T[]): T[] {
  if (prev.length === 0) return next.length === 0 ? prev : [...next];
  const byId = new Map<string, T>();
  for (const item of prev) byId.set(item.id, item);
  let changed = prev.length !== next.length;
  const result: T[] = [];
  for (let i = 0; i < next.length; i++) {
    const item = next[i];
    if (!item) continue;
    const current = byId.get(item.id);
    const chosen = current && (current === item || sameJsonValue(current, item)) ? current : item;
    if (!changed && chosen !== prev[i]) changed = true;
    result.push(chosen);
  }
  return changed ? result : prev;
}

function applyReconciledThreadDelta(
  prev: RenAgent[],
  update: RenAgentUpdate,
  admitThread: (thread: RenAgent) => RenAgent,
): RenAgent[] {
  if (update.kind === "remove") {
    const idx = prev.findIndex((a) => a.id === update.agentId);
    if (idx === -1) return prev;
    return prev.toSpliced(idx, 1);
  }
  const admitted = admitThread(update.agent);
  const idx = prev.findIndex((a) => a.id === admitted.id);
  if (idx !== -1) {
    const current = prev[idx];
    const unchanged =
      current === admitted || (current !== undefined && sameJsonValue(current, admitted));
    const prevNeighbor = prev[idx - 1];
    const nextNeighbor = prev[idx + 1];
    const inOrder =
      (!prevNeighbor || compareThreadOrder(prevNeighbor, admitted) <= 0) &&
      (!nextNeighbor || compareThreadOrder(admitted, nextNeighbor) <= 0);
    if (unchanged && inOrder) return prev;
    if (inOrder) {
      const next = prev.slice();
      next[idx] = admitted;
      return next;
    }
    const next = prev.slice();
    next[idx] = unchanged ? current : admitted;
    return sortThreads(next);
  }
  return sortThreads([admitted, ...prev]);
}

function applyReconciledLocationDelta(
  prev: RenWorkspace[],
  update: RenWorkspaceUpdate,
): RenWorkspace[] {
  if (update.kind === "remove") {
    const idx = prev.findIndex((w) => w.id === update.id);
    if (idx === -1) return prev;
    return prev.toSpliced(idx, 1);
  }
  const { workspace } = update;
  const idx = prev.findIndex((w) => w.id === workspace.id);
  if (idx === -1) return [workspace, ...prev];
  const current = prev[idx];
  if (current === workspace || (current !== undefined && sameJsonValue(current, workspace))) {
    return prev;
  }
  const next = prev.slice();
  next[idx] = workspace;
  return next;
}

interface ThreadListDeps {
  connection: () => { api: RenApi } | null;
  admitThread: (thread: RenAgent) => RenAgent;
  onThreadsApplied?: () => void;
}

export function createThreadList({ connection, admitThread, onThreadsApplied }: ThreadListDeps) {
  const [threads, setThreads] = createSignal<RenAgent[]>([]);
  const [locations, setLocations] = createSignal<RenWorkspace[]>([]);
  let threadEpoch = 0;
  let locationEpoch = 0;

  const admitThreads = (incoming: readonly RenAgent[]) => sortThreads(incoming.map(admitThread));

  const commitThreads = (next: RenAgent[]) => {
    setThreads((prev) => reuseUnchanged(prev, next));
    onThreadsApplied?.();
  };

  const applyThreads = (next: RenAgent[]) => {
    threadEpoch++;
    commitThreads(next);
  };

  const commitLocations = (next: RenWorkspace[]) =>
    setLocations((prev) => reuseUnchanged(prev, next));

  const applyLocations = (next: RenWorkspace[]) => {
    locationEpoch++;
    commitLocations(next);
  };

  const applyThreadUpdate = (update: RenAgentUpdate) => {
    threadEpoch++;
    setThreads((prev) => applyReconciledThreadDelta(prev, update, admitThread));
    onThreadsApplied?.();
  };

  const applyLocationUpdate = (update: RenWorkspaceUpdate) => {
    locationEpoch++;
    setLocations((prev) => applyReconciledLocationDelta(prev, update));
  };

  const patchThread = (threadId: RawId, patch: Partial<RenAgent>) => {
    if (!connection()) return;
    threadEpoch++;
    setThreads((prev) =>
      sortThreads(prev.map((a) => (a.id === threadId ? { ...a, ...patch } : a))),
    );
  };

  const upsertLocalThread = (thread: RenAgent) => {
    if (!connection()) return;
    threadEpoch++;
    const admitted = admitThread(thread);
    setThreads((prev) => upsertThread(prev, admitted));
  };

  const removeThread = (threadId: RawId) => {
    if (!connection()) return;
    applyThreadUpdate({ kind: "remove", agentId: threadId });
  };

  const upsertLocalLocation = (location: RenWorkspace) => {
    if (!connection()) return;
    applyLocationUpdate({ kind: "upsert", workspace: location });
  };

  const confirmLocalThread = async (
    threadId: RawIdInput,
    send: () => Promise<unknown>,
    patch: () => Partial<RenAgent>,
  ) => {
    const rawId = asRawId(threadId);
    const readHarness = () => threads().find((a) => a.id === rawId)?.provider;
    const conn = connection();
    const harness = readHarness();
    await send();
    if (connection() === conn && readHarness() === harness) patchThread(rawId, patch());
  };

  const mergeLocalOptions = (threadId: RawIdInput, patch: Record<string, unknown>) => ({
    options: mergeOptionValues(threads().find((a) => a.id === threadId)?.options, patch) ?? {},
  });

  const loadLocations = async (retry: boolean): Promise<void> => {
    const conn = connection();
    if (!conn) return;
    const startLocationEpoch = locationEpoch;
    try {
      const listed = await conn.api.workspaces.list();
      if (connection() !== conn) return;
      if (locationEpoch === startLocationEpoch) commitLocations(listed.entries);
      else if (retry) void loadLocations(false);
    } catch {
      return;
    }
  };

  const loadThreads = async (retry: boolean): Promise<void> => {
    const conn = connection();
    if (!conn) return;
    const startThreadEpoch = threadEpoch;
    const startWsEpoch = locationEpoch;
    try {
      const [threadList, locationList] = await Promise.all([
        conn.api.agents.list(),
        conn.api.workspaces.list().catch(() => null),
      ]);
      if (connection() !== conn) return;
      if (locationList?.entries) {
        if (locationEpoch === startWsEpoch) commitLocations(locationList.entries);
        else if (retry) void loadLocations(true);
      }
      if (threadEpoch === startThreadEpoch)
        commitThreads(admitThreads(threadList.entries.map((e) => e.agent)));
      else if (retry) void loadThreads(false);
    } catch {
      return;
    }
  };

  return {
    threads,
    locations,
    admitThreads,
    applyThreads,
    applyThreadUpdate,
    applyLocations,
    applyLocationUpdate,
    patchThread,
    upsertLocalThread,
    removeThread,
    upsertLocalLocation,
    confirmLocalThread,
    mergeLocalOptions,
    refreshThreads: () => loadThreads(true),
    refreshLocations: () => loadLocations(true),
  };
}

export type ThreadList = ReturnType<typeof createThreadList>;
