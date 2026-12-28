import { batch, createSignal } from "solid-js";
import type {
  RenAgent,
  RenAgentUpdate,
  RenApi,
  RenWorkspace,
  RenWorkspaceUpdate,
} from "@ren/client";
import type { DaemonClient } from "@ren/client/internal/daemon-client";
import { readRecord } from "../records";
import { createRenDaemonClient, type ManagedSub, type RenDaemonClient } from "./client";
import { getHostConfigStore, type DaemonConfig, type HostConfigStore } from "./hostConfigStore";
import type { HostConnection, HostId } from "./hostRef";
import type { AlternateAccount } from "./hostRouting";
import { observePluginNotices } from "./pluginNotices";
import { createProfilesStore } from "./profiles";
import { createProjectsHost } from "./projects";
import { observeWithRenewal } from "./subscriptionRenewal";
import { createThreadList } from "./threadList";

export interface HostSessionConnection extends HostConnection {
  client: RenDaemonClient;
}

export interface HostSessionObserverHooks {
  isCurrent: () => boolean;
  onThreadsSnapshot?: (threads: RenAgent[]) => void;
  onThreadsUpdate?: (payload: RenAgentUpdate) => void;
  onThreadsError?: (err: unknown) => void;
  onLocationsSnapshot?: (locations: RenWorkspace[]) => void;
  onLocationsUpdate?: (payload: RenWorkspaceUpdate) => void;
  onLocationsError?: (err: unknown) => void;
}

interface HostSessionOptions {
  hostId?: HostId | null;
  connection: () =>
    | (HostConnection & {
        primaryClient?: RenDaemonClient;
        client?: RenDaemonClient;
      })
    | null;
  admitThread: (thread: RenAgent) => RenAgent;
  onThreadsApplied?: () => void;
  refreshThreads?: () => Promise<void>;
  parseAlternateAccounts?:
    | ((harnessConfigs: Record<string, unknown> | undefined) => AlternateAccount[])
    | undefined;
  onHarnessConfigs?: ((harnessConfigs: Record<string, unknown> | undefined) => void) | undefined;
}

export function createHostSession(options: HostSessionOptions) {
  const [alternateAccounts, setAlternateAccounts] = createSignal<AlternateAccount[]>([]);
  let threadsSub: (() => void) | null = null;
  let locationsSub: (() => void) | null = null;
  let projectsSub: ManagedSub | null = null;
  let releaseConfigSub: (() => void) | null = null;
  let releaseConfigListener: (() => void) | null = null;
  let releasePluginNotices: (() => void) | null = null;

  const activeHostConfig = (): HostConfigStore | null => {
    const conn = options.connection();
    if (!conn) return null;
    return getHostConfigStore(conn.primaryClient ?? conn.client ?? conn.api);
  };

  const commitHarnessConfigs = (harnessConfigs: Record<string, unknown> | undefined) => {
    const next = options.parseAlternateAccounts
      ? options.parseAlternateAccounts(harnessConfigs)
      : [];
    batch(() => {
      options.onHarnessConfigs?.(harnessConfigs);
      setAlternateAccounts(next);
    });
  };

  const applyConfigHarness = (cfg: DaemonConfig | null) => {
    if (!cfg) {
      commitHarnessConfigs(undefined);
      return;
    }
    const record = readRecord(cfg);
    if (record && "providers" in record) {
      commitHarnessConfigs(readRecord(record.providers) ?? undefined);
    }
  };

  const threadList = createThreadList({
    connection: options.connection,
    admitThread: options.admitThread,
    ...(options.onThreadsApplied ? { onThreadsApplied: options.onThreadsApplied } : {}),
  });

  const projectSnapshot = createProjectsHost({
    ...(options.hostId !== undefined ? { hostId: options.hostId } : {}),
    connection: options.connection,
    locations: threadList.locations,
    threads: threadList.threads,
    upsertLocation: threadList.upsertLocalLocation,
    refreshLocations: threadList.refreshLocations,
    refreshThreads: options.refreshThreads ?? threadList.refreshThreads,
  });

  const { projectsHost } = projectSnapshot;
  const profiles = createProfilesStore(activeHostConfig);

  const createClient = (
    daemon: DaemonClient,
    api: RenApi,
    upsertLocalThread: (thread: RenAgent) => void = threadList.upsertLocalThread,
  ): RenDaemonClient =>
    createRenDaemonClient({
      daemon,
      api,
      projectsHost,
      confirmLocalThread: threadList.confirmLocalThread,
      mergeLocalOptions: threadList.mergeLocalOptions,
      upsertLocalThread,
    });

  const ensureObservers = (conn: HostSessionConnection, hooks: HostSessionObserverHooks) => {
    const { isCurrent } = hooks;
    locationsSub ??= observeWithRenewal(
      conn.daemon,
      () => conn.daemon.observeWorkspaces(),
      {
        snapshot: (snap) => {
          if (!isCurrent()) return;
          if (hooks.onLocationsSnapshot) hooks.onLocationsSnapshot(snap.entries);
          else threadList.applyLocations(snap.entries);
        },
        update: (msg) => {
          if (!isCurrent() || msg.type !== "workspace_update") return;
          if (hooks.onLocationsUpdate) hooks.onLocationsUpdate(msg.payload);
          else threadList.applyLocationUpdate(msg.payload);
        },
        error: (err) => {
          if (isCurrent()) hooks.onLocationsError?.(err);
        },
      },
      Boolean(options.hostId),
    );

    threadsSub ??= observeWithRenewal(
      conn.daemon,
      () => conn.daemon.observeAgents(),
      {
        snapshot: (snap) => {
          if (!isCurrent()) return;
          const sorted = threadList.admitThreads(snap.entries.map((e) => e.agent));
          if (hooks.onThreadsSnapshot) hooks.onThreadsSnapshot(sorted);
          else threadList.applyThreads(sorted);
        },
        update: (msg) => {
          if (!isCurrent() || msg.type !== "agent_update") return;
          if (hooks.onThreadsUpdate) hooks.onThreadsUpdate(msg.payload);
          else threadList.applyThreadUpdate(msg.payload);
        },
        error: (err) => {
          if (isCurrent()) hooks.onThreadsError?.(err);
        },
      },
      Boolean(options.hostId),
    );

    if (!projectsSub) {
      const managed = projectSnapshot.observe(conn.api, isCurrent, () => {
        managed.release();
        if (projectsSub === managed) projectsSub = null;
      });
      projectsSub = managed;
    }

    const hostConfig = getHostConfigStore(conn.client);
    releaseConfigListener ??= hostConfig.subscribe((cfg) => {
      if (isCurrent()) applyConfigHarness(cfg);
    });
    releaseConfigSub ??= hostConfig.observe(conn.daemon, conn.api);
    releasePluginNotices ??= observePluginNotices(conn.daemon, conn.api);
  };

  const refreshAux = async (conn: HostSessionConnection, isCurrent: () => boolean) => {
    const projectsPromise = projectSnapshot.refreshProjects();

    const configPromise = getHostConfigStore(conn.client)
      .capture()
      .then((captured) => {
        if (isCurrent()) captured.commit();
      });

    await Promise.all([projectsPromise, configPromise]);
  };

  const releaseObservers = () => {
    threadsSub?.();
    threadsSub = null;
    locationsSub?.();
    locationsSub = null;
    projectsSub?.release();
    projectsSub = null;
    releaseConfigSub?.();
    releaseConfigSub = null;
    releaseConfigListener?.();
    releaseConfigListener = null;
    releasePluginNotices?.();
    releasePluginNotices = null;
  };

  const reset = () => {
    releaseObservers();
    projectSnapshot.invalidate();
    profiles.reset();
    commitHarnessConfigs(undefined);
  };

  return {
    projects: projectsHost.projects,
    projectSnapshot,
    projectsFailed: () => projectSnapshot.settled() && !projectSnapshot.hasSuccessfulList(),
    alternateAccounts,
    threadList,
    projectsHost,
    profiles,
    createClient,
    ensureObservers,
    refreshAux,
    releaseObservers,
    reset,
  };
}
