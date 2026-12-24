import {
  batch,
  createEffect,
  createMemo,
  createSignal,
  on,
  onCleanup,
  untrack,
  type Accessor,
} from "solid-js";
import { errorText } from "../errorText";
import { hostHomeDir } from "../daemon/client";
import { buildHostOptions, type HostOption } from "../daemon/hostOptions";
import { parseHostKey, rawIdFromKey, hostIdFromKey, toHostKey } from "../daemon/hostRef";
import { formatHomePath } from "../links";
import { pathBasename } from "../locations/location";
import {
  isLocationValid,
  normalizeFsPath,
  type NewThreadCatalog,
} from "../locations/locationCatalog";
import { resolvePendingLocation } from "../threads/pendingThreads";
import type { DaemonConnState, RenDaemonClient } from "../daemon/daemon";
import type { NewThreadLocation } from "@ren/protocol/ren/sidebar";
import {
  ARCTIC_INK_TERMINAL_COLORS,
  type TerminalInfo,
  type TerminalList,
} from "./terminalProtocol";
import {
  buildTerminalLocations,
  summarizeTerminalLocation,
  type LocationSources,
  type TerminalScope,
} from "./terminalLocations";

interface TerminalGroups {
  local: TerminalInfo[];
  other: TerminalInfo[];
}

type TerminalListState = "pending" | "ready" | "failed" | "offline";

export const TERMINAL_TITLE_MAX = 200;

export interface TerminalRemoteHost {
  hostId: string;
  hostLabel: string;
  client: RenDaemonClient;
  locationSources: Accessor<Omit<LocationSources, "scopeCwd">>;
}

export type TerminalsStore = ReturnType<typeof createTerminalsStore>;

function startedAt(terminal: TerminalInfo): number {
  const time = Date.parse(terminal.createdAt ?? "");
  return Number.isNaN(time) ? Number.MAX_SAFE_INTEGER : time;
}

function scopeRemoteTerminal(
  terminal: TerminalInfo,
  hostId: string,
  primaryHostId?: string | null,
): TerminalInfo {
  const id = toHostKey(hostId, terminal.id, primaryHostId);
  const locationId = terminal.workspaceId
    ? toHostKey(hostId, terminal.workspaceId, primaryHostId)
    : terminal.workspaceId;
  return { ...terminal, id, workspaceId: locationId };
}

export function draftTerminalScope(
  location: NewThreadLocation | null,
  catalog: NewThreadCatalog,
): TerminalScope | null {
  if (!location || location.kind === "worktree" || !isLocationValid(location, catalog)) return null;
  const { locationId, rootPath } = resolvePendingLocation(location, catalog);
  if (!rootPath) return null;
  const hostId =
    location.kind === "workspace"
      ? parseHostKey(location.workspaceId).hostId
      : (location.serverId ?? catalog.hostId ?? null);
  return { locationId, cwd: rootPath, ...(hostId ? { hostId } : {}) };
}

export function partitionTerminals(
  terminals: readonly TerminalInfo[],
  scope: TerminalScope | null,
): TerminalGroups {
  const groups: TerminalGroups = { local: [], other: [] };
  const cwd = normalizeFsPath(scope?.cwd);
  const scopeHost = scope?.hostId ?? null;
  for (const terminal of [...terminals].slice().sort((a, b) => startedAt(a) - startedAt(b))) {
    const dir = normalizeFsPath(terminal.cwd);
    const sameHost = (hostIdFromKey(terminal.id) ?? null) === scopeHost;
    const isLocal = sameHost && cwd !== "" && (dir === cwd || dir.startsWith(`${cwd}/`));
    groups[isLocal ? "local" : "other"].push(terminal);
  }
  return groups;
}

const GENERIC_TERMINAL_NAME = /^Terminal(?: \d+)?$/;

export function terminalLabel(terminal: Pick<TerminalInfo, "name" | "title">): string {
  return terminal.title?.trim() || terminal.name;
}

export function terminalShortLabel(terminal: Pick<TerminalInfo, "name" | "title" | "cwd">): string {
  const label = terminalLabel(terminal);
  const isPath = /^[~/]\S*$/.test(label) || label === formatHomePath(normalizeFsPath(terminal.cwd));
  return (isPath && pathBasename(label)) || label;
}

export function terminalAlias(terminal: Pick<TerminalInfo, "name" | "title">): string {
  const name = terminal.name.trim();
  return name === terminalLabel(terminal) || GENERIC_TERMINAL_NAME.test(name) ? "" : name;
}

export function terminalSpokenName(terminal: Pick<TerminalInfo, "name" | "title">): string {
  const alias = terminalAlias(terminal);
  return alias ? `${terminalLabel(terminal)}, ${alias}` : terminalLabel(terminal);
}

export function terminalLocationTag(
  terminal: Pick<TerminalInfo, "name" | "title">,
  locationLabel: string,
): string {
  const label = terminalLabel(terminal);
  return label === locationLabel || label.endsWith(`/${locationLabel}`) ? "" : locationLabel;
}

interface TerminalTooltipParts {
  title: string;
  detail?: string;
}

export function terminalTooltipParts(
  terminal: Pick<TerminalInfo, "name" | "title">,
): TerminalTooltipParts {
  const label = terminalLabel(terminal);
  return terminal.name === label ? { title: label } : { title: label, detail: terminal.name };
}

export function readTerminalRename(current: string, draft: string): string | null {
  const title = draft.trim();
  if (!title || title === current || title.length > TERMINAL_TITLE_MAX) return null;
  return title;
}

export function terminalsButtonLabel(hasTerminals: boolean): string {
  return hasTerminals ? "Terminals, idle" : "Terminals";
}

function pickRecentTerminal(
  ordered: readonly TerminalInfo[],
  lastUsedAt: ReadonlyMap<string, number>,
): TerminalInfo | null {
  if (ordered.length === 0) return null;
  let best: TerminalInfo | null = null;
  let bestUsed = 0;
  for (const candidate of ordered) {
    const used = lastUsedAt.get(candidate.id) ?? 0;
    if (used > bestUsed) {
      bestUsed = used;
      best = candidate;
    }
  }
  return best ?? ordered[0];
}

function resolveOpenTerminal(input: {
  groups: TerminalGroups;
  sameThread: boolean;
  lastActiveId: string | null;
  lastUsedAt: ReadonlyMap<string, number>;
}): TerminalInfo | null {
  const ordered = [...input.groups.local, ...input.groups.other];
  if (ordered.length === 0) return null;
  const liveLast = input.lastActiveId
    ? (ordered.find((t) => t.id === input.lastActiveId) ?? null)
    : null;
  if (input.sameThread && liveLast) return liveLast;
  const localPick = pickRecentTerminal(input.groups.local, input.lastUsedAt);
  if (localPick) return localPick;
  if (liveLast) return liveLast;
  return pickRecentTerminal(ordered, input.lastUsedAt);
}

export function createTerminalsStore(options: {
  client: Accessor<RenDaemonClient | null>;
  connState: Accessor<DaemonConnState>;
  threadId: Accessor<string | undefined>;
  scope: Accessor<TerminalScope | null>;
  locationSources: Accessor<Omit<LocationSources, "scopeCwd">>;
  remoteHosts: Accessor<readonly TerminalRemoteHost[]>;
  primaryHostId: Accessor<string | null>;
  primaryHostLabel: Accessor<string>;
  multiHost: Accessor<boolean>;
}) {
  const [primaryTerminals, setPrimaryTerminals] = createSignal<readonly TerminalInfo[]>([]);
  const [remoteTerminals, setRemoteTerminals] = createSignal<
    Readonly<Record<string, readonly TerminalInfo[]>>
  >({});
  const [session, setSession] = createSignal<{ threadId: string | undefined } | null>(null);
  const [selectedId, setSelectedId] = createSignal<string | null>(null);
  const [dedicated, setDedicated] = createSignal<{ terminalId: string | null } | null>(null);
  const [creating, setCreating] = createSignal(false);
  const [heldId, setHeldId] = createSignal<string | null>(null);
  const [pendingCascade, setPendingCascade] = createSignal<{ sameThread: boolean } | null>(null);
  const [listStatus, setListStatus] =
    createSignal<Exclude<TerminalListState, "offline">>("pending");
  const [listAttempt, setListAttempt] = createSignal(0);
  const [stoppingIds, setStoppingIds] = createSignal<ReadonlySet<string>>(new Set<string>());
  const [renamingIds, setRenamingIds] = createSignal<ReadonlySet<string>>(new Set<string>());
  const [actionError, setActionError] = createSignal<string | null>(null);
  const [listError, setListError] = createSignal<string | null>(null);
  const error = () => actionError() ?? listError();

  let lastActiveId: string | null = null;
  let lastOpenThreadId: string | undefined = undefined;
  let hasOpenedNormally = false;
  let useTick = 0;
  const lastUsedAt = new Map<string, number>();

  const client = createMemo(() => (options.connState() === "connected" ? options.client() : null));
  const connected = () => client() !== null;
  const remoteHosts = createMemo(() => (connected() ? options.remoteHosts() : []));
  const terminals = createMemo<readonly TerminalInfo[]>(() => {
    const local = primaryTerminals();
    const listed = remoteHosts();
    if (listed.length === 0) return local;
    const byHost = remoteTerminals();
    const merged: TerminalInfo[] = [...local];
    for (const remoteHost of listed) {
      const list = byHost[remoteHost.hostId];
      if (list?.length) merged.push(...list);
    }
    return merged;
  });
  const listState = (): TerminalListState => (connected() ? listStatus() : "offline");
  const isOpen = createMemo(() => {
    const current = session();
    return current !== null && current.threadId === options.threadId();
  });
  const scopeCwd = createMemo(() => normalizeFsPath(options.scope()?.cwd) || null);
  const groups = createMemo(() => partitionTerminals(terminals(), options.scope()));
  const ordered = createMemo(() => [...groups().local, ...groups().other]);
  const hasTerminals = createMemo(() => terminals().length > 0);
  const active = createMemo<TerminalInfo | null>((shown) => {
    if (!isOpen()) return shown;
    const isolated = dedicated();
    if (isolated !== null) {
      return isolated.terminalId
        ? (terminals().find((t) => t.id === isolated.terminalId) ?? null)
        : null;
    }
    if (creating()) return terminals().find((t) => t.id === heldId()) ?? null;
    const picked = selectedId();
    if (picked !== null) return terminals().find((t) => t.id === picked) ?? null;
    return null;
  }, null);
  const activeId = createMemo(() => active()?.id ?? null);

  const recordUsage = (terminal: TerminalInfo) => {
    lastActiveId = terminal.id;
    lastUsedAt.set(terminal.id, ++useTick);
  };

  const locationSourcesForHost = (hostId: string | null): Omit<LocationSources, "scopeCwd"> => {
    if (!hostId) return options.locationSources();
    return (
      remoteHosts()
        .find((p) => p.hostId === hostId)
        ?.locationSources() ?? {
        locations: [],
        projects: [],
      }
    );
  };

  const clientForHost = (hostId: string | null): RenDaemonClient | null => {
    if (!hostId) return client();
    return remoteHosts().find((p) => p.hostId === hostId)?.client ?? null;
  };

  const clientForTerminal = (terminalKey: string): RenDaemonClient | null =>
    clientForHost(hostIdFromKey(terminalKey));

  const hostLabelFor = (terminalKey: string): string | null => {
    if (!options.multiHost()) return null;
    const hostId = hostIdFromKey(terminalKey);
    if (!hostId) return null;
    return remoteHosts().find((p) => p.hostId === hostId)?.hostLabel ?? hostId;
  };

  const onlineHosts = createMemo<readonly HostOption[]>(() => {
    const listed = remoteHosts();
    if (!connected() || listed.length === 0) return [];
    return buildHostOptions({
      primaryLabel: options.primaryHostLabel(),
      remoteHosts: listed.map((remoteHost) => ({
        serverId: remoteHost.hostId,
        label: remoteHost.hostLabel,
      })),
    });
  });

  const scopeForDir = (rawCwd: string, hostId: string | null = null): TerminalScope | null => {
    const dir = normalizeFsPath(rawCwd);
    if (!dir) return null;
    const exactLocation = locationSourcesForHost(hostId).locations.find(
      (w) => !w.archivingAt && normalizeFsPath(w.workspaceDirectory) === dir,
    );
    return {
      locationId: exactLocation?.id ?? null,
      cwd: rawCwd,
      ...(hostId ? { hostId } : {}),
    };
  };

  const primaryHomeDir = createMemo<string | null>((last) => {
    const host = client();
    return host ? hostHomeDir(host) : last;
  }, null);
  const homeDirForHost = (hostId: string | null) => {
    if (!hostId) return primaryHomeDir();
    const host = clientForHost(hostId);
    return host && hostHomeDir(host);
  };

  const locations = (hostId: string | null = null) =>
    buildTerminalLocations({
      scope: options.scope(),
      locationSources: locationSourcesForHost(hostId),
      homeDir: homeDirForHost(hostId),
      hostId,
    });

  const quickCreateScope = (): TerminalScope | null => {
    const scope = options.scope();
    return scope ? scopeForDir(scope.cwd, scope.hostId ?? null) : (locations().home?.scope ?? null);
  };

  const failWith = (err: unknown) => setActionError(errorText(err));

  createEffect(() => {
    const host = client();
    void listAttempt();
    if (!host) return;
    let current = true;
    setListStatus("pending");
    onCleanup(() => {
      current = false;
    });

    const apply = (list: TerminalList) => {
      if (current) setPrimaryTerminals(list.terminals);
    };
    let observation: ReturnType<RenDaemonClient["observeTerminals"]>;
    try {
      observation = host.observeTerminals({});
    } catch (err) {
      batch(() => {
        setListError(errorText(err));
        setListStatus("failed");
      });
      return;
    }
    const off = observation.subscribe({
      snapshot: (list) =>
        batch(() => {
          apply(list);
          if (!current) return;
          setListError(null);
          setListStatus("ready");
        }),
      update: apply,
      error: (err) => {
        if (current)
          batch(() => {
            setListError(errorText(err));
            setListStatus("failed");
          });
      },
    });
    onCleanup(() => {
      off();
      void observation.release().catch(() => {});
    });
  });

  const remoteSubs = new Map<string, { client: RenDaemonClient; release: () => void }>();
  const releaseRemoteSub = (hostId: string) => {
    const sub = remoteSubs.get(hostId);
    if (!sub) return;
    remoteSubs.delete(hostId);
    sub.release();
    setRemoteTerminals((prev) => {
      if (!(hostId in prev)) return prev;
      const next = { ...prev };
      delete next[hostId];
      return next;
    });
  };

  createEffect(() => {
    const currentRemoteHosts = remoteHosts();
    const wanted = new Map(currentRemoteHosts.map((remoteHost) => [remoteHost.hostId, remoteHost]));
    for (const hostId of remoteSubs.keys()) {
      const next = wanted.get(hostId);
      if (!next || remoteSubs.get(hostId)?.client !== next.client) {
        releaseRemoteSub(hostId);
      }
    }
    for (const remoteHost of currentRemoteHosts) {
      if (remoteSubs.has(remoteHost.hostId)) continue;
      let alive = true;
      const applyRemote = (list: TerminalList) => {
        if (!alive) return;
        const primaryId = untrack(options.primaryHostId);
        const scoped = list.terminals.map((terminal) =>
          scopeRemoteTerminal(terminal, remoteHost.hostId, primaryId),
        );
        setRemoteTerminals((prev) => ({ ...prev, [remoteHost.hostId]: scoped }));
      };
      const obs = remoteHost.client.observeTerminals({});
      const off = obs.subscribe({
        snapshot: applyRemote,
        update: applyRemote,
        error: () => {},
      });
      remoteSubs.set(remoteHost.hostId, {
        client: remoteHost.client,
        release: () => {
          alive = false;
          off();
          void obs.release().catch(() => {});
        },
      });
    }
  });
  onCleanup(() => {
    for (const hostId of remoteSubs.keys()) releaseRemoteSub(hostId);
  });

  createEffect(() => {
    const cascade = pendingCascade();
    if (!cascade || !isOpen() || dedicated() !== null) return;
    const list = terminals();
    const ready = connected() && listState() === "ready";
    const currentId = untrack(selectedId);
    const currentLive = currentId !== null && list.some((t) => t.id === currentId);
    const picked = currentLive
      ? null
      : resolveOpenTerminal({
          groups: groups(),
          sameThread: cascade.sameThread,
          lastActiveId,
          lastUsedAt,
        });
    batch(() => {
      if (ready) setPendingCascade(null);
      if (!picked) return;
      setSelectedId(picked.id);
      recordUsage(picked);
    });
  });

  createEffect(() => {
    if (!isOpen() || dedicated() !== null || creating()) return;
    const current = active();
    if (current) recordUsage(current);
  });

  createEffect(on(activeId, () => setActionError(null), { defer: true }));

  let pendingCreate = 0;
  const abandonCreate = () => {
    pendingCreate++;
    setCreating(false);
  };
  const close = () =>
    batch(() => {
      abandonCreate();
      setPendingCascade(null);
      setDedicated(null);
      setSession(null);
    });
  createEffect(on(options.threadId, close, { defer: true }));

  const patchHostTerminals = (
    hostId: string | null,
    updater: (prev: readonly TerminalInfo[]) => readonly TerminalInfo[],
  ) => {
    if (!hostId) {
      setPrimaryTerminals(updater);
      return;
    }
    setRemoteTerminals((prev) => ({
      ...prev,
      [hostId]: updater(prev[hostId] ?? []),
    }));
  };

  const create = async (
    scope: TerminalScope,
    createOptions?: { name?: string; initialInput?: string; dedicated?: boolean },
  ) => {
    const targetHostId = scope.hostId ?? null;
    const host = clientForHost(targetHostId);
    if (creating()) return;
    const request = ++pendingCreate;
    const isDedicated = Boolean(createOptions?.dedicated);
    const held = isDedicated ? null : untrack(activeId);
    batch(() => {
      setActionError(null);
      setPendingCascade(null);
      setHeldId(held);
      setCreating(true);
    });
    try {
      if (!host) throw new Error(targetHostId ? "Host is offline." : "Not connected");
      const res = await host.createTerminal(scope.cwd, createOptions?.name, undefined, {
        ...(scope.locationId ? { workspaceId: rawIdFromKey(scope.locationId) } : {}),
        defaultColors: ARCTIC_INK_TERMINAL_COLORS,
      });
      const { terminal: rawTerminal } = res;
      if (!rawTerminal) throw new Error(res.error ?? "Couldn't start a terminal.");
      if (createOptions?.initialInput) {
        try {
          host.sendTerminalInput(rawTerminal.id, {
            type: "input",
            data: `${createOptions.initialInput}\r`,
          });
        } catch {
          void 0;
        }
      }
      const primaryId = options.primaryHostId();
      const terminal = targetHostId
        ? scopeRemoteTerminal(rawTerminal, targetHostId, primaryId)
        : rawTerminal;
      batch(() => {
        patchHostTerminals(targetHostId, (prev) =>
          prev.some((t) => t.id === terminal.id) ? prev : [...prev, terminal],
        );
        if (request !== pendingCreate) return;
        if (isDedicated) setDedicated({ terminalId: terminal.id });
        setSelectedId(terminal.id);
        setCreating(false);
        if (!isDedicated) recordUsage(terminal);
      });
    } catch (err) {
      if (request !== pendingCreate) return;
      batch(() => {
        setCreating(false);
        failWith(err);
      });
    }
  };

  const runInTerminal = (scope: TerminalScope, command: string, name?: string) => {
    batch(() => {
      abandonCreate();
      setActionError(null);
      setPendingCascade(null);
      setSelectedId(null);
      setDedicated({ terminalId: null });
      setSession({ threadId: options.threadId() });
    });
    void create(scope, { name, initialInput: command, dedicated: true });
  };

  const openDedicatedFailure = (message: string) => {
    batch(() => {
      abandonCreate();
      setPendingCascade(null);
      setSelectedId(null);
      setDedicated({ terminalId: null });
      setSession({ threadId: options.threadId() });
    });
    setActionError(message);
  };

  const neighborOf = (terminalId: string, list: readonly TerminalInfo[]): string | null => {
    const idx = list.findIndex((t) => t.id === terminalId);
    if (idx < 0) return null;
    return list[idx - 1]?.id ?? list[idx + 1]?.id ?? null;
  };

  const stop = async (terminalId: string) => {
    const targetHostId = hostIdFromKey(terminalId);
    const rawId = rawIdFromKey(terminalId);
    const host = clientForHost(targetHostId);
    if (stoppingIds().has(terminalId)) return;
    const fallbackNeighbor = neighborOf(terminalId, untrack(ordered));
    batch(() => {
      setActionError(null);
      setPendingCascade(null);
      setStoppingIds((prev) => new Set(prev).add(terminalId));
    });
    const settle = (change: () => void) =>
      batch(() => {
        change();
        setStoppingIds((prev) => {
          const next = new Set(prev);
          next.delete(terminalId);
          return next;
        });
      });
    try {
      if (!host) throw new Error(targetHostId ? "Host is offline." : "Not connected");
      const res = await host.killTerminal(rawId);
      if (!res.success) throw new Error("Couldn't stop this terminal.");
      settle(() => {
        const currentOrder = untrack(ordered);
        const liveNeighbor = neighborOf(terminalId, currentOrder);
        const nextList = untrack(terminals).filter((t) => t.id !== terminalId);
        const nextId =
          liveNeighbor ??
          (fallbackNeighbor && nextList.some((t) => t.id === fallbackNeighbor)
            ? fallbackNeighbor
            : null);
        patchHostTerminals(targetHostId, (prev) => prev.filter((t) => t.id !== terminalId));
        if (untrack(selectedId) === terminalId) {
          setSelectedId(nextId);
          const nextTerminal = nextId ? nextList.find((t) => t.id === nextId) : undefined;
          if (nextTerminal) recordUsage(nextTerminal);
        }
        if (lastActiveId === terminalId) {
          lastActiveId = nextId;
        }
      });
    } catch (err) {
      settle(() => failWith(err));
    }
  };

  const rename = async (terminalId: string, title: string): Promise<boolean> => {
    const targetHostId = hostIdFromKey(terminalId);
    const rawId = rawIdFromKey(terminalId);
    const host = clientForHost(targetHostId);
    if (renamingIds().has(terminalId)) return false;
    batch(() => {
      setActionError(null);
      setRenamingIds((prev) => new Set(prev).add(terminalId));
    });
    try {
      if (!host) throw new Error(targetHostId ? "Host is offline." : "Not connected");
      const res = await host.renameTerminal({ terminalId: rawId, title });
      if (!res.success) throw new Error(res.error ?? "Couldn't rename this terminal.");
      patchHostTerminals(targetHostId, (prev) =>
        prev.map((t) => (t.id === terminalId ? { ...t, title } : t)),
      );
      return true;
    } catch (err) {
      failWith(err);
      return false;
    } finally {
      setRenamingIds((prev) => {
        const next = new Set(prev);
        next.delete(terminalId);
        return next;
      });
    }
  };

  const open = (terminalId: string | null = null) =>
    batch(() => {
      abandonCreate();
      setActionError(null);
      setDedicated(null);
      const currentThreadId = options.threadId();
      const sameThread = hasOpenedNormally && lastOpenThreadId === currentThreadId;
      hasOpenedNormally = true;
      lastOpenThreadId = currentThreadId;
      if (terminalId !== null) {
        setPendingCascade(null);
        setSelectedId(terminalId);
        const target = untrack(terminals).find((t) => t.id === terminalId);
        if (target) recordUsage(target);
      } else {
        const ready = untrack(connected) && untrack(listState) === "ready";
        const picked = resolveOpenTerminal({
          groups: untrack(groups),
          sameThread,
          lastActiveId,
          lastUsedAt,
        });
        setSelectedId(picked?.id ?? null);
        if (picked) recordUsage(picked);
        setPendingCascade(ready ? null : { sameThread });
      }
      setSession({ threadId: currentThreadId });
    });

  return {
    client,
    clientForTerminal,
    hostLabelFor,
    onlineHosts,
    list: terminals,
    hasTerminals,
    groups,
    ordered,
    active,
    activeId,
    creating,
    listState,
    listError,
    actionError,
    error,
    connected,
    isOpen,
    quickCreateScope,
    isStopping: (terminalId: string) => stoppingIds().has(terminalId),
    isRenaming: (terminalId: string) => renamingIds().has(terminalId),
    summarizeLocation: (terminal: TerminalInfo) => {
      const hostId = hostIdFromKey(terminal.id);
      const sameHost = (options.scope()?.hostId ?? null) === hostId;
      return summarizeTerminalLocation(
        terminal,
        { ...locationSourcesForHost(hostId), scopeCwd: sameHost ? scopeCwd() : null },
        homeDirForHost(hostId),
      );
    },
    locations,
    open,
    close,
    select: (terminalId: string) =>
      batch(() => {
        abandonCreate();
        setPendingCascade(null);
        setSelectedId(terminalId);
        const target = untrack(terminals).find((t) => t.id === terminalId);
        if (target) recordUsage(target);
      }),
    create,
    runInTerminal,
    openDedicatedFailure,
    stop,
    rename,
    clearError: () => setActionError(null),
    retryList: () =>
      batch(() => {
        setListError(null);
        setListAttempt((n) => n + 1);
      }),
  };
}
