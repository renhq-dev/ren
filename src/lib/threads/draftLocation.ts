import { createEffect, createMemo, type Accessor } from "solid-js";
import type { RenAgent, RenProject, RenWorkspace } from "@ren/client";
import type { NewThreadLocation } from "@ren/protocol/ren/sidebar";
import { needsProjectCue } from "../composer/firstRun";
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
    | "getHostContext"
    | "connState"
    | "remoteHostId"
    | "getClientForHost"
    | "hostPool"
  >;
  sidebar: Pick<SidebarStore, "state" | "setProjectDefault"> &
    Partial<Pick<SidebarStore, "initialSettled" | "peer">>;
  locationsSettled?: Accessor<boolean> | undefined;
  draft: Accessor<NewThreadDraft>;
  draftShown: Accessor<boolean>;
  sessionId: Accessor<number>;
  editedSession: Accessor<number>;
  attachedCount: Accessor<number>;
}

function sameRows<T>(a: readonly T[], b: readonly T[]) {
  return a === b || (a.length === b.length && a.every((item, index) => item === b[index]));
}

function partitionPeers<T extends { id: HostKeyInput }>(rows: Accessor<readonly T[]>) {
  return createMemo(() => {
    const groups = new Map<HostId, T[]>();
    for (const row of rows()) {
      const hostId = hostIdFromKey(row.id);
      if (!hostId) continue;
      const group = groups.get(hostId);
      if (group) group.push(row);
      else groups.set(hostId, [row]);
    }
    return groups;
  });
}

interface CatalogSnapshot {
  projects: readonly RenProject[];
  locations: readonly RenWorkspace[];
  threads: readonly RenAgent[];
  catalog: NewThreadCatalog;
}

const EMPTY: readonly never[] = [];

export function createDraftLocation(options: DraftLocationOptions) {
  const { daemon, sidebar, draft, draftShown, sessionId, editedSession, attachedCount } = options;
  const { remoteHostId } = daemon;
  const peerLocations = partitionPeers(daemon.locations);
  const peerThreads = partitionPeers(daemon.threads);
  const cache = new Map<HostId | null, CatalogSnapshot>();
  createEffect(() => {
    const registered = daemon.hostPool.hostById();
    for (const id of cache.keys()) {
      if (id !== null && !registered.has(id)) cache.delete(id);
    }
  });
  const catalogForHost = (hostId: HostId | null) => {
    const ctx = daemon.getHostContext(hostId);
    const locations = hostId ? (peerLocations().get(hostId) ?? EMPTY) : daemon.primaryLocations();
    const threads = hostId ? (peerThreads().get(hostId) ?? EMPTY) : daemon.primaryThreads();
    const loaded =
      ctx.loaded !== false && (hostId !== null || (options.locationsSettled?.() ?? true));
    const retry =
      ctx.projectsFailed && ctx.connected ? ctx.client?.projects.refreshProjects : undefined;
    const last = cache.get(hostId);
    if (
      last &&
      sameRows(last.locations, locations) &&
      sameRows(last.threads, threads) &&
      sameRows(last.projects, ctx.projects) &&
      last.catalog.loaded === loaded &&
      last.catalog.retryProjects === retry
    ) {
      return last.catalog;
    }
    const catalog = buildNewThreadCatalog(ctx.projects, locations, threads, hostId, loaded);
    if (retry) catalog.retryProjects = retry;
    if (hostId === null || daemon.hostPool.hostById().has(hostId)) {
      cache.set(hostId, { projects: ctx.projects, locations, threads, catalog });
    }
    return catalog;
  };
  const primaryCatalog = createMemo(() => catalogForHost(null));

  const resolvePin = () => {
    const key = sidebar.state().defaultProjectId;
    if (!key) return null;
    const pin = parseHostKey(key);
    const { hostId, rawId } = pin;
    if (!hostId) return pin;
    if (daemon.hostPool.peerSnapshot(hostId).link !== "online") return null;
    const catalog = catalogForHost(hostId);
    if (!catalog.loaded) return undefined;
    return catalog.projectById.has(rawId) ? pin : null;
  };
  const defaultProject = createMemo<{ session: number; pin: ParsedHostKey | null } | null>(
    (previous) => {
      const id = sessionId();
      if (previous?.session === id) return previous;
      if (!draftShown()) return null;
      const pin = resolvePin();
      const settled =
        editedSession() === id ||
        attachedCount() > 0 ||
        (daemon.hostPool.loaded() && (sidebar.initialSettled?.() ?? true) && pin !== undefined);
      return { session: settled ? id : 0, pin: pin ?? null };
    },
    null,
  );
  const activeHostId = createMemo(() => {
    const cur = draft();
    if (cur.destination) return remoteHostId(locationHostId(cur.destination));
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
  const chosenLocation = createMemo(() => draft().destination);
  const draftLocation = createMemo<NewThreadLocation | null>(() => {
    if (chosenLocation()) return chosenLocation();
    if (!catalog().loaded) return null;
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
  const createdWorkspaceId = createMemo(() => draft().createdWorkspaceId);
  const locationValid = createMemo(() => {
    const location = draftLocation();
    if (location?.kind === "workspace") {
      if (!workspaceMatchesHost(location.workspaceId, activeHostId())) return false;
      if (location.workspaceId === createdWorkspaceId()) return true;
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
    () => draftHostOnline() && needsProjectCue(catalog()) && !locationValid(),
  );
  const needsLocation = createMemo(
    () =>
      draftHostOnline() &&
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
    createdWorkspaceId,
    locationValid,
    locationCwd,
    needsProject,
    needsLocation,
    draftProject,
  };
}
