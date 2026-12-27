import { batch, createSignal } from "solid-js";
import type { RenAgent, RenApi, RenWorkspace } from "@ren/client";
import { asRawId, type RawId, type RawIdInput } from "./hostRef";
import { sortThreads, upsertThread } from "./threads";

function mergeOptionValues(
  base: Record<string, unknown> | null | undefined,
  patch: Record<string, unknown> | null | undefined,
): Record<string, unknown> | null {
  const kept = Object.entries({ ...base, ...patch }).filter(
    ([, value]) => value !== null && value !== undefined,
  );
  return kept.length > 0 ? Object.fromEntries(kept) : null;
}

type ThreadUpdate = { kind: "upsert"; agent: RenAgent } | { kind: "remove"; agentId: string };

interface LocationUpdate {
  kind: "upsert" | "remove";
  workspace?: RenWorkspace;
  id?: string;
}

export function applyThreadDelta(
  prev: RenAgent[],
  update: ThreadUpdate,
  admitThread: (thread: RenAgent) => RenAgent,
): RenAgent[] {
  return update.kind === "upsert"
    ? upsertThread(prev, admitThread(update.agent))
    : prev.filter((a) => a.id !== update.agentId);
}

export function applyLocationDelta(prev: RenWorkspace[], update: LocationUpdate): RenWorkspace[] {
  if (update.kind === "upsert" && update.workspace) {
    const location = update.workspace;
    const idx = prev.findIndex((w) => w.id === location.id);
    return idx === -1 ? [location, ...prev] : prev.map((w, i) => (i === idx ? location : w));
  }
  if (update.kind === "remove" && update.id) {
    return prev.filter((w) => w.id !== update.id);
  }
  return prev;
}

function reuseUnchanged<T extends { id: string }>(prev: T[], next: readonly T[]): T[] {
  const byId = new Map(prev.map((item) => [item.id, item]));
  const result = next.map((item) => {
    const current = byId.get(item.id);
    if (!current || current === item) return item;
    return JSON.stringify(current) === JSON.stringify(item) ? current : item;
  });
  return result.length === prev.length && result.every((item, i) => item === prev[i])
    ? prev
    : result;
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

  const commitThreads = (next: RenAgent[]) =>
    batch(() => {
      setThreads(reuseUnchanged(threads(), next));
      onThreadsApplied?.();
    });

  const applyThreads = (next: RenAgent[]) => {
    threadEpoch++;
    commitThreads(next);
  };

  const commitLocations = (next: RenWorkspace[]) => setLocations(reuseUnchanged(locations(), next));

  const applyLocations = (next: RenWorkspace[]) => {
    locationEpoch++;
    commitLocations(next);
  };

  const applyThreadUpdate = (update: ThreadUpdate) =>
    applyThreads(applyThreadDelta(threads(), update, admitThread));

  const applyLocationUpdate = (update: LocationUpdate) =>
    applyLocations(applyLocationDelta(locations(), update));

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
      batch(() => {
        if (locationList?.entries) {
          if (locationEpoch === startWsEpoch) commitLocations(locationList.entries);
          else if (retry) void loadLocations(true);
        }
        if (threadEpoch === startThreadEpoch)
          commitThreads(admitThreads(threadList.entries.map((e) => e.agent)));
        else if (retry) void loadThreads(false);
      });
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
