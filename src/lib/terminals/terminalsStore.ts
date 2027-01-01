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

type TerminalListPhase =
  | { kind: "pending" }
  | { kind: "ready" }
  | { kind: "failed"; error: string };

type TerminalSession =
  | { kind: "closed" }
  | { kind: "dedicated"; threadId: string | undefined; selectedId: string | null }
  | {
      kind: "normal";
      threadId: string | undefined;
      selectedId: string | null;
      restore: "same-thread" | "local" | null;
    };

type TerminalStart = (TerminalInfo & { startup: TerminalStartup }) | "closed";

type PendingCreate = { heldId: string | null };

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
    const sameHost = hostIdFromKey(terminal.id) === scopeHost;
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
  const alias = terminalAlias(terminal);
  return alias ? { title: label, detail: alias } : { title: label };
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

function recentId(list: readonly TerminalInfo[], lastUsed: ReadonlyMap<string, number>) {
  let best = list[0]?.id ?? null;
  let latest = 0;
  for (const { id } of list) {
    const used = lastUsed.get(id) ?? 0;
    if (used > latest) {
      latest = used;
      best = id;
    }
  }
  return best;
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
  const remoteEntries = () =>
    options.remoteHosts().map(({ hostId, client }) => ({ key: hostId, client }));
  const remoteChanges = createMemo<{ clients: Map<string, RenDaemonClient>; removed: string[] }>(
    (previous) => {
      const clients = new Map(remoteEntries().map(({ key, client }) => [key, client]));
      const removed = previous
        ? [...previous.clients.keys()].filter((id) => clients.get(id) !== previous.clients.get(id))
        : [];
      return { clients, removed };
    },
  );
  const [lists, setLists] = createSignal<ReadonlyMap<string | null, readonly TerminalInfo[]>>(
    (previous = new Map<string | null, readonly TerminalInfo[]>()) => {
      const { removed } = remoteChanges();
      if (!removed.length) return previous;
      const next = new Map(previous);
      for (const id of removed) next.delete(id);
      return next;
    },
  );
  const [session, setSession] = createSignal<TerminalSession>({ kind: "closed" });
  const [creation, setCreation] = createSignal<PendingCreate | null>(null);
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

  const creating = () => creation() !== null;
  const listError = () => {
    const phase = listPhase();
    return phase.kind === "failed" ? phase.error : null;
  };
  const error = () => actionError() ?? listError();

  let lastActiveId: string | null = null;
  let lastOpenThreadId: string | undefined | null = null;
  let useTick = 0;
  const lastUsedAt = new Map<string, number>();

  const client = createMemo(() => (options.connState() === "connected" ? options.client() : null));
  const connected = () => client() !== null;
  const remoteHosts = createMemo(() => (connected() ? options.remoteHosts() : []));
  const remoteHost = (id: string) => remoteHosts().find((host) => host.hostId === id);
  const listState = (): TerminalListPhase["kind"] | "offline" =>
    connected() ? listPhase().kind : "offline";
  const openSession = createMemo(() => {
    const current = session();
    return current.kind !== "closed" && current.threadId === options.threadId() ? current : null;
  });
  const isOpen = createMemo(() => openSession() !== null);
  const openTargetId = createMemo(() => {
    const current = openSession();
    const pending = creation();
    return current?.kind === "normal" && pending ? pending.heldId : (current?.selectedId ?? null);
  });
  const liveTerminals = createMemo<readonly TerminalInfo[]>(() => {
    const byHost = lists();
    const local = byHost.get(null) ?? [];
    const peers = remoteHosts();
    return peers.length
      ? local.concat(peers.flatMap(({ hostId }) => byHost.get(hostId) ?? []))
      : local;
  });
  const retainedRemote = createMemo<TerminalInfo | null>((prev = null) => {
    const targetId = openTargetId();
    const hostId = hostIdFromKey(targetId);
    if (!hostId) return null;
    const list = remoteHost(hostId) && lists().get(hostId);
    if (list) return list.find((t) => t.id === targetId) ?? null;
    return prev?.id === targetId ? prev : null;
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
  const changeSession = (update: (prev: TerminalSession) => TerminalSession) => {
    const next = setSession(update);
    if (
      next.kind === "normal" &&
      next.selectedId &&
      untrack(terminals).some((t) => t.id === next.selectedId)
    )
      recordSelection(next.selectedId);
  };
  const select = (selectedId: string | null) =>
    changeSession((prev) =>
      prev.kind === "normal" ? { ...prev, selectedId, restore: null } : prev,
    );
  const cancelRestore = () =>
    changeSession((prev) =>
      prev.kind === "normal" && prev.restore ? { ...prev, restore: null } : prev,
    );

  createEffect(
    () => (openSession()?.kind === "normal" && !creating() ? activeId() : null),
    (id) => {
      if (id) recordSelection(id);
    },
  );

  const locationSourcesForHost = (hostId: string | null): Omit<LocationSources, "scopeCwd"> => {
    if (!hostId) return options.locationSources();
    return remoteHost(hostId)?.locationSources() ?? { locations: [], projects: [] };
  };

  const clientForHost = (hostId: string | null) =>
    hostId ? (remoteHost(hostId)?.client ?? null) : client();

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
        inactive.push({ id, terminal, online, input: startup.input });
      }
      return inactive;
    },
    (inactive) => {
      for (const { id, terminal, online, input } of inactive) {
        input.drain();
        if (terminal.startup.kind === "attaching") setStart(id, undefined);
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
    return remoteHost(hostId)?.hostLabel ?? options.remoteHostLabel?.(hostId) ?? hostId;
  };

  const onlineHosts = createMemo<readonly HostOption[]>(() => {
    const listed = remoteHosts();
    if (listed.length === 0) return [];
    return buildHostOptions({
      primaryLabel: options.primaryHostLabel(),
      remoteHosts: listed.map((remoteHost) => ({
        serverId: remoteHost.hostId,
        label: remoteHost.hostLabel,
      })),
    });
  });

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
    if (!scope) return locations().home?.scope ?? null;
    const cwd = normalizeFsPath(scope.cwd);
    if (!cwd) return null;
    const { hostId } = scope;
    const exact = locationSourcesForHost(hostId ?? null).locations.find(
      (w) => !w.archivingAt && normalizeFsPath(w.workspaceDirectory) === cwd,
    );
    return { locationId: exact?.id ?? null, cwd: scope.cwd, ...(hostId ? { hostId } : {}) };
  };

  const offlineError = (hostId: string | null) =>
    new Error(i18n().t(hostId ? "errors.common.hostOffline" : "errors.common.notConnected"));

  const failWith = (err: unknown) => setActionError(errorText(err));

  const patchHostTerminals = (
    hostId: string | null,
    update: (list: readonly TerminalInfo[]) => readonly TerminalInfo[],
  ) => setLists((prev) => new Map(prev).set(hostId, update(prev.get(hostId) ?? [])));

  const observeList = (
    host: RenDaemonClient,
    hostId: string | null,
    fail: (err: unknown) => void,
  ) => {
    let observation: ReturnType<RenDaemonClient["observeTerminals"]>;
    try {
      observation = host.observeTerminals({});
    } catch (err) {
      fail(err);
      return () => {};
    }
    let alive = true;
    const apply = (list: TerminalList) => {
      if (!alive) return;
      const primaryId = untrack(options.primaryHostId);
      const items = hostId
        ? list.terminals.map((terminal) => scopeRemoteTerminal(terminal, hostId, primaryId))
        : list.terminals;
      patchHostTerminals(hostId, () => items);
    };
    const off = observation.subscribe({
      snapshot: (list) => {
        apply(list);
        if (alive && !hostId) setListPhase({ kind: "ready" });
      },
      update: apply,
      error: (err) => {
        if (alive) fail(err);
      },
    });
    return () => {
      alive = false;
      off();
      void observation.release().catch(() => {});
    };
  };

  createEffect(
    () => ({ host: client(), attempt: listAttempt() }),
    ({ host }) => {
      if (!host) return undefined;
      setListPhase({ kind: "pending" });
      return observeList(host, null, (err) =>
        setListPhase({ kind: "failed", error: untrack(() => errorText(err)) }),
      );
    },
  );

  observeHosts(remoteEntries, ({ key, client }) =>
    subscribeWithRenewal(client.admin, (lost) => observeList(client, key, lost), {
      onLost: () => setLists((prev) => (prev.has(key) ? prev : new Map(prev).set(key, []))),
    }),
  );

  const waitingForRemote = () => {
    const id = options.scope()?.hostId ?? hostIdFromKey(options.threadId());
    if (!id) return false;
    if (remoteHost(id)) return !lists().has(id);
    return !connected() || options.remoteHostPending?.(asHostId(id));
  };

  createEffect(
    () => {
      const current = openSession();
      if (current?.kind !== "normal" || !current.restore || waitingForRemote()) return undefined;
      const list = terminals();
      const ready = listState() === "ready";
      if (list.some((t) => t.id === current.selectedId))
        return ready ? { ...current, restore: null } : undefined;
      const last = list.find((t) => t.id === lastActiveId)?.id;
      const { local, other } = groups();
      const selectedId =
        (current.restore === "same-thread" && last) ||
        recentId(local, lastUsedAt) ||
        last ||
        recentId(other, lastUsedAt);
      if (!selectedId && !ready) return undefined;
      return {
        ...current,
        selectedId: selectedId ?? current.selectedId,
        restore: ready ? null : current.restore,
      };
    },
    (next) => {
      if (next) changeSession((prev) => (prev.kind === "normal" && prev.restore ? next : prev));
    },
  );

  createEffect(
    activeId,
    () => {
      setActionError(null);
    },
    { defer: true },
  );

  let pendingCreate: PendingCreate | null = null;
  const abandonCreate = () => {
    pendingCreate = setCreation(null);
  };
  const close = () => {
    abandonCreate();
    setSession({ kind: "closed" });
  };
  createEffect(options.threadId, close, { defer: true });
  createEffect(
    connected,
    (isConnected) => {
      if (!isConnected) abandonCreate();
    },
    { defer: true },
  );

  const removeTerminal = (id: string) =>
    patchHostTerminals(hostIdFromKey(id), (list) => list.filter((t) => t.id !== id));

  const killClosed = async (id: string, host: RenDaemonClient) => {
    try {
      const result = await host.killTerminal(rawIdFromKey(id));
      if (!result.success) throw new Error(i18n().t("terminals.error.stopFailed"));
      removeTerminal(id);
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
      removeTerminal(id);

      return;
    }
    setStart(id, undefined);
  };

  const create = async (
    scope: TerminalScope,
    createOptions: { name?: string; initialInput?: string; dedicated?: boolean } = {},
  ) => {
    const { name, initialInput, dedicated } = createOptions;
    const targetHostId = scope.hostId ?? null;
    const host = clientForHost(targetHostId);
    if (pendingCreate) return;
    const rawId =
      !dedicated && host?.admin.getLastServerInfoMessage()?.features?.terminalCreateWithId
        ? createTerminalId()
        : null;
    const id = rawId && toHostKey(targetHostId, rawId, options.primaryHostId());

    const request = { heldId: dedicated ? null : untrack(activeId) };
    setActionError(null);
    if (id) {
      setStart(id, {
        id,
        name: name ?? (pathBasename(scope.cwd) || i18n().t("terminals.singleTitle")),
        cwd: scope.cwd,
        workspaceId: scope.locationId ?? undefined,
        startup: { kind: "creating", input: createTerminalInputQueue() },
      });
      select(id);
    } else {
      cancelRestore();
      pendingCreate = setCreation(request);
    }

    try {
      if (!host) throw offlineError(targetHostId);
      const res = await host.createTerminal(scope.cwd, name, undefined, {
        ...(rawId ? { terminalId: rawId } : {}),
        ...(scope.locationId ? { workspaceId: rawIdFromKey(scope.locationId) } : {}),
        defaultColors: activeTerminalColors(),
      });
      const { terminal: rawTerminal } = res;
      if (!rawTerminal) throw new Error(res.error ?? i18n().t("terminals.error.startFailed"));
      const terminal = targetHostId
        ? scopeRemoteTerminal(rawTerminal, targetHostId, options.primaryHostId())
        : rawTerminal;
      let input: ReturnType<typeof createTerminalInputQueue> | null = null;
      if (id) {
        const pending = starts().get(id);
        if (pending === "closed") {
          await killClosed(terminal.id, host);
          return;
        }
        if (pending?.startup.kind !== "creating") return;
        input = pending.startup.input;
      }
      if (initialInput) {
        try {
          host.sendTerminalInput(rawTerminal.id, {
            type: "input",
            data: `${initialInput}\r`,
          });
        } catch {
          void 0;
        }
      }
      patchHostTerminals(targetHostId, (prev) =>
        prev.some((t) => t.id === terminal.id) ? prev : [...prev, terminal],
      );
      if (id) {
        setStart(
          id,
          input && openTargetId() === id
            ? { ...terminal, startup: { kind: "attaching", input } }
            : undefined,
        );
        return;
      }
      if (request !== pendingCreate) return;
      abandonCreate();
      if (dedicated) {
        setSession((prev) =>
          prev.kind === "dedicated" ? { ...prev, selectedId: terminal.id } : prev,
        );
      } else select(terminal.id);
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

  const openDedicated = (message: string | null) => {
    abandonCreate();
    setSession({ kind: "dedicated", threadId: options.threadId(), selectedId: null });
    setActionError(message);
  };

  const runInTerminal = (scope: TerminalScope, command: string, name?: string) => {
    openDedicated(null);
    void create(scope, {
      ...(name !== undefined ? { name } : {}),
      initialInput: command,
      dedicated: true,
    });
  };

  const neighborOf = (id: string, list: readonly TerminalInfo[]) => {
    const index = list.findIndex((t) => t.id === id);
    return list[index === 0 ? 1 : index - 1]?.id ?? null;
  };

  const forget = (id: string, neighbor: string | null) => {
    lastUsedAt.delete(id);
    if (lastActiveId === id) lastActiveId = neighbor;
  };

  const stop = async (terminalId: string) => {
    if (stoppingIds().has(terminalId)) return;
    const start = starts().get(terminalId);
    if (start === "closed") return;
    const host = clientForTerminal(terminalId);
    const fallback = neighborOf(terminalId, untrack(ordered));
    if (start) {
      const { startup } = start;

      setStart(terminalId, startup.kind === "failed" ? undefined : "closed");
      forget(terminalId, fallback);
      if (openTargetId() === terminalId) select(fallback);
      if (startup.kind === "attaching" && host) await killClosed(terminalId, host);
      return;
    }

    setActionError(null);
    cancelRestore();
    setStoppingIds((prev) => new Set(prev).add(terminalId));

    try {
      if (!host) throw offlineError(hostIdFromKey(terminalId));
      const res = await host.killTerminal(rawIdFromKey(terminalId));
      if (!res.success) throw new Error(i18n().t("terminals.error.stopFailed"));
      const list = untrack(ordered);
      const next = neighborOf(terminalId, list) ?? list.find((t) => t.id === fallback)?.id ?? null;
      removeTerminal(terminalId);
      forget(terminalId, next);
      const current = untrack(session);
      if (current.kind === "normal" && current.selectedId === terminalId) select(next);
    } catch (err) {
      failWith(err);
    } finally {
      setStoppingIds((prev) => {
        const next = new Set(prev);
        next.delete(terminalId);
        return next;
      });
    }
  };

  const rename = async (terminalId: string, title: string): Promise<boolean> => {
    const { hostId: targetHostId, rawId } = parseHostKey(terminalId);
    const host = clientForHost(targetHostId);
    if (renamingIds().has(terminalId)) return false;

    setActionError(null);
    setRenamingIds((prev) => new Set(prev).add(terminalId));

    try {
      if (!host) throw offlineError(targetHostId);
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
    const threadId = options.threadId();
    const restore = lastOpenThreadId === threadId ? "same-thread" : "local";
    lastOpenThreadId = threadId;
    changeSession(() => ({
      kind: "normal",
      threadId,
      selectedId: terminalId,
      restore: terminalId === null ? restore : null,
    }));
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
      select(terminalId);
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
    openDedicatedFailure: (message: string) => openDedicated(message),
    stop,
    rename,
    clearError: () => setActionError(null),
    retryList: () => {
      setListPhase({ kind: "pending" });
      setListAttempt((n) => n + 1);
    },
  };
}
