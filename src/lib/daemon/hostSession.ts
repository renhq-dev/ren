import { createSignal } from "solid-js";
import type { RenAgent, RenApi, RenWorkspace } from "@ren/client";
import type { DaemonClient } from "@ren/client/internal/daemon-client";
import { asRecord } from "@ren/protocol/ren/records";
import { createRenDaemonClient, type RenDaemonClient } from "./client";
import { getHostConfigStore, type DaemonConfig, type HostConfigStore } from "./hostConfigStore";
import type { HostConnection, HostId } from "./hostRef";
import type { AlternateAccount } from "./hostRouting";
import { reportActionFailure } from "../actionFailure";
import { subscribeScopedEvent, waitForEventFlush } from "./clientSubscriptions";
import { createProfilesStore } from "./profiles";
import { createProjectsHost } from "./projects";
import { observeWithRenewal, subscribeWithRenewal } from "./subscriptionRenewal";
import { applyLocationDelta, applyThreadDelta, createThreadList } from "./threadList";

const firstLine = (text: string) => text.trim().split("\n", 1)[0];

function observePluginNotices(
  daemon: Pick<DaemonClient, "subscribeConnectionStatus">,
  api: RenApi,
): () => void {
  return subscribeWithRenewal(
    daemon,
    (lost) =>
      subscribeScopedEvent(
        api,
        "plugin.notification",
        (msg) => {
          if (msg.type !== "plugin.notification") return;
          const { title, body } = msg.payload;
          reportActionFailure([title, firstLine(body)].filter(Boolean).join(". "));
        },
        lost,
      ).release,
  );
}

interface InitialLists {
  threads?: RenAgent[];
  locations?: RenWorkspace[];
  auxReady?: true;
}

type HostSessionOptions = {
  connection: () => HostConnection | null;
  onThreadsListed?: ((threads: readonly RenAgent[]) => void) | undefined;
  admitThread: (thread: RenAgent) => RenAgent;
  onThreadsApplied?: () => void;
  refreshThreads?: () => Promise<void>;
  parseAlternateAccounts?:
    | ((harnessConfigs: Record<string, unknown> | undefined) => AlternateAccount[])
    | undefined;
  onHarnessConfigs?: ((harnessConfigs: Record<string, unknown> | undefined) => void) | undefined;
} & (
  | { hostId: null; onBoot: () => void; onBootError: (err: unknown) => void }
  | {
      hostId: HostId;
      onThreads: (state: "ready" | "stale") => void;
      onLocations: (state: "ready" | "stale") => void;
    }
);

export function createHostSession(options: HostSessionOptions) {
  const [alternateAccounts, setAlternateAccounts] = createSignal<AlternateAccount[]>([]);
  let threadsSub: (() => void) | null = null;
  let locationsSub: (() => void) | null = null;
  let releaseConfigSub: (() => void) | null = null;
  let releaseConfigListener: (() => void) | null = null;
  let releasePluginNotices: (() => void) | null = null;

  const activeHostConfig = (): HostConfigStore | null => {
    const conn = options.connection();
    return conn ? getHostConfigStore(conn.api) : null;
  };

  const commitHarnessConfigs = (harnessConfigs: Record<string, unknown> | undefined) => {
    const next = options.parseAlternateAccounts?.(harnessConfigs) ?? [];
    options.onHarnessConfigs?.(harnessConfigs);
    setAlternateAccounts(next);
  };

  const applyConfigHarness = (cfg: DaemonConfig | null) => {
    if (!cfg) {
      commitHarnessConfigs(undefined);
      return;
    }
    const record = asRecord(cfg);
    if (record && "providers" in record) {
      commitHarnessConfigs(asRecord(record.providers) ?? undefined);
    }
  };

  const threadList = createThreadList({
    connection: options.connection,
    admitThread: options.admitThread,
    ...(options.onThreadsApplied ? { onThreadsApplied: options.onThreadsApplied } : {}),
  });

  const projectSnapshot = createProjectsHost({
    hostId: options.hostId,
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

  const primary = options.hostId === null ? options : null;
  const peer = options.hostId === null ? null : options;
  let boot: InitialLists | null = primary ? {} : null;

  const commitBoot = () => {
    if (!boot?.auxReady || !boot.locations || !boot.threads) return;
    const { locations, threads } = boot;
    boot = null;
    threadList.applyLocations(locations);
    threadList.applyThreads(threads);
    primary?.onBoot();
    options.onThreadsListed?.(threads);
  };

  const ensureObservers = (conn: HostConnection, isCurrent: () => boolean) => {
    locationsSub ??= observeWithRenewal(
      conn.daemon,
      () => conn.daemon.observeWorkspaces(),
      {
        snapshot: ({ entries }) => {
          if (!isCurrent()) return;
          if (boot) {
            boot.locations = entries;
            commitBoot();
            return;
          }
          threadList.applyLocations(entries);
          peer?.onLocations("ready");
        },
        update: (msg) => {
          if (!isCurrent() || msg.type !== "workspace_update") return;
          if (!boot) threadList.applyLocationUpdate(msg.payload);
          else if (boot.locations) boot.locations = applyLocationDelta(boot.locations, msg.payload);
        },
        error: (err) => {
          if (!isCurrent()) return;
          if (boot) primary?.onBootError(err);
          peer?.onLocations("stale");
        },
      },
      Boolean(peer),
    );

    threadsSub ??= observeWithRenewal(
      conn.daemon,
      () => conn.daemon.observeAgents(),
      {
        snapshot: ({ entries }) => {
          if (!isCurrent()) return;
          const threads = threadList.admitThreads(entries.map((e) => e.agent));
          if (boot) {
            boot.threads = threads;
            commitBoot();
            return;
          }
          threadList.applyThreads(threads);
          peer?.onThreads("ready");
          options.onThreadsListed?.(threads);
        },
        update: (msg) => {
          if (!isCurrent() || msg.type !== "agent_update") return;
          if (!boot) threadList.applyThreadUpdate(msg.payload);
          else if (boot.threads)
            boot.threads = applyThreadDelta(boot.threads, msg.payload, options.admitThread);
        },
        error: (err) => {
          if (!isCurrent()) return;
          if (boot) primary?.onBootError(err);
          peer?.onThreads("stale");
        },
      },
      Boolean(peer),
    );

    projectSnapshot.observe(conn.api, isCurrent);

    const hostConfig = getHostConfigStore(conn.api);
    releaseConfigListener ??= hostConfig.subscribe((cfg) => {
      if (isCurrent()) applyConfigHarness(cfg);
    });
    releaseConfigSub ??= hostConfig.observe(conn.daemon, conn.api);
    releasePluginNotices ??= observePluginNotices(conn.daemon, conn.api);
  };

  const refreshAux = async (conn: HostConnection, isCurrent: () => boolean) => {
    const pending = waitForEventFlush(conn.api);
    if (pending) await pending;
    if (!isCurrent()) return;

    const projectsPromise = projectSnapshot.refreshProjects();

    const configPromise = getHostConfigStore(conn.api)
      .capture()
      .then((captured) => {
        if (isCurrent()) captured.commit();
      });

    await Promise.all([projectsPromise, configPromise]);
    if (boot && isCurrent()) {
      boot.auxReady = true;
      commitBoot();
    }
  };

  const disconnect = (conn: HostConnection) => {
    if (boot) boot = boot.auxReady ? { auxReady: true } : {};
    projectSnapshot.invalidate();
    profiles.markStale();
    getHostConfigStore(conn.api).cancelPending();
  };

  const releaseObservers = () => {
    threadsSub?.();
    threadsSub = null;
    locationsSub?.();
    locationsSub = null;
    projectSnapshot.release();
    releaseConfigSub?.();
    releaseConfigSub = null;
    releaseConfigListener?.();
    releaseConfigListener = null;
    releasePluginNotices?.();
    releasePluginNotices = null;
  };

  const reset = () => {
    boot = primary ? {} : null;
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
    disconnect,
    releaseObservers,
    reset,
  };
}
