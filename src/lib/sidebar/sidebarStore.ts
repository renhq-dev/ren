import {
  createEffect,
  createMemo,
  createSignal,
  mapArray,
  onCleanup,
  type Accessor,
} from "solid-js";
import {
  type ProjectLocationMode,
  normalizeSidebarState,
  SIDEBAR_PLUGIN_ID,
} from "@ren/protocol/ren/sidebar";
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
import {
  applyUsagePin,
  applyUsageReorder,
  setUsageHidden,
  type UsagePinIntent,
  type UsageReorderIntent,
} from "../usage/usageSidebar";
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
  type FolderMovePlacement,
  type HarnessDraftPref,
  type NewThreadChoiceInput,
  type ProjectDefault,
  type ProjectLocationDefaults,
  type SidebarSectionKey,
  type SidebarSortMode,
  type SidebarState,
} from "./sidebar";

const LOCAL_UI_KEY = "ren.sidebar.ui.v1";
const STATE_CACHE_KEY = "ren.sidebar.state.v1";
const MAX_CONFLICT_RETRIES = 4;

type SidebarIntent =
  | { kind: "setSortMode"; sortMode: SidebarSortMode }
  | { kind: "setThreadPinned"; threadId: string; pinned: boolean }
  | { kind: "moveThreadToFolder"; threadId: string; folderId: string | null }
  | { kind: "moveAndUnpinThread"; threadId: string; folderId: string | null }
  | { kind: "landDetachedThread"; threadId: string }
  | { kind: "setThreadUnread"; threadId: string; unread: boolean }
  | { kind: "createFolder"; id: string; name: string; moveThreadId: string | null }
  | { kind: "renameFolder"; folderId: string; name: string }
  | { kind: "moveFolder"; folderId: string; placement: FolderMovePlacement }
  | { kind: "deleteFolder"; folderId: string }
  | { kind: "setDefaultProject"; projectId: string | null }
  | { kind: "setProjectLocation"; projectId: string; mode: ProjectLocationMode }
  | { kind: "clearProjectDefaults"; projectId: string }
  | { kind: "setProjectDefault"; projectId: string; value: ProjectDefault | null }
  | { kind: "recordNewThreadChoice"; input: NewThreadChoiceInput }
  | { kind: "recordHarnessPref"; harnessId: string; pref: HarnessDraftPref }
  | { kind: "setUsagePinned"; input: UsagePinIntent }
  | { kind: "reorderUsage"; input: UsageReorderIntent }
  | { kind: "setUsageHidden"; key: string; hidden: boolean };

export type CollapsedSections = Partial<Record<SidebarSectionKey, boolean>>;

export type SidebarStore = StoreAccessors<ReturnType<typeof createSidebarStore>>;

interface LocalUi {
  collapsedFolders: Record<string, boolean>;
  collapsedSections: CollapsedSections;
}

function loadLocalUi(): LocalUi {
  const saved = readStoredJson(LOCAL_UI_KEY) as Partial<LocalUi> | null;
  const load = <T extends object>(value: T | undefined) =>
    value && typeof value === "object" ? value : ({} as T);
  return {
    collapsedFolders: load(saved?.collapsedFolders),
    collapsedSections: load(saved?.collapsedSections),
  };
}

function saveLocalUi(patch: Partial<LocalUi>): void {
  writeStoredJson(LOCAL_UI_KEY, {
    ...(readStoredJson(LOCAL_UI_KEY) as Partial<LocalUi> | null),
    ...patch,
  });
}

function sameSidebarState(a: SidebarState, b: SidebarState): boolean {
  return a === b || JSON.stringify(a) === JSON.stringify(b);
}

function applyIntent(state: SidebarState, intent: SidebarIntent): SidebarState {
  switch (intent.kind) {
    case "setSortMode":
      return setSidebarSortMode(state, intent.sortMode);
    case "setThreadPinned":
      return setThreadPinned(state, intent.threadId, intent.pinned);
    case "moveThreadToFolder":
      return moveThreadToFolder(state, intent.threadId, intent.folderId);
    case "moveAndUnpinThread":
      return moveAndUnpinThread(state, intent.threadId, intent.folderId);
    case "landDetachedThread":
      return landDetachedThread(state, intent.threadId);
    case "setThreadUnread":
      return setThreadUnread(state, intent.threadId, intent.unread);
    case "createFolder": {
      const { state: next, folder } = addSidebarFolder(state, intent.name, intent.id);
      if (!folder) return state;
      return intent.moveThreadId ? moveAndUnpinThread(next, intent.moveThreadId, folder.id) : next;
    }
    case "renameFolder":
      return renameSidebarFolder(state, intent.folderId, intent.name);
    case "moveFolder":
      return moveSidebarFolder(state, intent.folderId, intent.placement);
    case "deleteFolder":
      return deleteSidebarFolder(state, intent.folderId);
    case "setDefaultProject":
      return setDefaultProject(state, intent.projectId);
    case "setProjectLocation":
      return setProjectLocation(state, intent.projectId, intent.mode);
    case "clearProjectDefaults":
      return clearProjectDefaults(state, intent.projectId);
    case "setProjectDefault":
      return setProjectDefault(state, intent.projectId, intent.value);
    case "recordNewThreadChoice":
      return recordNewThreadChoice(state, intent.input);
    case "recordHarnessPref":
      return recordHarnessPref(state, intent.harnessId, intent.pref);
    case "setUsagePinned":
      return applyUsagePin(state, intent.input);
    case "reorderUsage":
      return applyUsageReorder(state, intent.input);
    case "setUsageHidden":
      return setUsageHidden(state, intent.key, intent.hidden);
    default: {
      const exhaustive: never = intent;
      return exhaustive;
    }
  }
}

function replayIntents(base: SidebarState, intents: readonly SidebarIntent[]): SidebarState {
  let acc = base;
  for (const intent of intents) {
    acc = normalizeSidebarState({ ...applyIntent(acc, intent), rev: base.rev });
  }
  return acc;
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
  let pendingIntents: SidebarIntent[] = [];
  let flushInFlight = false;
  let deferredRemote: SidebarState | null = null;
  let connected: PluginRpcClient | null = null;

  const recomputeOptimistic = () => {
    const next = replayIntents(serverBase, pendingIntents);
    if (!sameSidebarState(latestState, next)) {
      latestState = next;
      setState(next);
    }
    if (serverLoaded && pendingIntents.length === 0) {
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
    if (!owner || flushInFlight || pendingIntents.length === 0) return;
    flushInFlight = true;
    try {
      let conflictRetries = 0;
      while (pendingIntents.length > 0) {
        const batchCount = pendingIntents.length;
        const candidate = replayIntents(serverBase, pendingIntents);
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
          pendingIntents = pendingIntents.slice(batchCount);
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

  const dispatch = (intent: SidebarIntent) => {
    if (!primary && (!connected || !serverLoaded)) return;
    pendingIntents = [...pendingIntents, intent];
    recomputeOptimistic();
    void flush();
  };

  const setSortMode = (sortMode: SidebarSortMode) => dispatch({ kind: "setSortMode", sortMode });
  const setThreadPinnedAction = (threadId: string, pinned: boolean) =>
    dispatch({ kind: "setThreadPinned", threadId, pinned });
  const moveThreadToFolderAction = (threadId: string, folderId: string | null) =>
    dispatch({ kind: "moveThreadToFolder", threadId, folderId });
  const moveAndUnpinThreadAction = (threadId: string, folderId: string | null) =>
    dispatch({ kind: "moveAndUnpinThread", threadId, folderId });
  const landDetachedThreadAction = (threadId: string) =>
    dispatch({ kind: "landDetachedThread", threadId });
  const setThreadUnreadAction = (threadId: string, unread: boolean) =>
    dispatch({ kind: "setThreadUnread", threadId, unread });
  const createFolder = (
    name: string,
    options?: { id?: string; moveThreadId?: string | null },
  ): string | null => {
    const trimmed = name.trim().slice(0, 48);
    if (!trimmed) return null;
    const id = options?.id ?? crypto.randomUUID().slice(0, 8);
    dispatch({
      kind: "createFolder",
      id,
      name: trimmed,
      moveThreadId: options?.moveThreadId ?? null,
    });
    return id;
  };
  const renameFolder = (folderId: string, name: string) => {
    const trimmed = name.trim().slice(0, 48);
    if (!trimmed) return;
    dispatch({ kind: "renameFolder", folderId, name: trimmed });
  };
  const moveFolder = (folderId: string, toIndex: number) => {
    const placement = resolveFolderMovePlacement(latestState.folders, folderId, toIndex);
    if (!placement) return;
    dispatch({ kind: "moveFolder", folderId, placement });
  };
  const deleteFolder = (folderId: string) => dispatch({ kind: "deleteFolder", folderId });
  const setProjectDefaultAction = (projectId: string, value: ProjectDefault | null) =>
    dispatch({ kind: "setProjectDefault", projectId, value });
  const recordNewThreadChoiceAction = (input: NewThreadChoiceInput) =>
    dispatch({ kind: "recordNewThreadChoice", input });
  const recordHarnessPrefAction = (harnessId: string, pref: HarnessDraftPref) =>
    dispatch({ kind: "recordHarnessPref", harnessId, pref });
  const setUsagePinned = (input: UsagePinIntent) => dispatch({ kind: "setUsagePinned", input });
  const reorderUsage = (input: UsageReorderIntent) => dispatch({ kind: "reorderUsage", input });
  const setUsageHiddenAction = (key: string, hidden: boolean) => {
    const clean = key.trim();
    if (!clean) return;
    dispatch({ kind: "setUsageHidden", key: clean, hidden });
  };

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
    setSortMode,
    setThreadPinned: setThreadPinnedAction,
    moveThreadToFolder: moveThreadToFolderAction,
    moveAndUnpinThread: moveAndUnpinThreadAction,
    landDetachedThread: landDetachedThreadAction,
    setThreadUnread: setThreadUnreadAction,
    createFolder,
    renameFolder,
    moveFolder,
    deleteFolder,
    setDefaultProject: (projectId: string | null) =>
      dispatch({ kind: "setDefaultProject", projectId }),
    setProjectLocation: (projectId: string, mode: ProjectLocationMode) =>
      dispatch({ kind: "setProjectLocation", projectId, mode }),
    clearProjectDefaults: (projectId: string) =>
      dispatch({ kind: "clearProjectDefaults", projectId }),
    setProjectDefault: setProjectDefaultAction,
    recordNewThreadChoice: recordNewThreadChoiceAction,
    recordHarnessPref: recordHarnessPrefAction,
    setUsagePinned,
    reorderUsage,
    setUsageHidden: setUsageHiddenAction,
  };
}

export function createSidebarStore(
  client: Accessor<PluginRpcClient | null>,
  channels: Accessor<readonly PeerChannel[]> = () => [],
) {
  const localUi = loadLocalUi();
  let latestCollapsedFolders = localUi.collapsedFolders;
  let latestCollapsedSections = localUi.collapsedSections;
  const [collapsedFolders, setCollapsedFolders] = createSignal(localUi.collapsedFolders);
  const [collapsedSections, setCollapsedSections] = createSignal(localUi.collapsedSections);
  const primary = createSyncedSidebar(client, (state) => {
    writeStoredJson(STATE_CACHE_KEY, state);
    const ids = new Set(state.folders.map((folder) => folder.id));
    const current = latestCollapsedFolders;
    const removed = Object.keys(current).filter((id) => !ids.has(id));
    if (!removed.length) return;
    const next = { ...current };
    for (const id of removed) delete next[id];
    latestCollapsedFolders = next;
    setCollapsedFolders(next);
    saveLocalUi({ collapsedFolders: next });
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

  const toggleFolderCollapsed = (folderId: string) => {
    const next = { ...latestCollapsedFolders, [folderId]: !latestCollapsedFolders[folderId] };
    latestCollapsedFolders = next;
    setCollapsedFolders(next);
    saveLocalUi({ collapsedFolders: next });
  };

  const toggleSectionCollapsed = (section: SidebarSectionKey) => {
    const next = { ...latestCollapsedSections, [section]: !latestCollapsedSections[section] };
    latestCollapsedSections = next;
    setCollapsedSections(next);
    saveLocalUi({ collapsedSections: next });
  };

  const expandSection = (section: SidebarSectionKey) => {
    if (latestCollapsedSections[section]) toggleSectionCollapsed(section);
  };

  const expandFolder = (folderId: string) => {
    expandSection("folders");
    if (latestCollapsedFolders[folderId]) toggleFolderCollapsed(folderId);
  };

  return {
    ...primary,
    peer,
    collapsedFolders,
    collapsedSections,
    toggleFolderCollapsed,
    toggleSectionCollapsed,
    expandFolder,
    expandSection,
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
