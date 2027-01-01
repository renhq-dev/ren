import { createEffect, createMemo, createSignal, type Accessor } from "solid-js";
import type { Thread, Location } from "../daemon/domain";
import { baseName, createCheckoutStatusStore, createGitHistoryStore } from "./gitHistory";
import { type HostInfo, hostIdFromKey, type HostId } from "../daemon/hostRef";
import type { NewThreadLocation } from "@ren/protocol/ren/sidebar";
import { resolveThreadLocation, type ThreadLocationInfo } from "../locations/location";
import type { NewThreadCatalog } from "../locations/locationCatalog";
import { resolveDraftSidebarInfo, type DraftSidebarInfo } from "../locations/newThreadSidebar";
import type { NewWorktreeOptions } from "../locations/worktreeOptions";
import {
  createLocationDiffStore,
  defaultDiffMode,
  summarizeDiffFiles,
  type ChangesView,
  type DiffComparison,
  type DiffSnapshot,
  type DiffStats,
  type DiffSource,
  type GitTab,
  type LocationDiffStore,
} from "./locationDiff";
import type { Translator } from "../i18n/messages.ts";
import { i18n } from "../i18n/runtime";
import type { StoreAccessors } from "../storeAccessors";
import type { DaemonStore } from "../daemon/daemon";
import { AMBIENT_LOADING_DELAY_MS, createDelayedPending } from "../pending";

export interface GitSummary extends DiffStats {
  files: number;
  state: "loading" | "pending" | "offline" | "error" | "clean" | "changed";
  error: string | null;
}

export type ChangesLine =
  | { kind: Exclude<GitSummary["state"], "changed"> }
  | (DiffStats & { kind: "summary"; text: string; secondary?: string })
  | (Pick<GitSummary, "files" | "additions" | "deletions"> & { kind: "files" });

export type RightSidebarView = Pick<
  StoreAccessors<ReturnType<typeof createRightSidebarView>>,
  "location" | "isGit" | "baseRef" | "changes" | "error" | "retry"
>;

const checkoutKey = (hostId: string | null, cwd: string | null) =>
  cwd ? `${hostId ?? ""}\0${cwd}` : null;
const sourceKey = (source: DiffSource) => checkoutKey(source.hostId, source.cwd);

function createGitSummary(diff: DiffComparison, checkout: Accessor<string | null>) {
  const loadSlow = createDelayedPending(diff.loading, AMBIENT_LOADING_DELAY_MS);
  const changes = createMemo<DiffSnapshot>((shown) => {
    const source = diff.source();
    const loading = diff.loading();
    const holdable =
      shown &&
      shown.settled &&
      !shown.error &&
      sourceKey(shown.source) === sourceKey(source) &&
      shown.source.baseRef === source.baseRef;
    if (holdable && loading && !loadSlow()) return shown;
    return {
      source,
      loading,
      offline: diff.offline(),
      settled: diff.settled(),
      files: diff.files(),
      error: diff.error(),
    };
  });
  return createMemo((): GitSummary => {
    const shown = changes();
    if (sourceKey(shown.source) !== checkout()) {
      return { state: "pending", files: 0, additions: 0, deletions: 0, error: null };
    }
    const totals = summarizeDiffFiles(shown.files);
    const base = { files: shown.files.length, ...totals, error: shown.error };
    if (shown.offline) return { ...base, state: "offline" };
    if (shown.error) return { ...base, state: "error" };
    if (shown.loading || !shown.settled) {
      return { ...base, state: loadSlow() ? "loading" : "pending" };
    }
    return { ...base, state: shown.files.length > 0 ? "changed" : "clean" };
  });
}

interface RepoRowModel {
  label: string;
  url: string | null;
  tooltip: string;
  tooltipOverflow: boolean;
}

export function resolveRepoRow(
  info: Pick<ThreadLocationInfo, "repoLabel" | "repoSlug" | "repoUrl"> | null | undefined,
): RepoRowModel | null {
  if (!info?.repoLabel) return null;
  const label = info.repoLabel;
  if (!info.repoUrl) {
    return { label, url: null, tooltip: label, tooltipOverflow: true };
  }
  const tooltip = info.repoSlug ?? label;
  const tooltipOverflow = !(info.repoSlug && info.repoSlug !== label);
  return { label, url: info.repoUrl, tooltip, tooltipOverflow };
}

export function describeChanges(
  uncommitted: GitSummary,
  branch: GitSummary,
  baseRef: string | null,
  translator: Translator = i18n(),
): ChangesLine {
  const shown = baseRef ? [uncommitted, branch] : [uncommitted];
  for (const kind of ["offline", "error", "loading", "pending"] as const) {
    if (shown.some((summary) => summary.state === kind)) return { kind };
  }
  const { files, additions, deletions } = uncommitted;
  if (!files && (!baseRef || !branch.files)) return { kind: "clean" };
  if (
    !baseRef ||
    (files === branch.files && additions === branch.additions && deletions === branch.deletions)
  ) {
    return { kind: "files", files, additions, deletions };
  }
  const againstBase = () =>
    translator.t("git.changes.vsBaseCount", {
      count: branch.files,
      base: baseName(baseRef),
    });
  if (!files)
    return {
      kind: "summary",
      text: againstBase(),
      additions: branch.additions,
      deletions: branch.deletions,
    };
  return {
    kind: "summary",
    text: translator.t("git.changes.uncommittedCount", { count: files }),
    ...(branch.files ? { secondary: againstBase() } : {}),
    additions,
    deletions,
  };
}

export const isSettledLine = (line: ChangesLine) =>
  line.kind !== "loading" && line.kind !== "pending";

export function createRightSidebarView(options: {
  location: Accessor<ThreadLocationInfo | null>;
  diff: Pick<LocationDiffStore, "hostId" | "baseRef" | "uncommitted" | "branch">;
}) {
  const location = createMemo(options.location);
  const isGit = createMemo(() => location()?.isGit ?? false);
  const checkout = createMemo(() =>
    isGit() ? checkoutKey(options.diff.hostId(), location()?.rawCwd.trim() || null) : null,
  );
  const uncommitted = createGitSummary(options.diff.uncommitted, checkout);
  const branch = createGitSummary(options.diff.branch, checkout);
  const error = createMemo(
    () => uncommitted().error ?? (options.diff.baseRef() ? branch().error : null),
  );
  const shownChanges = createMemo<{ checkout: string | null; line: ChangesLine }>((prev) => {
    const line = describeChanges(uncommitted(), branch(), options.diff.baseRef(), i18n());
    const holds =
      line.kind === "pending" &&
      prev?.checkout === checkout() &&
      prev.line.kind !== "error" &&
      prev.line.kind !== "offline" &&
      isSettledLine(prev.line);
    return holds ? prev : { checkout: checkout(), line };
  });
  const changes = createMemo(() => shownChanges().line);

  return {
    location,
    isGit,
    baseRef: options.diff.baseRef,
    uncommitted,
    branch,
    changes,
    error,
    retry: () => {
      if (uncommitted().error) options.diff.uncommitted.retry();
      if (options.diff.baseRef() && branch().error) options.diff.branch.retry();
    },
  };
}

interface LocationGitStoreOptions {
  daemon: Pick<
    DaemonStore,
    | "getClient"
    | "getClientForThread"
    | "getClientForHost"
    | "connState"
    | "hostPool"
    | "epochForHost"
  >;
  newThread: {
    newThreadOpen: () => boolean;
    newThreadHostId: () => HostId | null;
    selectedPending: () => {
      threadId: string;
      phase: "worktree" | "starting" | "failed";
      input: {
        harnessId: string;
        modelId: string;
        sidebarInfo?: DraftSidebarInfo | null;
      };
    } | null;
    location: () => NewThreadLocation | null;
    catalog: () => NewThreadCatalog;
    worktreeOptions: () => NewWorktreeOptions | null;
    composerDraft: () => { harnessId: string | null; modelId: string | null } | null;
  };
  harnessBlocked?: () => boolean;
  readyThread: () => Thread | null;
  readyThreadId: () => string | undefined;
  currentLocation: () => Location | null;
  rightSidebarVisible: () => boolean;
  rightSidebarSlot: () => boolean;
}

export interface DraftTarget {
  harnessId: string;
  model: string | null;
}

interface DraftView {
  sidebarInfo: DraftSidebarInfo | null;
  hostId: HostId | null;
}

interface GitBase {
  checkout: string | null;
  ref: string | null;
  known: boolean;
}

const NO_DRAFT: DraftView = { sidebarInfo: null, hostId: null };

const focusedElement = () =>
  document.activeElement instanceof HTMLElement ? document.activeElement : null;

export type LocationGitStore = StoreAccessors<ReturnType<typeof createLocationGitStore>>;

export function createLocationGitStore(options: LocationGitStoreOptions) {
  const { daemon } = options;
  const [changesView, setChangesView] = createSignal<ChangesView | null>(null);
  const [changesMotion, setChangesMotion] = createSignal<"none" | undefined>();
  let changesReturnFocusEl: HTMLElement | null = null;

  const closeChanges = () => {
    changesReturnFocusEl = null;
    setChangesView(null);
  };

  const pendingDraft = createMemo(() => {
    const pending = options.newThread.selectedPending();
    return pending?.phase === "failed" || options.readyThread() ? null : pending;
  });
  const draftView = createMemo<DraftView>(() => {
    const { newThread } = options;
    if (newThread.newThreadOpen()) {
      if (options.harnessBlocked?.()) return NO_DRAFT;
      return {
        sidebarInfo: resolveDraftSidebarInfo(
          newThread.location(),
          newThread.catalog(),
          newThread.worktreeOptions(),
        ),
        hostId: newThread.newThreadHostId(),
      };
    }
    const pending = pendingDraft();
    if (!pending) return NO_DRAFT;
    return {
      sidebarInfo: pending.input.sidebarInfo ?? null,
      hostId: hostIdFromKey(pending.threadId),
    };
  });
  const draft = createMemo(() => draftView().sidebarInfo);
  const newThreadHostId = createMemo(() => draftView().hostId);
  const draftTarget = createMemo<DraftTarget | null>(
    () => {
      const { newThread } = options;
      if (newThread.newThreadOpen()) {
        const composer = newThread.composerDraft();
        return composer?.harnessId
          ? { harnessId: composer.harnessId, model: composer.modelId }
          : null;
      }
      const pending = pendingDraft();
      if (!pending) return null;
      return { harnessId: pending.input.harnessId, model: pending.input.modelId };
    },
    {
      equals: (a, b) =>
        a === b || (a !== null && b !== null && a.harnessId === b.harnessId && a.model === b.model),
    },
  );
  const threadLocation = createMemo(() =>
    resolveThreadLocation(options.readyThread(), options.currentLocation()),
  );
  const selectedLocation = createMemo(() =>
    options.readyThread() ? threadLocation() : (draft()?.location ?? null),
  );
  const rightSidebarLocation = () =>
    options.readyThread() ? options.currentLocation() : (draft()?.locationRecord ?? null);
  const rightSidebarShown = () =>
    options.readyThread()
      ? options.rightSidebarVisible()
      : draft() !== null && (options.rightSidebarSlot() || options.rightSidebarVisible());
  const diffCwd = createMemo(() => {
    const loc = selectedLocation();
    return loc?.isGit ? loc.rawCwd.trim() || null : null;
  });
  const diffEnabled = createMemo(
    () => selectedLocation() !== null && (rightSidebarShown() || changesView() !== null),
  );
  const diffKnownClean = createMemo(
    () => selectedLocation()?.isDirty === false && !selectedLocation()?.diffStat,
  );
  const threadHostId = createMemo<HostId | null>(() => {
    const id = options.readyThreadId() ?? null;
    if (id) return hostIdFromKey(id);
    return newThreadHostId();
  });
  createEffect(
    () => [options.readyThreadId(), threadHostId(), diffCwd()],
    () => {
      closeChanges();
    },
    { defer: true },
  );
  const threadClient = createMemo(() => {
    const id = options.readyThreadId();
    if (id) return daemon.getClientForThread(id);
    const draftHost = threadHostId();
    return draftHost ? daemon.getClientForHost(draftHost) : daemon.getClient();
  });
  const host = createMemo<HostInfo | null>(() => {
    const pool = daemon.hostPool;
    if (!pool.multiHostActive()) return null;
    if (!options.readyThread() && !options.newThread.newThreadOpen() && !draft()) return null;
    return pool.hostInfoFor(threadHostId());
  });
  const remote = createMemo(() => {
    const id = threadHostId();
    return Boolean(id && id !== daemon.hostPool.primaryHost()?.serverId);
  });
  const peerLink = createMemo<{ hostId: HostId | null; reachable: boolean }>(
    (prev = { hostId: null, reachable: true }) => {
      const hostId = threadHostId();
      if (!hostId || threadClient()) return { hostId, reachable: true };
      const { link } = daemon.hostPool.peerSnapshot(hostId);
      const retrying = prev.hostId === hostId && !prev.reachable;
      return {
        hostId,
        reachable: link === "loading" || link === "online" || (link === "connecting" && !retrying),
      };
    },
  );
  const hostConnState = createMemo(() => {
    const base = daemon.connState();
    if (base !== "connected" || !threadHostId() || threadClient()) return base;
    return peerLink().reachable ? "reconnecting" : "error";
  });
  const threadEpoch = createMemo(() => daemon.epochForHost(threadHostId()));
  const gitBranch = createMemo(() => selectedLocation()?.branch ?? null);
  const checkoutOptions = {
    client: () => threadClient()?.git ?? null,
    clientEpoch: threadEpoch,
    connState: hostConnState,
    cwd: diffCwd,
    hostId: threadHostId,
    enabled: diffEnabled,
  };
  const checkoutStatus = createCheckoutStatusStore({
    ...checkoutOptions,
    branch: gitBranch,
  });
  const gitBase = createMemo<GitBase>((prev = { checkout: null, ref: null, known: false }) => {
    const checkout = checkoutKey(threadHostId(), diffCwd());
    const baseBranch = rightSidebarLocation()?.baseBranch;
    if (baseBranch) return { checkout, ref: baseBranch, known: true };
    const status = checkoutStatus.status();
    if (status)
      return {
        checkout,
        ref: status.baseRefBranch?.isCurrent ? null : status.baseRef,
        known: true,
      };
    const resolved = checkoutStatus.resolved();
    if (!resolved && prev.known && prev.checkout === checkout) return prev;
    return { checkout, ref: null, known: resolved };
  });
  const gitBaseRef = createMemo(() => gitBase().ref);
  const gitHistory = createGitHistoryStore({
    ...checkoutOptions,
    connected: () => hostConnState() === "connected",
  });
  createEffect(
    () => {
      return (
        diffEnabled() &&
        diffCwd() &&
        gitHistory.commits() === null &&
        gitHistory.error() === null &&
        hostConnState() === "connected"
      );
    },
    (warm) => {
      if (warm) gitHistory.warm();
    },
  );
  const baseKnown = () => gitBase().known;
  const comparisons = createLocationDiffStore({
    ...checkoutOptions,
    client: threadClient,
    isClean: diffKnownClean,
    baseRef: gitBaseRef,
    baseResolved: () => !diffEnabled() || hostConnState() !== "connected" || baseKnown(),
  });

  let scopePending = false;
  const locationDiff: LocationDiffStore = {
    ...comparisons,
    setMode: (mode) => {
      scopePending = false;
      comparisons.setMode(mode);
    },
  };
  const uncommittedClean = () =>
    locationDiff.uncommitted.files().length === 0 &&
    (diffKnownClean() || locationDiff.uncommitted.settled());
  const pickScope = () =>
    defaultDiffMode({
      baseRef: locationDiff.baseRef(),
      uncommittedFiles: locationDiff.uncommitted.files().length,
      uncommittedClean: uncommittedClean(),
      branchFiles: locationDiff.branch.files().length,
    });
  const openGit = (
    tab: GitTab,
    returnFocusEl?: HTMLElement | null,
    byKeyboard = false,
    path: string | null = null,
  ) => {
    const mode = tab === "changes" ? pickScope() : null;
    scopePending = mode === "uncommitted";
    if (mode) comparisons.setMode(mode);
    if (changesView() === null) setChangesMotion(byKeyboard ? "none" : undefined);
    changesReturnFocusEl = returnFocusEl === undefined ? focusedElement() : returnFocusEl;
    setChangesView({ tab, path, sha: null, ...(path ? { fromTurn: true } : {}) });
  };
  createEffect(
    () => {
      const view = changesView();
      if (!scopePending) return null;
      if (view?.fromTurn && view.path) {
        const { uncommitted, branch } = locationDiff;
        if (!baseKnown()) return null;
        if (!locationDiff.baseRef() || uncommitted.files().some((file) => file.path === view.path))
          return false;
        if (!uncommitted.settled() || !branch.settled()) return null;
        return branch.files().some((file) => file.path === view.path);
      }
      const waiting = view?.tab === "changes" && view.path === null;
      const noBase = !locationDiff.baseRef() && baseKnown();
      if (!waiting || noBase || locationDiff.uncommitted.files().length > 0) return false;
      if (!locationDiff.baseRef() || !uncommittedClean() || !locationDiff.branch.settled())
        return null;
      return pickScope() === "branch";
    },
    (useBranch) => {
      if (useBranch === null) return;
      scopePending = false;
      if (useBranch) locationDiff.setMode("branch");
    },
  );
  const hasGit = createMemo(() => diffCwd() !== null);

  return {
    draft,
    draftTarget,
    host,
    hostId: threadHostId,
    remote,
    location: selectedLocation,
    threadLocation,
    changesView,
    changesMotion,
    setChangesView,
    openGit,
    reviewChanges: (path: string | null, trigger: HTMLElement, byKeyboard: boolean) => {
      if (hasGit() && hostConnState() === "connected")
        openGit("changes", trigger, byKeyboard, path);
    },
    hasGit,
    closeChanges,
    changesReturnFocus: () => changesReturnFocusEl,
    gitHistory,
    locationDiff,
    closeForSettings: () => setChangesView(null),
  };
}
