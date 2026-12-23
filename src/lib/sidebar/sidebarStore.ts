import { batch, createEffect, createSignal, onCleanup, untrack, type Accessor } from "solid-js";
import { SIDEBAR_PLUGIN_ID } from "@ren/protocol/ren/sidebar";
import { reportActionFailure } from "../actionFailure";
import { readStoredJson, writeStoredJson } from "../platform/browserStorage";
import {
  isDaemonRejection,
  subscribePlugin,
  type PluginRpcClient,
} from "../daemon/pluginSubscription";
import { normalizeSidebarState, type SidebarSectionKey, type SidebarState } from "./sidebar";

const LOCAL_UI_KEY = "ren.sidebar.ui.v1";
const STATE_CACHE_KEY = "ren.sidebar.state.v1";
const MAX_CONFLICT_RETRIES = 4;

type StateUpdater = (cur: SidebarState) => SidebarState;

export type CollapsedSections = Partial<Record<SidebarSectionKey, boolean>>;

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

function replayOps(base: SidebarState, ops: readonly StateUpdater[]): SidebarState {
  let acc = base;
  for (const op of ops) {
    acc = normalizeSidebarState({ ...op(acc), rev: base.rev });
  }
  return acc;
}

export function createSidebarStore(client: Accessor<PluginRpcClient | null>) {
  const initialCached = normalizeSidebarState(readStoredJson(STATE_CACHE_KEY));
  const [state, setState] = createSignal<SidebarState>(initialCached);
  const [initialSettled, setInitialSettled] = createSignal(false);
  const localUi = loadLocalUi();
  const [collapsedFolders, setCollapsedFolders] = createSignal(localUi.collapsedFolders);
  const [collapsedSections, setCollapsedSections] = createSignal(localUi.collapsedSections);

  let serverBase: SidebarState = initialCached;
  let serverLoaded = false;
  let pendingOps: StateUpdater[] = [];
  let flushInFlight = false;
  let deferredRemote: SidebarState | null = null;
  let connected: PluginRpcClient | null = null;

  const recomputeOptimistic = () => {
    const next = replayOps(serverBase, pendingOps);
    if (!sameSidebarState(untrack(state), next)) setState(next);
    if (serverLoaded && pendingOps.length === 0) {
      writeStoredJson(STATE_CACHE_KEY, next);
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
      batch(() => {
        recomputeOptimistic();
        setInitialSettled(true);
      });
      void flush();
    }
  };

  const flush = async () => {
    const owner = connected;
    if (!owner || flushInFlight || pendingOps.length === 0) return;
    flushInFlight = true;
    try {
      let conflictRetries = 0;
      while (pendingOps.length > 0) {
        const batchCount = pendingOps.length;
        const candidate = replayOps(serverBase, pendingOps);
        let outcome: { saved: boolean; state: unknown } | null = null;
        try {
          outcome = (await owner.invokePluginRpc(SIDEBAR_PLUGIN_ID, "save", candidate)) as {
            saved: boolean;
            state: unknown;
          };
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
          pendingOps = pendingOps.slice(batchCount);
          conflictRetries = 0;
          if (!outcome?.saved) reportActionFailure("Couldn't save the sidebar change");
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

  const mutate = (updater: StateUpdater) => {
    pendingOps = [...pendingOps, updater];
    recomputeOptimistic();
    void flush();
  };

  createEffect(() => {
    const current = client();
    connected = current;
    serverLoaded = false;
    deferredRemote = null;
    if (!current) return;
    onCleanup(
      subscribePlugin(current, SIDEBAR_PLUGIN_ID, {
        onEvent: applyRemote,
        onUnavailable: () => setInitialSettled(true),
      }),
    );
  });

  onCleanup(() => {
    connected = null;
  });

  const toggleFolderCollapsed = (folderId: string) => {
    setCollapsedFolders((prev) => {
      const next = { ...prev, [folderId]: !prev[folderId] };
      saveLocalUi({ collapsedFolders: next });
      return next;
    });
  };

  const toggleSectionCollapsed = (section: SidebarSectionKey) => {
    setCollapsedSections((prev) => {
      const next = { ...prev, [section]: !prev[section] };
      saveLocalUi({ collapsedSections: next });
      return next;
    });
  };

  const expandSection = (section: SidebarSectionKey) => {
    if (untrack(collapsedSections)[section]) toggleSectionCollapsed(section);
  };

  const expandFolder = (folderId: string) =>
    batch(() => {
      expandSection("folders");
      if (untrack(collapsedFolders)[folderId]) toggleFolderCollapsed(folderId);
    });

  return {
    state,
    initialSettled,
    collapsedFolders,
    collapsedSections,
    mutate,
    toggleFolderCollapsed,
    toggleSectionCollapsed,
    expandFolder,
    expandSection,
  };
}
