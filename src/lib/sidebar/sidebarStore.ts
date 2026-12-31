import {
  createEffect,
  createMemo,
  createSignal,
  mapArray,
  onCleanup,
  type Accessor,
} from "solid-js";
import { asRecord } from "@ren/protocol/ren/records";
import { normalizeSidebarState, SIDEBAR_PLUGIN_ID } from "@ren/protocol/ren/sidebar";
import { hostIdFromKey, parseHostKey, toHostKey } from "../daemon/hostRef";
import type { PeerChannel } from "../daemon/hostPool";
import type { StoreAccessors } from "../storeAccessors";
import { reportActionFailure } from "../actionFailure";
import { invokeRenRpc } from "../daemon/daemonRpc";
import { i18n } from "../i18n/runtime";
import { readStoredJson, writeStoredJson } from "../platform/browserStorage";
import {
  isDaemonRejection,
  subscribePlugin,
  type PluginRpcClient,
} from "../daemon/pluginSubscription";
import { applyUsagePin, applyUsageReorder, setUsageHidden } from "../usage/usageSidebar";
import {
  addSidebarFolder,
  deleteSidebarFolder,
  landDetachedThread,
  moveAndUnpinThread,
  moveSidebarFolder,
  moveThreadToFolder,
  recordHarnessPref,
  recordNewThreadChoice,
  renameSidebarFolder,
  resolveFolderMovePlacement,
  clearProjectDefaults,
  setDefaultProject,
  setProjectLocation,
  setProjectDefault,
  setSidebarSortMode,
  setThreadPinned,
  setThreadUnread,
  type ProjectDefault,
  type ProjectLocationDefaults,
  type SidebarSectionKey,
  type SidebarState,
} from "./sidebar";

const LOCAL_UI_KEY = "ren.sidebar.ui.v1";
const STATE_CACHE_KEY = "ren.sidebar.state.v1";
const MAX_CONFLICT_RETRIES = 4;

type SidebarChange = (state: SidebarState) => SidebarState;

export type CollapsedSections = Partial<Record<SidebarSectionKey, boolean>>;

export type SidebarStore = StoreAccessors<ReturnType<typeof createSidebarStore>>;

function createCollapseState<Id extends string>(
  key: "collapsedFolders" | "collapsedSections",
  saved: Record<string, unknown> | null,
) {
  let current = Object.fromEntries(
    Object.entries(asRecord(saved?.[key]) ?? {}).filter(
      (entry): entry is [string, boolean] => typeof entry[1] === "boolean",
    ),
  );
  const [values, setValues] = createSignal(current);
  const save = (next: Record<string, boolean>) => {
    current = next;
    setValues(next);
    writeStoredJson(LOCAL_UI_KEY, { ...asRecord(readStoredJson(LOCAL_UI_KEY)), [key]: next });
  };
  const toggle = (id: Id) => save({ ...current, [id]: !current[id] });
  const expand = (id: Id) => {
    if (current[id]) toggle(id);
  };
  return { values, toggle, expand, save, current: () => current };
}

function sameSidebarState(a: SidebarState, b: SidebarState): boolean {
  return a === b || JSON.stringify(a) === JSON.stringify(b);
}

function createSyncedSidebar(
  client: Accessor<PluginRpcClient | null>,
  onSynced?: (state: SidebarState) => void,
) {
  const primary = Boolean(onSynced);
  const initialCached = normalizeSidebarState(primary ? readStoredJson(STATE_CACHE_KEY) : null);
  const [state, setState] = createSignal<SidebarState>(initialCached);
  const [initialSettled, setInitialSettled] = createSignal(false);
  let latestState: SidebarState = initialCached;
  let serverBase: SidebarState = initialCached;
  let serverLoaded = false;
  let pending: SidebarChange[] = [];
  const replay = () =>
    pending.reduce(
      (state, change) => normalizeSidebarState(change(state), serverBase.rev),
      serverBase,
    );
  let flushInFlight = false;
  let deferredRemote: SidebarState | null = null;
  let connected: PluginRpcClient | null = null;

  const recomputeOptimistic = () => {
    const next = replay();
    if (!sameSidebarState(latestState, next)) {
      latestState = next;
      setState(next);
    }
    if (serverLoaded && pending.length === 0) {
      onSynced?.(next);
    }
  };

  const applyRemote = (raw: unknown) => {
    const remote = normalizeSidebarState(raw);
    if (flushInFlight) {
      if (!deferredRemote || remote.rev >= deferredRemote.rev) deferredRemote = remote;
      return;
    }
    if (!serverLoaded || remote.rev >= serverBase.rev) {
      serverBase = remote;
      serverLoaded = true;
      recomputeOptimistic();
      setInitialSettled(true);
      void flush();
    }
  };

  const flush = async () => {
    const owner = connected;
    if (!owner || flushInFlight || pending.length === 0) return;
    flushInFlight = true;
    try {
      let conflictRetries = 0;
      while (pending.length > 0) {
        const batchCount = pending.length;
        const candidate = replay();
        let outcome: { saved: boolean; state: unknown } | null = null;
        try {
          outcome = await invokeRenRpc(owner, SIDEBAR_PLUGIN_ID, "save", candidate);
        } catch (err) {
          if (!isDaemonRejection(err)) return;
        }
        if (owner !== connected) return;
        if (outcome) {
          serverBase = normalizeSidebarState(outcome.state);
          serverLoaded = true;
        }
        if (outcome && !outcome.saved && conflictRetries < MAX_CONFLICT_RETRIES) {
          conflictRetries++;
        } else {
          pending = pending.slice(batchCount);
          conflictRetries = 0;
          if (!outcome?.saved) reportActionFailure(i18n().t("sidebar.store.saveFailed"));
        }
        recomputeOptimistic();
      }
    } finally {
      flushInFlight = false;
      const deferred = deferredRemote;
      deferredRemote = null;
      if (deferred) applyRemote(deferred);
    }
  };

  const enqueue = (change: SidebarChange) => {
    if (!primary && (!connected || !serverLoaded)) return;
    pending.push(change);
    recomputeOptimistic();
    void flush();
  };

  const action =
    <Args extends unknown[]>(change: (state: SidebarState, ...args: Args) => SidebarState) =>
    (...args: Args) =>
      enqueue((state) => change(state, ...args));

  createEffect(
    () => client(),
    (current) => {
      connected = current;
      serverLoaded = false;
      deferredRemote = null;
      if (!current) return undefined;
      return subscribePlugin(current, SIDEBAR_PLUGIN_ID, {
        onEvent: applyRemote,
        onUnavailable: () => setInitialSettled(primary),
      });
    },
  );

  onCleanup(() => {
    connected = null;
  });

  return {
    state,
    initialSettled,
    setSortMode: action(setSidebarSortMode),
    setThreadPinned: action(setThreadPinned),
    moveThreadToFolder: action(moveThreadToFolder),
    moveAndUnpinThread: action(moveAndUnpinThread),
    landDetachedThread: action(landDetachedThread),
    setThreadUnread: action(setThreadUnread),
    createFolder(name: string, options?: { id?: string; moveThreadId?: string | null }) {
      const trimmed = name.trim().slice(0, 48);
      if (!trimmed) return null;
      const id = options?.id ?? crypto.randomUUID().slice(0, 8);
      const thread = options?.moveThreadId;
      enqueue((state) => {
        const { state: next, folder } = addSidebarFolder(state, trimmed, id);
        return folder && thread ? moveAndUnpinThread(next, thread, folder.id) : next;
      });
      return id;
    },
    renameFolder(folderId: string, name: string) {
      if (name.trim()) enqueue((state) => renameSidebarFolder(state, folderId, name));
    },
    moveFolder(folderId: string, toIndex: number) {
      const placement = resolveFolderMovePlacement(latestState.folders, folderId, toIndex);
      if (placement) enqueue((state) => moveSidebarFolder(state, folderId, placement));
    },
    deleteFolder: action(deleteSidebarFolder),
    setDefaultProject: action(setDefaultProject),
    setProjectLocation: action(setProjectLocation),
    clearProjectDefaults: action(clearProjectDefaults),
    setProjectDefault: action(setProjectDefault),
    recordNewThreadChoice: action(recordNewThreadChoice),
    recordHarnessPref: action(recordHarnessPref),
    setUsagePinned: action(applyUsagePin),
    reorderUsage: action(applyUsageReorder),
    setUsageHidden(key: string, hidden: boolean) {
      if (key.trim()) enqueue((state) => setUsageHidden(state, key, hidden));
    },
  };
}

export function createSidebarStore(
  client: Accessor<PluginRpcClient | null>,
  channels: Accessor<readonly PeerChannel[]> = () => [],
) {
  const saved = asRecord(readStoredJson(LOCAL_UI_KEY));
  const folders = createCollapseState<string>("collapsedFolders", saved);
  const sections = createCollapseState<SidebarSectionKey>("collapsedSections", saved);
  const primary = createSyncedSidebar(client, (state) => {
    writeStoredJson(STATE_CACHE_KEY, state);
    const ids = new Set(state.folders.map((folder) => folder.id));
    const current = folders.current();
    const removed = Object.keys(current).filter((id) => !ids.has(id));
    if (!removed.length) return;
    const next = { ...current };
    for (const id of removed) delete next[id];
    folders.save(next);
  });
  const peers = createMemo(
    mapArray(channels, (channel) => ({
      hostId: channel.hostId,
      store: createSyncedSidebar(() => channel.client.admin),
    })),
  );
  const peer = (
    hostId: string,
  ): Pick<
    typeof primary,
    | "state"
    | "initialSettled"
    | "setDefaultProject"
    | "setProjectLocation"
    | "setProjectDefault"
    | "clearProjectDefaults"
    | "recordHarnessPref"
  > | null => {
    const store = peers().find((entry) => entry.hostId === hostId)?.store;
    return store?.initialSettled() ? store : null;
  };

  return {
    ...primary,
    peer,
    collapsedFolders: folders.values,
    collapsedSections: sections.values,
    toggleFolderCollapsed: folders.toggle,
    toggleSectionCollapsed: sections.toggle,
    expandSection: sections.expand,
    expandFolder(id: string) {
      sections.expand("folders");
      folders.expand(id);
    },
  };
}

export interface ProjectDefaults extends ProjectLocationDefaults {
  clearProjectDefaults: (projectId: string) => void;
  profiles: Record<string, ProjectDefault>;
  setProfile: (projectId: string, value: ProjectDefault | null) => void;
}

export type ProjectDefaultsStore = Pick<
  SidebarStore,
  | "state"
  | "setProjectDefault"
  | "setDefaultProject"
  | "setProjectLocation"
  | "clearProjectDefaults"
> &
  Partial<Pick<SidebarStore, "peer">>;

export function createProjectDefaultsFor(
  sidebar: ProjectDefaultsStore,
  available: (hostId: string) => boolean,
) {
  return (hostId: string | null): ProjectDefaults | null => {
    if (hostId && !available(hostId)) return null;
    const store = hostId ? sidebar.peer?.(hostId) : sidebar;
    if (!store) return null;
    return {
      get defaultProjectId() {
        const key = sidebar.state().defaultProjectId;
        if (!key) return null;
        const pin = parseHostKey(key);
        return pin.hostId === hostId ? pin.rawId : null;
      },
      get locations() {
        return store.state().projectLocationDefaults ?? {};
      },
      setDefaultProject: (id) => {
        if (id) sidebar.setDefaultProject(toHostKey(hostId, id));
        else if (hostIdFromKey(sidebar.state().defaultProjectId) === hostId)
          sidebar.setDefaultProject(null);
      },
      setProjectLocation: store.setProjectLocation,
      clearProjectDefaults: (id) => {
        store.clearProjectDefaults(id);
        if (hostId && sidebar.state().defaultProjectId === toHostKey(hostId, id)) {
          sidebar.setDefaultProject(null);
        }
      },
      get profiles() {
        return store.state().projectDefaults ?? {};
      },
      setProfile: store.setProjectDefault,
    };
  };
}
