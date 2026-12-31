import { createEffect, createMemo, createSignal, untrack, type Accessor } from "solid-js";
import { createTerminalId } from "@ren/protocol/terminal-id";
import { errorText } from "../errorText";
import type { Translator } from "../i18n/messages.ts";
import { i18n } from "../i18n/runtime";
import { observeHosts } from "../daemon/observeHosts";
import { subscribeWithRenewal } from "../daemon/subscriptionRenewal";
import { hostHomeDir } from "../daemon/client";
import { buildHostOptions, type HostOption } from "../daemon/hostOptions";
import {
  parseHostKey,
  rawIdFromKey,
  hostIdFromKey,
  toHostKey,
  type HostKeyInput,
  type HostId,
  asHostId,
} from "../daemon/hostRef";
import { formatHomePath } from "../links";
import { pathBasename } from "../locations/location";
import {
  isLocationValid,
  isSameOrDescendantPath,
  normalizeFsPath,
  resolvePendingLocation,
  type NewThreadCatalog,
} from "../locations/locationCatalog";
import type { DaemonConnState, RenDaemonClient } from "../daemon/daemon";
import type { NewThreadLocation } from "@ren/protocol/ren/sidebar";
import {
  activeTerminalColors,
  createTerminalInputQueue,
  type TerminalStatus,
  type TerminalStartup,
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

type TerminalListPhase =
  | { kind: "pending" }
  | { kind: "ready" }
  | { kind: "failed"; error: string };

export type TerminalSessionState =
  | { kind: "closed" }
  | {
      kind: "normal";
      threadId: string | undefined;
      selectedId: string | null;
      pendingCascade: { sameThread: boolean } | null;
    }
  | {
      kind: "dedicated";
      threadId: string | undefined;
      terminalId: string | null;
    };

export type TerminalSessionEvent =
  | {
      type: "open-normal";
      threadId: string | undefined;
      selectedId: string | null;
      pendingCascade: { sameThread: boolean } | null;
    }
  | { type: "open-dedicated"; threadId: string | undefined }
  | { type: "select"; terminalId: string | null }
  | { type: "clear-cascade" }
  | { type: "resolve-cascade"; selectedId: string | null; clearCascade: boolean }
  | { type: "created"; terminalId: string; dedicated: boolean }
  | { type: "close" };

export function reduceTerminalSession(
  prev: TerminalSessionState,
  event: TerminalSessionEvent,
): TerminalSessionState {
  switch (event.type) {
    case "open-normal":
      return {
        kind: "normal",
        threadId: event.threadId,
        selectedId: event.selectedId,
        pendingCascade: event.pendingCascade,
      };
    case "open-dedicated":
      return {
        kind: "dedicated",
        threadId: event.threadId,
        terminalId: null,
      };
    case "select":
      if (prev.kind !== "normal") return prev;
      return { ...prev, selectedId: event.terminalId, pendingCascade: null };
    case "clear-cascade":
      if (prev.kind !== "normal" || prev.pendingCascade === null) return prev;
      return { ...prev, pendingCascade: null };
    case "resolve-cascade":
      if (prev.kind !== "normal" || prev.pendingCascade === null) return prev;
      return {
        ...prev,
        selectedId: event.selectedId ?? prev.selectedId,
        pendingCascade: event.clearCascade ? null : prev.pendingCascade,
      };
    case "created":
      if (event.dedicated) {
        return prev.kind === "dedicated" ? { ...prev, terminalId: event.terminalId } : prev;
      }
      return prev.kind === "normal"
        ? { ...prev, selectedId: event.terminalId, pendingCascade: null }
        : prev;
    case "close":
      return prev.kind === "closed" ? prev : { kind: "closed" };
    default:
      return prev;
  }
}

type TerminalStart = (TerminalInfo & { startup: TerminalStartup }) | "closed";

type TerminalCreateState =
  | { kind: "idle" }
  | { kind: "creating"; heldId: string | null; dedicated: boolean };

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
  for (const terminal of terminals.toSorted(
    (a, b) => startedAt(a) - startedAt(b) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
  )) {
    const sameHost = (hostIdFromKey(terminal.id) ?? null) === scopeHost;
    const isLocal = sameHost && cwd !== "" && isSameOrDescendantPath(terminal.cwd ?? "", cwd);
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

export function terminalSpokenName(
  terminal: Pick<TerminalInfo, "name" | "title">,
  translator: Translator = i18n(),
): string {
  const alias = terminalAlias(terminal);
  return alias
    ? translator.t("terminals.item.spokenWithAlias", { label: terminalLabel(terminal), alias })
    : terminalLabel(terminal);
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

export function terminalsButtonLabel(
  hasTerminals: boolean,
  translator: Translator = i18n(),
): string {
  return hasTerminals ? translator.t("terminals.button.openAria") : translator.t("terminals.title");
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
  return best ?? ordered[0] ?? null;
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
  remoteHostPending?: (hostId: HostId) => boolean;
  remoteHostLabel?: (hostId: HostId) => string;
  primaryHostId: Accessor<string | null>;
  primaryHostLabel: Accessor<string>;
  multiHost: Accessor<boolean>;
}) {
  const [primaryTerminals, setPrimaryTerminals] = createSignal<readonly TerminalInfo[]>([]);
  const [remoteTerminals, setRemoteTerminals] = createSignal<
    Readonly<Partial<Record<string, readonly TerminalInfo[]>>>
  >({});
  const [sessionState, setSessionState] = createSignal<TerminalSessionState>({ kind: "closed" });
  const [createState, setCreateState] = createSignal<TerminalCreateState>({ kind: "idle" });
  const [starts, setStarts] = createSignal<ReadonlyMap<string, TerminalStart>>(new Map());
  const setStart = (id: string, terminal: TerminalStart | undefined) =>
    setStarts((prev) => {
      const next = new Map(prev);
      if (terminal === undefined) next.delete(id);
      else next.set(id, terminal);
      return next;
    });
  const [listPhase, setListPhase] = createSignal<TerminalListPhase>({ kind: "pending" });
  const [listAttempt, setListAttempt] = createSignal(0);
  const [stoppingIds, setStoppingIds] = createSignal<ReadonlySet<string>>(new Set<string>());
  const [renamingIds, setRenamingIds] = createSignal<ReadonlySet<string>>(new Set<string>());
  const [actionError, setActionError] = createSignal<string | null>(null);

  const creating = () => createState().kind === "creating";
  const listError = () => {
    const phase = listPhase();
    return phase.kind === "failed" ? phase.error : null;
  };
  const error = () => actionError() ?? listError();

  let lastActiveId: string | null = null;
  let lastOpenThreadId: string | undefined = undefined;
  let hasOpenedNormally = false;
  let useTick = 0;
  const lastUsedAt = new Map<string, number>();

  const client = createMemo(() => (options.connState() === "connected" ? options.client() : null));
  const connected = () => client() !== null;
  const remoteHosts = createMemo(() => (connected() ? options.remoteHosts() : []));
  const listState = (): TerminalListState => (connected() ? listPhase().kind : "offline");
  const isOpen = createMemo(() => {
    const current = sessionState();
    return current.kind !== "closed" && current.threadId === options.threadId();
  });
  const openTargetId = createMemo<string | null>(() => {
    if (!isOpen()) return null;
    const current = sessionState();
    if (current.kind === "closed") return null;
    if (current.kind === "dedicated") return current.terminalId;
    const creation = createState();
    if (creation.kind === "creating") return creation.heldId;
    return current.selectedId;
  });
  const liveTerminals = createMemo<readonly TerminalInfo[]>(() => {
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
  const retainedRemote = createMemo<TerminalInfo | null>((prev = null) => {
    const targetId = openTargetId();
    if (!targetId) return null;
    const targetHostId = hostIdFromKey(targetId);
    if (!targetHostId) return null;
    const live = liveTerminals().find((t) => t.id === targetId);
    if (live) return live;
    if (!prev || prev.id !== targetId) return null;
    const hostOnline = remoteHosts().some((h) => h.hostId === targetHostId);
    if (hostOnline && targetHostId in remoteTerminals()) return null;
    return prev;
  });
  const terminals = createMemo<readonly TerminalInfo[]>(() => {
    const live = liveTerminals();
    const retained = retainedRemote();
    const listed = retained && !live.some((t) => t.id === retained.id) ? [...live, retained] : live;
    const pending = starts();
    if (!pending.size) return listed;
    const merged = listed.filter((t) => !pending.has(t.id));
    for (const terminal of pending.values()) {
      if (terminal !== "closed") merged.push(terminal);
    }
    return merged;
  });
  const scopeCwd = createMemo(() => normalizeFsPath(options.scope()?.cwd) || null);
  const groups = createMemo(() => partitionTerminals(terminals(), options.scope()));
  const ordered = createMemo(() => [...groups().local, ...groups().other]);
  const hasTerminals = createMemo(() => terminals().length > 0);
  const active = createMemo<TerminalInfo | null>((shown = null) => {
    if (!isOpen()) return shown;
    const targetId = openTargetId();
    return targetId ? (terminals().find((t) => t.id === targetId) ?? null) : null;
  });
  const activeId = createMemo(() => active()?.id ?? null);

  const recordSelection = (id: string) => {
    lastActiveId = id;
    if (lastUsedAt.get(id) !== useTick) lastUsedAt.set(id, ++useTick);
  };
  const dispatchSession = (event: TerminalSessionEvent) => {
    const next = setSessionState((prev) => reduceTerminalSession(prev, event));
    if (
      next.kind === "normal" &&
      next.selectedId &&
      untrack(terminals).some((t) => t.id === next.selectedId)
    )
      recordSelection(next.selectedId);
  };
  createEffect(
    () => (isOpen() && sessionState().kind === "normal" && !creating() ? activeId() : null),
    (id) => {
      if (id) recordSelection(id);
    },
  );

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

  createEffect(
    () => {
      const inactive = [];
      for (const [id, terminal] of starts()) {
        if (terminal === "closed") continue;
        const { startup } = terminal;
        if (startup.kind === "failed" || !startup.input) continue;
        const online = clientForTerminal(id) !== null;
        if (online && openTargetId() === id) continue;
        inactive.push({ id, terminal, online });
      }
      return inactive;
    },
    (inactive) => {
      for (const { id, terminal, online } of inactive) {
        const { startup } = terminal;
        if (startup.kind === "failed") continue;
        startup.input?.drain();
        if (startup.kind === "attaching") setStart(id, undefined);
        else if (!online) setStart(id, { ...terminal, startup: { kind: "creating", input: null } });
      }
    },
  );

  createEffect(
    () => ({ list: liveTerminals(), pending: untrack(starts) }),
    ({ list, pending }, previous) => {
      if (!previous) return;
      for (const [id, terminal] of pending) {
        if (
          terminal === "closed" ||
          terminal.startup.kind === "failed" ||
          !untrack(() => clientForTerminal(id))
        )
          continue;
        if (previous.list.some((item) => item.id === id) && !list.some((item) => item.id === id)) {
          setStart(id, {
            ...terminal,
            startup: { kind: "failed", message: untrack(i18n).t("terminals.canvas.processExited") },
          });
        }
      }
    },
  );

  const isTerminalOnline = (terminalKey: string): boolean =>
    clientForTerminal(terminalKey) !== null;

  const keyHostLabelFor = (terminalKey: HostKeyInput): string | null => {
    if (!options.multiHost()) return null;
    const hostId = hostIdFromKey(terminalKey);
    if (!hostId) return null;
    return (
      remoteHosts().find((p) => p.hostId === hostId)?.hostLabel ??
      options.remoteHostLabel?.(hostId) ??
      hostId
    );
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

  const primaryHomeDir = createMemo<string | null>((last = null) => {
    const host = client();
    return host ? hostHomeDir(host) : last;
  });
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

  createEffect(
    () => {
      void listAttempt();
      return client();
    },
    (host) => {
      if (!host) return undefined;
      let current = true;
      setListPhase({ kind: "pending" });

      const apply = (list: TerminalList) => {
        if (current) setPrimaryTerminals(list.terminals);
      };
      let observation: ReturnType<RenDaemonClient["observeTerminals"]>;
      try {
        observation = host.observeTerminals({});
      } catch (err) {
        setListPhase({ kind: "failed", error: untrack(() => errorText(err)) });
        return undefined;
      }
      const off = observation.subscribe({
        snapshot: (list) => {
          apply(list);
          if (!current) return;
          setListPhase({ kind: "ready" });
        },
        update: apply,
        error: (err) => {
          if (current) setListPhase({ kind: "failed", error: errorText(err) });
        },
      });
      return () => {
        current = false;
        off();
        void observation.release().catch(() => {});
      };
    },
  );

  observeHosts(
    () => options.remoteHosts().map(({ hostId, client }) => ({ key: hostId, client })),
    ({ key: hostId, client }, current) => {
      const release = subscribeWithRenewal(
        client.admin,
        (lost) => {
          let obs: ReturnType<RenDaemonClient["observeTerminals"]>;
          try {
            obs = client.observeTerminals({});
          } catch {
            lost();
            return () => {};
          }
          let alive = true;
          const applyRemote = (list: TerminalList) => {
            if (!alive || !current()) return;
            const primaryId = untrack(options.primaryHostId);
            const scoped = list.terminals.map((terminal) =>
              scopeRemoteTerminal(terminal, hostId, primaryId),
            );
            setRemoteTerminals((prev) => ({ ...prev, [hostId]: scoped }));
          };
          const off = obs.subscribe({
            snapshot: applyRemote,
            update: applyRemote,
            error: lost,
          });
          return () => {
            alive = false;
            off();
            void obs.release().catch(() => {});
          };
        },
        {
          onLost: () =>
            setRemoteTerminals((prev) => (hostId in prev ? prev : { ...prev, [hostId]: [] })),
        },
      );
      return () => {
        release();
        setRemoteTerminals((prev) => {
          if (!(hostId in prev)) return prev;
          const next = { ...prev };
          delete next[hostId];
          return next;
        });
      };
    },
  );

  const waitingForRemote = () => {
    const id = options.scope()?.hostId ?? hostIdFromKey(options.threadId());
    if (!id) return false;
    if (remoteHosts().some((host) => host.hostId === id)) return !(id in remoteTerminals());
    return !connected() || options.remoteHostPending?.(asHostId(id));
  };

  createEffect(
    () => {
      const current = sessionState();
      if (!isOpen() || current.kind !== "normal" || !current.pendingCascade) return undefined;
      if (waitingForRemote()) return undefined;
      const cascade = current.pendingCascade;
      const list = terminals();
      const ready = connected() && listState() === "ready";
      const currentId = current.selectedId;
      const currentLive = currentId !== null && list.some((t) => t.id === currentId);
      const picked = currentLive
        ? null
        : resolveOpenTerminal({
            groups: groups(),
            sameThread: cascade.sameThread,
            lastActiveId,
            lastUsedAt,
          });
      if (!ready && !picked) return undefined;
      return { selectedId: picked?.id ?? null, clearCascade: ready };
    },
    (cascade) => {
      if (cascade) dispatchSession({ type: "resolve-cascade", ...cascade });
    },
  );

  createEffect(
    activeId,
    () => {
      setActionError(null);
    },
    { defer: true },
  );

  let pendingCreate: TerminalCreateState | null = null;
  const abandonCreate = () => {
    pendingCreate = null;
    setCreateState({ kind: "idle" });
  };
  const close = () => {
    abandonCreate();
    dispatchSession({ type: "close" });
  };
  createEffect(options.threadId, close, { defer: true });
  createEffect(
    connected,
    (isConnected) => {
      if (!isConnected) abandonCreate();
    },
    { defer: true },
  );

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

  const killClosed = async (id: string, host: RenDaemonClient) => {
    try {
      const result = await host.killTerminal(rawIdFromKey(id));
      if (!result.success) throw new Error(i18n().t("terminals.error.stopFailed"));
      patchHostTerminals(hostIdFromKey(id), (list) => list.filter((t) => t.id !== id));
    } catch (err) {
      failWith(err);
    } finally {
      setStart(id, undefined);
    }
  };

  const finishStartup = (id: string, status: TerminalStatus) => {
    const terminal = starts().get(id);
    if (
      !terminal ||
      terminal === "closed" ||
      terminal.startup.kind !== "attaching" ||
      status.kind === "attaching"
    )
      return;
    if (
      status.kind === "exited" ||
      (status.kind === "error" && /^terminal not found\.?$/i.test(status.message))
    ) {
      const message =
        status.kind === "error" ? status.message : i18n().t("terminals.canvas.processExited");

      setStart(id, { ...terminal, startup: { kind: "failed", message } });
      patchHostTerminals(hostIdFromKey(id), (list) => list.filter((t) => t.id !== id));

      return;
    }
    setStart(id, undefined);
  };

  const create = async (
    scope: TerminalScope,
    createOptions?: { name?: string; initialInput?: string; dedicated?: boolean },
  ) => {
    const targetHostId = scope.hostId ?? null;
    const host = clientForHost(targetHostId);
    if (pendingCreate) return;
    const isDedicated = Boolean(createOptions?.dedicated);
    const rawId =
      !isDedicated && host?.admin.getLastServerInfoMessage()?.features?.terminalCreateWithId
        ? createTerminalId()
        : null;
    const id = rawId && toHostKey(targetHostId, rawId, options.primaryHostId());

    const request: TerminalCreateState = {
      kind: "creating",
      heldId: isDedicated ? null : untrack(activeId),
      dedicated: isDedicated,
    };
    setActionError(null);
    if (id) {
      setStart(id, {
        id,
        name: createOptions?.name ?? (pathBasename(scope.cwd) || i18n().t("terminals.singleTitle")),
        cwd: scope.cwd,
        workspaceId: scope.locationId ?? undefined,
        startup: { kind: "creating", input: createTerminalInputQueue() },
      });
      dispatchSession({ type: "created", terminalId: id, dedicated: false });
    } else {
      dispatchSession({ type: "clear-cascade" });
      pendingCreate = request;
      setCreateState(request);
    }

    try {
      if (!host) {
        throw new Error(
          i18n().t(targetHostId ? "errors.common.hostOffline" : "errors.common.notConnected"),
        );
      }
      const res = await host.createTerminal(scope.cwd, createOptions?.name, undefined, {
        ...(rawId ? { terminalId: rawId } : {}),
        ...(scope.locationId ? { workspaceId: rawIdFromKey(scope.locationId) } : {}),
        defaultColors: activeTerminalColors(),
      });
      const { terminal: rawTerminal } = res;
      if (!rawTerminal) throw new Error(res.error ?? i18n().t("terminals.error.startFailed"));
      const pending = id ? starts().get(id) : undefined;
      if (pending === "closed") {
        await killClosed(toHostKey(targetHostId, rawTerminal.id, options.primaryHostId()), host);
        return;
      }
      if (id && pending?.startup.kind !== "creating") return;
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

      patchHostTerminals(targetHostId, (prev) =>
        prev.some((t) => t.id === terminal.id) ? prev : [...prev, terminal],
      );
      if (id) {
        const startup = pending?.startup;
        setStart(
          id,
          startup?.kind === "creating" && startup.input && openTargetId() === id
            ? { ...terminal, startup: { kind: "attaching", input: startup.input } }
            : undefined,
        );
        return;
      }
      if (request !== pendingCreate) return;
      abandonCreate();
      dispatchSession({ type: "created", terminalId: terminal.id, dedicated: isDedicated });
    } catch (err) {
      if (id) {
        const row = starts().get(id);
        setStart(
          id,
          row && row !== "closed"
            ? { ...row, startup: { kind: "failed", message: errorText(err) } }
            : undefined,
        );
        return;
      }
      if (request !== pendingCreate) return;

      abandonCreate();
      failWith(err);
    }
  };

  const runInTerminal = (scope: TerminalScope, command: string, name?: string) => {
    abandonCreate();
    setActionError(null);
    dispatchSession({ type: "open-dedicated", threadId: options.threadId() });

    void create(scope, {
      ...(name !== undefined ? { name } : {}),
      initialInput: command,
      dedicated: true,
    });
  };

  const openDedicatedFailure = (message: string) => {
    abandonCreate();
    dispatchSession({ type: "open-dedicated", threadId: options.threadId() });
    setActionError(message);
  };

  const neighborOf = (terminalId: string, list: readonly TerminalInfo[]): string | null => {
    const idx = list.findIndex((t) => t.id === terminalId);
    if (idx < 0) return null;
    return idx > 0 ? (list[idx - 1]?.id ?? null) : (list.at(1)?.id ?? null);
  };

  const stop = async (terminalId: string) => {
    const targetHostId = hostIdFromKey(terminalId);
    const rawId = rawIdFromKey(terminalId);
    const host = clientForHost(targetHostId);
    if (stoppingIds().has(terminalId)) return;
    const fallbackNeighbor = neighborOf(terminalId, untrack(ordered));
    const start = starts().get(terminalId);
    if (start === "closed") return;
    if (start) {
      const { startup } = start;

      setStart(terminalId, startup.kind === "failed" ? undefined : "closed");
      lastUsedAt.delete(terminalId);
      if (lastActiveId === terminalId) lastActiveId = fallbackNeighbor;
      if (openTargetId() === terminalId)
        dispatchSession({ type: "select", terminalId: fallbackNeighbor });

      if (startup.kind === "attaching" && host) await killClosed(terminalId, host);
      return;
    }

    setActionError(null);
    dispatchSession({ type: "clear-cascade" });
    setStoppingIds((prev) => new Set(prev).add(terminalId));

    const settle = (change: () => void) => {
      change();
      setStoppingIds((prev) => {
        const next = new Set(prev);
        next.delete(terminalId);
        return next;
      });
    };
    try {
      if (!host) {
        throw new Error(
          i18n().t(targetHostId ? "errors.common.hostOffline" : "errors.common.notConnected"),
        );
      }
      const res = await host.killTerminal(rawId);
      if (!res.success) throw new Error(i18n().t("terminals.error.stopFailed"));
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
        lastUsedAt.delete(terminalId);
        const current = untrack(sessionState);
        if (current.kind === "normal" && current.selectedId === terminalId) {
          dispatchSession({ type: "select", terminalId: nextId });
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

    setActionError(null);
    setRenamingIds((prev) => new Set(prev).add(terminalId));

    try {
      if (!host) {
        throw new Error(
          i18n().t(targetHostId ? "errors.common.hostOffline" : "errors.common.notConnected"),
        );
      }
      const res = await host.renameTerminal({ terminalId: rawId, title });
      if (!res.success) throw new Error(res.error ?? i18n().t("terminals.error.renameFailed"));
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

  const open = (terminalId: string | null = null) => {
    abandonCreate();
    setActionError(null);
    const currentThreadId = options.threadId();
    const sameThread = hasOpenedNormally && lastOpenThreadId === currentThreadId;
    hasOpenedNormally = true;
    lastOpenThreadId = currentThreadId;
    dispatchSession({
      type: "open-normal",
      threadId: currentThreadId,
      selectedId: terminalId,
      pendingCascade: terminalId === null ? { sameThread } : null,
    });
  };

  return {
    client,
    clientForTerminal,
    isTerminalOnline,
    keyHostLabelFor,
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
    select: (terminalId: string) => {
      abandonCreate();
      dispatchSession({ type: "select", terminalId });
    },
    create,
    finishStartup,
    retryCreate: (terminal: TerminalInfo) => {
      const { cwd } = terminal;
      if (
        !cwd ||
        terminal.startup?.kind !== "failed" ||
        !clientForTerminal(terminal.id) ||
        creating()
      )
        return;

      void stop(terminal.id);
      void create({
        cwd,
        locationId: terminal.workspaceId ?? null,
        hostId: hostIdFromKey(terminal.id),
      });
    },
    runInTerminal,
    openDedicatedFailure,
    stop,
    rename,
    clearError: () => setActionError(null),
    retryList: () => {
      setListPhase({ kind: "pending" });
      setListAttempt((n) => n + 1);
    },
  };
}
