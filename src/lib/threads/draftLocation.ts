import { mapArray, createMemo, type Accessor } from "solid-js";
import type { NewThreadLocation } from "@ren/protocol/ren/sidebar";
import { needsProjectCue } from "../composer/firstRun";
import type { HostRegistry } from "../harnesses/hostScope";
import type { DaemonStore } from "../daemon/daemon";
import {
  hostIdFromKey,
  parseHostKey,
  type ParsedHostKey,
  type HostId,
  type HostKeyInput,
} from "../daemon/hostRef";
import { createOpenSnapshot } from "../interaction/stableOrder";
import {
  buildNewThreadCatalog,
  getLocationProjectId,
  isLocationValid,
  locationHostId,
  resolveDefaultLocation,
  resolvePendingLocation,
  type NewThreadCatalog,
} from "../locations/locationCatalog";
import { withDefaultBase } from "../locations/worktreeOptions";
import type { SidebarStore } from "../sidebar/sidebarStore";
import { workspaceMatchesHost } from "./pendingThreads";
import type { NewThreadDraft } from "./newThreadResolution";

interface DraftLocationOptions {
  daemon: Pick<
    DaemonStore,
    | "threads"
    | "primaryThreads"
    | "locations"
    | "primaryLocations"
    | "connState"
    | "remoteHostId"
    | "getClientForHost"
    | "hostPool"
  >;
  hostRegistry: Pick<HostRegistry, "get">;
  sidebar: Pick<SidebarStore, "state" | "setProjectDefault"> &
    Partial<Pick<SidebarStore, "initialSettled" | "peer">>;
  locationsSettled?: Accessor<boolean> | undefined;
  draft: Accessor<NewThreadDraft>;
  draftShown: Accessor<boolean>;
  sessionId: Accessor<number>;
  attachedCount: Accessor<number>;
}

function sameRows<T>(a: readonly T[], b: readonly T[]) {
  return a === b || (a.length === b.length && a.every((item, index) => item === b[index]));
}

const EMPTY_PEER_MAP: ReadonlyMap<HostId, never[]> = new Map();

function partitionPeers<T extends { id: HostKeyInput }>(rows: Accessor<readonly T[]>) {
  return createMemo<ReadonlyMap<HostId, readonly T[]>>(() => {
    let groups: Map<HostId, T[]> | undefined;
    for (const row of rows()) {
      const hostId = hostIdFromKey(row.id);
      if (!hostId) continue;
      groups ??= new Map<HostId, T[]>();
      const group = groups.get(hostId);
      if (group) group.push(row);
      else groups.set(hostId, [row]);
    }
    return groups ?? EMPTY_PEER_MAP;
  });
}

const EMPTY: readonly never[] = [];

export function createDraftLocation(options: DraftLocationOptions) {
  const { daemon, sidebar, draft, draftShown, sessionId, attachedCount } = options;
  const { remoteHostId } = daemon;
  const peerLocations = partitionPeers(daemon.locations);
  const peerThreads = partitionPeers(daemon.threads);
  const catalogInputs = (hostId: HostId | null) => {
    const ctx = options.hostRegistry.get(hostId).session();
    return {
      projects: ctx.projects,
      locations: hostId ? (peerLocations().get(hostId) ?? EMPTY) : daemon.primaryLocations(),
      threads: hostId ? (peerThreads().get(hostId) ?? EMPTY) : daemon.primaryThreads(),
      loaded: ctx.loaded !== false && (hostId !== null || (options.locationsSettled?.() ?? true)),
      retry: ctx.projectsFailed && ctx.connected ? ctx.client?.projects.refreshProjects : undefined,
    };
  };
  const build = (
    hostId: HostId | null,
    { projects, locations, threads, loaded, retry }: ReturnType<typeof catalogInputs>,
  ) => {
    const catalog = buildNewThreadCatalog(projects, locations, threads, hostId, loaded);
    if (retry) catalog.retryProjects = retry;
    return catalog;
  };
  const catalogReader = (hostId: HostId | null) => {
    let last: ReturnType<typeof catalogInputs> | undefined;
    let catalog: NewThreadCatalog;
    return () => {
      const next = catalogInputs(hostId);
      if (
        !last ||
        last.loaded !== next.loaded ||
        last.retry !== next.retry ||
        !sameRows(last.projects, next.projects) ||
        !sameRows(last.locations, next.locations) ||
        !sameRows(last.threads, next.threads)
      ) {
        last = next;
        catalog = build(hostId, next);
      }
      return catalog;
    };
  };
  const primaryCatalog = createMemo(catalogReader(null));
  const peers = mapArray(
    () => [...daemon.hostPool.hostById().keys()],
    (id) => [id, catalogReader(id)] as const,
  );
  const peerCatalogs = createMemo(() => new Map(peers()));
  const catalogForHost = (hostId: HostId | null): NewThreadCatalog =>
    hostId === null
      ? primaryCatalog()
      : (peerCatalogs().get(hostId)?.() ?? build(hostId, catalogInputs(hostId)));

  const defaultProject = createMemo<{
    session: number;
    pin: ParsedHostKey | null;
    retryProjects?: (() => void) | undefined;
  } | null>((previous) => {
    const id = sessionId();
    if (previous?.session === id) return previous;
    if (!draftShown()) return null;
    const key = sidebar.state().defaultProjectId;
    let pin = key ? parseHostKey(key) : null;
    const fixed = attachedCount() > 0;
    if (pin?.hostId) {
      const { link } = daemon.hostPool.peerSnapshot(pin.hostId);
      const peer = catalogForHost(pin.hostId);
      if (!fixed && link !== "offline" && !peer.loaded) {
        return { session: 0, pin: null, retryProjects: peer.retryProjects };
      }
      if (link !== "online" || !peer.loaded || !peer.projectById.has(pin.rawId)) pin = null;
    }
    const settled = fixed || (daemon.hostPool.loaded() && (sidebar.initialSettled?.() ?? true));
    return { session: settled ? id : 0, pin };
  });
  const defaultProjectSettled = createMemo(() => defaultProject()?.session === sessionId());
  const awaitingDefault = createMemo(
    () =>
      !defaultProjectSettled() && !draft().location && !draft().hasExplicitHost && !draft().hostId,
  );
  const activeHostId = createMemo(() => {
    const cur = draft();
    if (cur.location) return remoteHostId(locationHostId(cur.location));
    if (cur.hasExplicitHost || cur.hostId) return remoteHostId(cur.hostId);
    return defaultProject()?.pin?.hostId ?? null;
  });
  const newThreadHostId = createMemo<HostId | null>(() => (draftShown() ? activeHostId() : null));
  const catalog = createMemo(() => {
    const hostId = activeHostId();
    return hostId ? catalogForHost(hostId) : primaryCatalog();
  });

  const draftSidebar = createMemo(() => {
    const hostId = activeHostId();
    if (!hostId) return sidebar;
    return daemon.getClientForHost(hostId) ? sidebar.peer?.(hostId) : null;
  });
  const locationDefaults = createOpenSnapshot(
    () => draftSidebar()?.state(),
    () => {
      const store = draftSidebar();
      return draftShown() && !!store && (store.initialSettled?.() ?? true);
    },
    () => [sessionId(), activeHostId() ?? ""].join("\0"),
  );
  const chosenLocation = createMemo(() => draft().location);
  const draftLocation = createMemo<NewThreadLocation | null>(() => {
    if (chosenLocation()) return chosenLocation();
    if (!catalog().loaded || awaitingDefault()) return null;
    const pin = defaultProject()?.pin;
    return resolveDefaultLocation(catalog(), {
      ...(pin && pin.hostId === activeHostId() && { defaultProjectId: pin.rawId }),
      projectLocationDefaults: locationDefaults()?.projectLocationDefaults ?? {},
    });
  });
  const defaultBaseBranch = (projectId: string) =>
    catalog().projectById.get(projectId)?.defaultBaseBranch ?? null;
  const draftWorktreeOptions = createMemo(() =>
    draftLocation()?.kind === "worktree" ? draft().worktreeOptions : null,
  );
  const worktreeOptions = createMemo(() => {
    const location = draftLocation();
    if (location?.kind !== "worktree") return null;
    return withDefaultBase(
      draft().worktreeOptions,
      defaultBaseBranch(location.projectId) ?? undefined,
    );
  });
  const draftHostOnline = createMemo(() => {
    if (daemon.connState() !== "connected") return false;
    const hostId = activeHostId();
    return !hostId || daemon.getClientForHost(hostId) !== null;
  });
  const createdLocationId = createMemo(() => draft().createdLocationId);
  const locationValid = createMemo(() => {
    const location = draftLocation();
    if (location?.kind === "workspace") {
      if (!workspaceMatchesHost(location.workspaceId, activeHostId())) return false;
      if (location.workspaceId === createdLocationId()) return true;
    }
    if (!catalog().loaded) return false;
    if (isLocationValid(location, catalog())) return true;
    const hostId = activeHostId();
    return (
      location?.kind === "workspace" &&
      hostId !== null &&
      peerLocations()
        .get(hostId)
        ?.some((w) => w.id === location.workspaceId) === true
    );
  });
  const locationCwd = (location: NewThreadLocation | null) =>
    (location && resolvePendingLocation(location, catalog()).rootPath) || ".";

  const needsProject = createMemo(
    () => draftHostOnline() && !awaitingDefault() && needsProjectCue(catalog()) && !locationValid(),
  );
  const needsLocation = createMemo(
    () =>
      draftHostOnline() &&
      !awaitingDefault() &&
      catalog().loaded === true &&
      !needsProjectCue(catalog()) &&
      !draftLocation(),
  );
  const draftProject = createMemo(() => {
    if (!locationValid()) return null;
    const id = getLocationProjectId(draftLocation(), catalog());
    return id ? catalog().projectById.get(id) : null;
  });

  return {
    activeHostId,
    defaultProjectSettled,
    retryProjects: () =>
      (awaitingDefault() ? defaultProject()?.retryProjects : undefined) ?? catalog().retryProjects,
    newThreadHostId,
    draftHostOnline,
    draftSidebar,
    catalog,
    catalogForHost,
    primaryCatalog,
    chosenLocation,
    draftLocation,
    defaultBaseBranch,
    draftWorktreeOptions,
    worktreeOptions,
    createdLocationId,
    locationValid,
    locationCwd,
    needsProject,
    needsLocation,
    draftProject,
  };
}
