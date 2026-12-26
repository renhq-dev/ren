import { batch, createEffect, createMemo, createSignal, type Accessor } from "solid-js";
import type { RenAgent, RenWorkspace } from "@ren/client";
import { baseName, createCheckoutStatusStore, createGitHistoryStore } from "./gitHistory";
import { type HostInfo, hostIdFromKey } from "../daemon/hostRef";
import type { NewThreadLocation } from "@ren/protocol/ren/sidebar";
import { resolveThreadLocation, type ThreadLocationInfo } from "../locations/location";
import type { NewThreadCatalog } from "../locations/locationCatalog";
import { resolveDraftDetails, type DraftDetails } from "../locations/newThreadSidebar";
import type { NewWorktreeOptions } from "../locations/worktreeOptions";
import {
  createLocationDiffStore,
  defaultDiffMode,
  summarizeDiffFiles,
  type ChangesView,
  type DiffComparison,
  type DiffSource,
  type GitTab,
  type LocationDiffFile,
} from "./locationDiff";
import type { Translator } from "../i18n/messages.ts";
import { i18n } from "../i18n/runtime";
import type { createDaemonStore } from "../daemon/daemon";
import { AMBIENT_LOADING_DELAY_MS, createDelayedPending } from "../pending";

interface ShownChanges {
  source: DiffSource;
  files: readonly LocationDiffFile[];
  error: string | null;
  loading: boolean;
  settled: boolean;
}

export interface GitSummary {
  files: number;
  additions: number;
  deletions: number;
  state: "loading" | "pending" | "error" | "clean" | "changed";
  error: string | null;
}

export type ChangesLine =
  | { kind: "loading" | "pending" | "error" | "clean" }
  | {
      kind: "summary";
      text: string;
      secondary?: string;
      additions: number;
      deletions: number;
    }
  | { kind: "files"; files: number; additions: number; deletions: number };

export type RightSidebarView = Pick<
  ReturnType<typeof createRightSidebarView>,
  "location" | "isGit" | "baseRef" | "changes" | "error" | "retry"
>;

type ComparisonView = Pick<
  DiffComparison,
  "files" | "error" | "loading" | "settled" | "source" | "retry"
>;

const checkoutKey = (hostId: string | null, cwd: string | null) =>
  cwd ? `${hostId ?? ""}\0${cwd}` : null;
const sourceKey = (source: DiffSource) => checkoutKey(source.hostId, source.cwd);

function createGitSummary(diff: ComparisonView, checkout: Accessor<string | null>) {
  const loadSlow = createDelayedPending(diff.loading, AMBIENT_LOADING_DELAY_MS);
  const changes = createMemo<ShownChanges>((shown) => {
    const source = diff.source();
    const loading = diff.loading();
    const holdable =
      shown &&
      shown.settled &&
      !shown.error &&
      sourceKey(shown.source) === sourceKey(source) &&
      shown.source.baseRef === source.baseRef;
    if (holdable && loading && !loadSlow()) return shown;
    return { source, loading, settled: diff.settled(), files: diff.files(), error: diff.error() };
  });
  return createMemo((): GitSummary => {
    const shown = changes();
    const totals = summarizeDiffFiles(shown.files);
    const base = { files: shown.files.length, ...totals, error: shown.error };
    if (shown.error) return { ...base, state: "error" };
    if (shown.loading || !shown.settled || sourceKey(shown.source) !== checkout()) {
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
  if (shown.some((summary) => summary.state === "error")) return { kind: "error" };
  if (shown.some((summary) => summary.state === "loading")) return { kind: "loading" };
  if (shown.some((summary) => summary.state === "pending")) return { kind: "pending" };
  const files = (summary: GitSummary) => ({
    kind: "files" as const,
    files: summary.files,
    additions: summary.additions,
    deletions: summary.deletions,
  });
  if (!baseRef) return uncommitted.files > 0 ? files(uncommitted) : { kind: "clean" };
  if (uncommitted.files === 0 && branch.files === 0) return { kind: "clean" };
  const same =
    uncommitted.files === branch.files &&
    uncommitted.additions === branch.additions &&
    uncommitted.deletions === branch.deletions;
  if (same) return files(uncommitted);
  if (uncommitted.files > 0) {
    const text = translator.t("git.changes.uncommittedCount", { count: uncommitted.files });
    return branch.files > 0
      ? {
          kind: "summary",
          text,
          secondary: translator.t("git.changes.vsBaseCount", {
            count: branch.files,
            base: baseName(baseRef),
          }),
          additions: uncommitted.additions,
          deletions: uncommitted.deletions,
        }
      : {
          kind: "summary",
          text,
          additions: uncommitted.additions,
          deletions: uncommitted.deletions,
        };
  }
  return {
    kind: "summary",
    text: translator.t("git.changes.vsBaseCount", {
      count: branch.files,
      base: baseName(baseRef),
    }),
    additions: branch.additions,
    deletions: branch.deletions,
  };
}

export const isSettledLine = (line: ChangesLine) =>
  line.kind !== "loading" && line.kind !== "pending";

export function createRightSidebarView(options: {
  location: Accessor<ThreadLocationInfo | null>;
  diff: {
    hostId: Accessor<string | null>;
    baseRef: Accessor<string | null>;
    uncommitted: ComparisonView;
    branch: ComparisonView;
  };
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
    ReturnType<typeof createDaemonStore>,
    | "getClient"
    | "getClientForThread"
    | "getClientForHost"
    | "connState"
    | "hostPool"
    | "epochForHost"
  >;
  newThread: {
    newThreadOpen: () => boolean;
    newThreadHostId: () => string | null;
    selectedPending: () => {
      threadId: string;
      phase: "worktree" | "starting" | "failed";
      input: {
        harnessId: string;
        modelId: string;
        details?: DraftDetails | null;
      };
    } | null;
    location: () => NewThreadLocation | null;
    catalog: () => NewThreadCatalog;
    worktreeOptions: () => NewWorktreeOptions | null;
    composerDraft: () => { provider: string | null; modelId: string | null } | null;
    passiveFallback?: () => boolean;
  };
  readyThread: () => RenAgent | null;
  readyThreadId: () => string | undefined;
  currentLocation: () => RenWorkspace | null;
  rightSidebarVisible: () => boolean;
  rightSidebarSlot: () => boolean;
}

export interface DraftTarget {
  provider: string;
  model: string | null;
}

interface DraftView {
  details: DraftDetails | null;
  hostId: string | null;
}

interface GitBase {
  checkout: string | null;
  ref: string | null;
  known: boolean;
}

const NO_DRAFT: DraftView = { details: null, hostId: null };

const focusedElement = () =>
  document.activeElement instanceof HTMLElement ? document.activeElement : null;

export type LocationGitStore = ReturnType<typeof createLocationGitStore>;

export function createLocationGitStore(options: LocationGitStoreOptions) {
  const { daemon } = options;
  const [changesView, setChangesView] = createSignal<ChangesView | null>(null);
  const [changesOpenedByKeyboard, setChangesOpenedByKeyboard] = createSignal(false);
  const changesMotion = createMemo<"none" | undefined>(() =>
    changesOpenedByKeyboard() ? "none" : undefined,
  );
  let changesReturnFocusEl: HTMLElement | null = null;

  const openChanges = (
    view: ChangesView,
    returnFocusEl?: HTMLElement | null,
    byKeyboard = false,
  ) => {
    if (changesView() === null) setChangesOpenedByKeyboard(byKeyboard);
    changesReturnFocusEl = returnFocusEl === undefined ? focusedElement() : returnFocusEl;
    setChangesView(view);
  };
  const closeChanges = () => {
    changesReturnFocusEl = null;
    setChangesView(null);
  };

  createEffect(() => {
    options.readyThreadId();
    closeChanges();
  });

  const draftView = createMemo<DraftView>(() => {
    const { newThread } = options;
    if (newThread.newThreadOpen()) {
      if (newThread.passiveFallback?.()) return NO_DRAFT;
      return {
        details: resolveDraftDetails(
          newThread.location(),
          newThread.catalog(),
          newThread.worktreeOptions(),
        ),
        hostId: newThread.newThreadHostId(),
      };
    }
    const pending = newThread.selectedPending();
    if (!pending || pending.phase === "failed" || options.readyThread()) return NO_DRAFT;
    return { details: pending.input.details ?? null, hostId: hostIdFromKey(pending.threadId) };
  });
  const draft = createMemo(() => draftView().details);
  const newThreadHostId = createMemo(() => draftView().hostId);
  const draftTarget = createMemo<DraftTarget | null>(
    () => {
      const { newThread } = options;
      if (newThread.newThreadOpen()) {
        const composer = newThread.composerDraft();
        return composer?.provider ? { provider: composer.provider, model: composer.modelId } : null;
      }
      const pending = newThread.selectedPending();
      if (!pending || pending.phase === "failed" || options.readyThread()) return null;
      return { provider: pending.input.harnessId, model: pending.input.modelId };
    },
    null,
    {
      equals: (a, b) =>
        a === b || (a !== null && b !== null && a.provider === b.provider && a.model === b.model),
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
  const threadHostId = createMemo<string | null>(() => {
    const id = options.readyThreadId() ?? null;
    if (id) return hostIdFromKey(id);
    return newThreadHostId();
  });
  const threadClient = createMemo(() => {
    const id = options.readyThreadId();
    if (id) return daemon.getClientForThread(id);
    const draftHost = threadHostId();
    return draftHost ? daemon.getClientForHost(draftHost) : daemon.getClient();
  });
  const host = createMemo<HostInfo | null>(() => {
    const pool = daemon.hostPool;
    if (!pool.multiHost()) return null;
    if (!options.readyThread() && !options.newThread.newThreadOpen() && !draft()) return null;
    return pool.hostInfoFor(threadHostId());
  });
  const remote = createMemo(() => {
    const id = threadHostId();
    return Boolean(id && id !== daemon.hostPool.primaryHost()?.serverId);
  });
  const peerLink = createMemo<{ hostId: string | null; reachable: boolean }>(
    (prev) => {
      const hostId = threadHostId();
      const pool = daemon.hostPool;
      if (!hostId || threadClient() || !pool.loaded()) return { hostId, reachable: true };
      const peer = pool.hostById().get(hostId);
      if (!peer?.enabled) return { hostId, reachable: false };
      const retrying = prev.hostId === hostId && !prev.reachable;
      return {
        hostId,
        reachable: peer.status === "online" || (peer.status === "connecting" && !retrying),
      };
    },
    { hostId: null, reachable: true },
  );
  const hostConnState = createMemo(() => {
    const base = daemon.connState();
    if (base !== "connected" || !threadHostId() || threadClient()) return base;
    return peerLink().reachable ? "reconnecting" : "error";
  });
  const threadEpoch = createMemo(() => daemon.epochForHost(threadHostId()));
  const gitBranch = createMemo(() => selectedLocation()?.branch ?? null);
  const checkoutStatus = createCheckoutStatusStore({
    client: () => threadClient()?.git ?? null,
    clientEpoch: threadEpoch,
    connState: hostConnState,
    cwd: diffCwd,
    hostId: threadHostId,
    branch: gitBranch,
    enabled: diffEnabled,
  });
  const gitBase = createMemo<GitBase>(
    (prev) => {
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
    },
    { checkout: null, ref: null, known: false },
  );
  const gitBaseRef = createMemo(() => gitBase().ref);
  const gitHistory = createGitHistoryStore({
    client: () => threadClient()?.git ?? null,
    cwd: diffCwd,
    hostId: threadHostId,
    connected: () => hostConnState() === "connected",
  });
  createEffect(() => {
    if (selectedLocation() && (rightSidebarShown() || changesView() !== null) && diffCwd())
      gitHistory.warm();
  });
  const baseKnown = () => gitBase().known;
  const locationDiff = createLocationDiffStore({
    client: () => threadClient(),
    clientEpoch: threadEpoch,
    connState: hostConnState,
    cwd: diffCwd,
    hostId: threadHostId,
    enabled: diffEnabled,
    isClean: diffKnownClean,
    baseRef: gitBaseRef,
    baseResolved: () => !diffEnabled() || hostConnState() !== "connected" || baseKnown(),
  });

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
  let scopePending = false;
  const openGit = (tab: GitTab, returnFocusEl?: HTMLElement | null, byKeyboard = false) =>
    batch(() => {
      scopePending = tab === "changes";
      if (tab === "changes") locationDiff.setMode(pickScope());
      openChanges({ tab, path: null, sha: null }, returnFocusEl, byKeyboard);
    });
  createEffect(() => {
    const view = changesView();
    if (!scopePending) return;
    const waiting =
      view?.tab === "changes" && view.path === null && locationDiff.mode() === "uncommitted";
    const noBase = !locationDiff.baseRef() && baseKnown();
    if (!waiting || noBase || locationDiff.uncommitted.files().length > 0) {
      scopePending = false;
      return;
    }
    if (!locationDiff.baseRef() || !uncommittedClean() || !locationDiff.branch.settled()) return;
    scopePending = false;
    if (pickScope() === "branch") locationDiff.setMode("branch");
  });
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
    hasGit,
    closeChanges,
    changesReturnFocus: () => changesReturnFocusEl,
    gitHistory,
    locationDiff,
    closeForSettings: () => setChangesView(null),
  };
}
