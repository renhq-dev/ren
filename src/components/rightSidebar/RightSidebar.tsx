import {
  createEffect,
  createMemo,
  createSignal,
  createUniqueId,
  lazy,
  Match,
  on,
  onCleanup,
  Show,
  Suspense,
  Switch,
  useContext,
  type JSX,
} from "solid-js";
import type { RenAgent } from "@ren/client";
import { instructionsEntry } from "@ren/protocol/ren/instructions";
import { Dynamic } from "solid-js/web";
import ChevronRight from "lucide-solid/icons/chevron-right";
import ExternalLink from "lucide-solid/icons/external-link";
import Folder from "lucide-solid/icons/folder";
import FolderOpen from "lucide-solid/icons/folder-open";
import FolderGit2 from "lucide-solid/icons/folder-git-2";
import GitBranch from "lucide-solid/icons/git-branch";
import GitCommitHorizontal from "lucide-solid/icons/git-commit-horizontal";
import GitCompareArrows from "lucide-solid/icons/git-compare-arrows";
import GitPullRequest from "lucide-solid/icons/git-pull-request";
import ScrollText from "lucide-solid/icons/scroll-text";
import Terminal from "lucide-solid/icons/terminal";
import X from "lucide-solid/icons/x";
import { createCopyFeedback } from "../../lib/copyFeedback";
import type { Translator } from "../../lib/i18n/messages.ts";
import { i18n, t } from "../../lib/i18n/runtime";
import {
  focusablesInScope,
  focusFirstAvailable,
  isFocusLost,
} from "../../lib/interaction/focusHandoff";
import {
  blockRepeatedEnter,
  ignoreHeldKey,
  isKeyboardActivation,
} from "../../lib/interaction/inputGuards";
import { createKeyedSignal } from "../../lib/interaction/reactive";
import {
  createOpenSnapshot,
  createStableOrder,
  joinResetKey,
} from "../../lib/interaction/stableOrder";
import { formatFileCount, formatGitCount } from "../../lib/git/locationDiff";
import {
  resolveRepoRow,
  type ChangesLine,
  type DraftTarget,
  type RightSidebarView,
} from "../../lib/git/locationGitStore";
import type { DraftWorktreeBase } from "../../lib/locations/newThreadSidebar";
import type { WorktreeSetupStore } from "../../lib/locations/worktreeSetup";
import { createDelayedPending } from "../../lib/pending";
import { baseName } from "../../lib/git/gitHistory";
import { isRemoteHostKey, hostIdFromKey, type HostInfo } from "../../lib/daemon/hostRef";
import { createOfflineRetryClock } from "../../lib/harnesses/hostScope";
import { describeHostStatus } from "../../lib/daemon/hostsAdmin";
import { truncateText } from "../../lib/timeline/turns";
import { buildParentHarnessByAccountId } from "../../lib/harnesses/accountRegistry";
import { primaryHarnessCatalog } from "../../lib/harnesses/harnesses";
import { attachHoverGlide, type HoverGlideHandle } from "../../lib/motion/hoverGlide";
import { instructionsLayerStates } from "../../lib/settings/instructions";
import { useInstructions } from "../../lib/settings/instructionsStore";
import { Keyed } from "../../lib/keyed";
import { PrWatchContext } from "../../lib/prWatch/prWatchContext";
import { InvokedSubagentContext } from "../../lib/threads/invokedSubagentContext";
import { isPrWatchWork, withoutPrWatchWork } from "../../lib/prWatch/prWatchDetails";
import { refreshPinnedSubagentEntries } from "../../lib/threads/subagentTree";
import { isMacDesktop, openLocalPath } from "../../lib/links";
import {
  LOCAL_FILE_ORIGIN,
  type LocalFileOrigin,
  type LocalFileRef,
} from "../../lib/media/filePreview";
import { attachScrollFade } from "../../lib/motion/scrollFade";
import type { SidebarNode } from "../../lib/sidebar/sidebar";
import type { ThreadActivityStore } from "../../lib/threads/threadActivity";
import {
  describeLocationRows,
  formatAheadBehind,
  LOCATION_KIND_LABELS,
  type RepoHost,
} from "../../lib/locations/location";
import type { GitTab } from "../../lib/git/locationDiff";
import { BaseButton } from "../ui/BaseButton";
import { Button } from "../ui/Button";
import { CopyButton } from "../ui/CopyButton";
import { DiffCounts } from "../ui/DiffCounts";
import { Disclosure } from "../ui/Disclosure";
import { DisclosureChevron } from "../ui/DisclosureChevron";
import { HostGlyph } from "../ui/HostGlyph";
import { LiveDot } from "../ui/LiveDot";
import { LocationKindIcon } from "../ui/LocationKindIcon";
import { MiddleTruncate } from "../ui/MiddleTruncate";
import { Pill } from "../ui/Pill";
import { GitHubMark, GitLabMark } from "./RepoHostMark";
import { SectionHeader } from "../ui/SectionHeader";
import { ErrorBanner } from "../ui/States";
import { StatusDot } from "../ui/StatusDot";
import {
  ACTIVITY_ROW_SELECTOR,
  ArchivedSubagentRow,
  BackgroundRows,
  HarnessSubagentRow,
  ThreadRow,
} from "./ActivityRows";
import styles from "./RightSidebar.module.css";

const PrWatchBackgroundRows = lazy(() => import("./PrWatchBackgroundRows"));

interface RightSidebarProps {
  thread: RenAgent | null;
  host?: HostInfo | null;
  remote?: boolean;
  view: RightSidebarView;
  activity: ThreadActivityStore;
  worktreeSetup?: WorktreeSetupStore | undefined;
  sameWorktreeThreads: readonly SidebarNode[];
  worktreeBase?: DraftWorktreeBase | null;
  draftTarget?: DraftTarget | null;
  docked?: boolean | undefined;
  freezeOrder?: boolean | undefined;
  freezeResetKey?: string | number | undefined;
  held?: boolean;
  class: string | undefined;
  onOpenSubagent: (
    subagentId: string,
    returnFocusEl?: HTMLElement | null,
    byKeyboard?: boolean,
    parentThreadId?: string,
  ) => void;
  onSelectThread?: ((threadId: string, handOff?: boolean) => void) | undefined;
  onPeekThread?: ((threadId: string) => void) | undefined;
  onOpenGit: (tab: GitTab, byKeyboard?: boolean) => void;
  onOpenFiles: (path: string, byKeyboard?: boolean) => void;
  onOpenSetup?: ((returnFocusEl?: HTMLElement | null, byKeyboard?: boolean) => void) | undefined;
}

type MetaIcon = (props: {
  size: number;
  strokeWidth: number;
  "aria-hidden": "true";
}) => JSX.Element;

interface MetaRowProps {
  label: string;
  icon: JSX.Element;
  actions?: JSX.Element;
  children: JSX.Element;
}

function projectIcon(info: { repoHost: RepoHost | null; isGit: boolean }): MetaIcon {
  if (info.repoHost === "github") return GitHubMark;
  if (info.repoHost === "gitlab") return GitLabMark;
  return info.isGit ? FolderGit2 : Folder;
}

function MetaRow(props: MetaRowProps) {
  return (
    <div class={styles.metaRow}>
      <span class={styles.metaIcon} role="img" aria-label={props.label} data-tooltip={props.label}>
        {props.icon}
      </span>
      <span class={styles.metaValWrap}>{props.children}</span>
      {props.actions}
    </div>
  );
}

function TailVal(props: { value: string }) {
  return (
    <MiddleTruncate text={props.value} class={styles.tailVal} data-selectable="true" tooltip />
  );
}

interface NavRowProps {
  icon: typeof GitCompareArrows;
  label: string;
  tooltip?: string;
  tooltipDetail?: string | undefined;
  meta?: JSX.Element;
  metaText?: string | undefined;
  trailing?: JSX.Element;
  disabled?: boolean;
  onClick: (e: MouseEvent & { currentTarget: HTMLButtonElement }) => void;
}

function NavRow(props: NavRowProps) {
  const onClick = createMemo(() => props.onClick);
  const metaText = createMemo(() => props.metaText || undefined);
  const metaOverflow = createMemo(() => (props.metaText ? "true" : undefined));
  return (
    <BaseButton
      class={styles.navRow}
      disabled={props.disabled}
      data-tooltip={props.tooltip}
      data-tooltip-detail={props.tooltipDetail}
      onClick={(e) => onClick()(e)}
    >
      <span class={styles.gitLead}>
        <span class={styles.gitIcon} aria-hidden="true">
          <Dynamic component={props.icon} size={14} strokeWidth={1.85} aria-hidden="true" />
        </span>
        <span class={styles.gitLabel}>{props.label}</span>
      </span>
      <Show
        when={props.trailing}
        fallback={
          <span class={styles.gitMeta}>
            <span
              class={styles.gitMetaText}
              data-tooltip={metaText()}
              data-tooltip-overflow={metaOverflow()}
            >
              {props.meta}
            </span>
          </span>
        }
      >
        {(trailing) => <span class={styles.navTrailing}>{trailing()}</span>}
      </Show>
    </BaseButton>
  );
}

function changesTooltip(baseRef: string | null, translator: Translator): string {
  return baseRef
    ? translator.t("rightSidebar.git.changesVsBase", { base: baseName(baseRef) })
    : translator.t("rightSidebar.git.changesSinceLastCommit");
}

function changesTooltipDetail(line: ChangesLine, translator: Translator): string | undefined {
  if (line.kind === "files") {
    return line.additions > 0 || line.deletions > 0
      ? formatFileCount(line.files, translator)
      : undefined;
  }
  if (line.kind === "summary") {
    if (line.secondary)
      return translator.t("rightSidebar.git.changesDetailPair", {
        primary: line.text,
        secondary: line.secondary,
      });
    return line.additions > 0 || line.deletions > 0 ? line.text : undefined;
  }
  return undefined;
}

function behindTooltip(count: number, baseRef: string | null, translator: Translator): string {
  return baseRef
    ? translator.t("rightSidebar.git.behindBase", { count, base: baseName(baseRef) })
    : translator.t("rightSidebar.git.behind", { count });
}

function firstLine(text: string | undefined): string | undefined {
  const line = text
    ?.split("\n")
    .find((entry) => entry.trim())
    ?.trim();
  return line ? truncateText(line, 120) : undefined;
}

export function RightSidebar(props: RightSidebarProps) {
  const [revealError, setRevealError] = createSignal<string | null>(null);
  const [pointerInside, setPointerInside] = createSignal(false);
  const [focusInside, setFocusInside] = createSignal(false);
  const copy = createCopyFeedback();
  let rootEl: HTMLDivElement | undefined;
  let glide: HoverGlideHandle | undefined;
  const instructions = useInstructions();
  const prWatch = useContext(PrWatchContext);
  const invokedSubagents = useContext(InvokedSubagentContext);
  const subagentCatalog = createMemo(
    () => invokedSubagents?.catalog?.() ?? primaryHarnessCatalog.getCached(),
  );
  const subagentParentHarnesses = createMemo(() =>
    invokedSubagents?.alternateAccounts
      ? buildParentHarnessByAccountId(invokedSubagents.alternateAccounts())
      : undefined,
  );
  const threadId = createMemo(() => props.thread?.id ?? null);
  const hostInfo = createMemo(() => props.host ?? null);
  const location = createMemo(() => props.view.location());
  const isGit = createMemo(() => props.view.isGit());
  const changes = createMemo(() => props.view.changes());
  const baseRef = createMemo(() => props.view.baseRef());
  const hasCwd = createMemo(() => Boolean(location()?.rawCwd.trim()));
  const gitDisabled = createMemo(() => !hasCwd());
  const changesLine = createMemo<ChangesLine>(() => (hasCwd() ? changes() : { kind: "clean" }));
  const changesCounts = createMemo(() => {
    const line = changesLine();
    if (
      (line.kind === "files" || line.kind === "summary") &&
      (line.additions > 0 || line.deletions > 0)
    ) {
      return { additions: line.additions, deletions: line.deletions };
    }
    return null;
  });
  const changesMetaText = createMemo(() => {
    const line = changesLine();
    if (line.kind === "files" && line.additions === 0 && line.deletions === 0) {
      return formatFileCount(line.files, i18n());
    }
    if (line.kind === "summary" && line.additions === 0 && line.deletions === 0) {
      return line.text;
    }
    return undefined;
  });
  const changesRowTooltip = createMemo(() => changesTooltip(baseRef(), i18n()));
  const changesRowTooltipDetail = createMemo(() => changesTooltipDetail(changesLine(), i18n()));
  const popoverFrozen = createMemo(() => Boolean(props.freezeOrder));
  const dockedPaused = createMemo(
    () => Boolean(props.docked) && (pointerInside() || focusInside()),
  );
  const stabilizeDynamic = createMemo(() => popoverFrozen() || dockedPaused());
  const orderResetKey = createMemo(() => joinResetKey(threadId(), props.freezeResetKey));
  const rawSiblings = createMemo(() => props.sameWorktreeThreads);
  const liveSiblingIds = createMemo(() => new Set(rawSiblings().map((n) => n.thread.id)));
  const siblings = createStableOrder({
    items: rawSiblings,
    key: (n) => n.thread.id,
    when: stabilizeDynamic,
    resetKey: orderResetKey,
    onAdd: "defer",
    onRemove: "keep",
  });
  const rawSubagentTree = createMemo(() =>
    props.thread ? (props.activity.subagentTree?.() ?? null) : null,
  );
  const pinnedActiveTreeEntries = createStableOrder({
    items: () => rawSubagentTree()?.activeEntries ?? [],
    key: (entry) => entry.key,
    when: stabilizeDynamic,
    resetKey: orderResetKey,
    onAdd: "defer",
    onRemove: "keep",
  });
  const activeTreeEntries = createMemo(() => {
    const pinned = pinnedActiveTreeEntries();
    const tree = rawSubagentTree();
    if (!stabilizeDynamic() || !tree) return pinned;
    return refreshPinnedSubagentEntries(pinned, tree.completedEntries);
  });
  const completedEntries = createStableOrder({
    items: () => rawSubagentTree()?.completedEntries ?? [],
    key: (entry) => entry.key,
    when: stabilizeDynamic,
    resetKey: orderResetKey,
    onAdd: "defer",
    onRemove: "keep",
  });
  const subscriptions = createMemo(() => props.activity.subscriptions());
  const instructionRows = createMemo(() => {
    const thread = props.thread;
    const target = thread
      ? { provider: thread.provider, model: thread.model ?? null }
      : (props.draftTarget ?? null);
    if (!target || instructions?.status() !== "ready") return [];
    if (
      props.remote ||
      (props.host && !props.host.isPrimary) ||
      (thread && isRemoteHostKey(thread.id))
    ) {
      return [];
    }
    const file = instructions.file();
    const applied = thread ? instructions.applied(thread.id) : undefined;
    const layers = instructionsLayerStates(
      file,
      target,
      applied ?? null,
      primaryHarnessCatalog.getCached(),
    );
    return layers.map((layer) => ({
      ...layer,
      state: applied === undefined ? null : layer.state,
      preview: file ? firstLine(instructionsEntry(file, layer.scope, layer.key)?.text) : undefined,
    }));
  });
  const rawPrRows = createMemo(() =>
    props.thread ? (prWatch()?.watchedPrs(props.thread.id, i18n()) ?? []) : [],
  );
  const prResetKey = createMemo(() => {
    const id = threadId();
    const loaded = Boolean(id && prWatch()?.hostState(hostIdFromKey(id)));
    return joinResetKey(orderResetKey(), loaded);
  });
  const prRows = createStableOrder({
    items: rawPrRows,
    key: (row) => row.key,
    when: popoverFrozen,
    resetKey: prResetKey,
    onAdd: "defer",
    onRemove: "keep",
  });
  const endedPrKeys = createMemo<ReadonlySet<string>>(() => {
    if (!popoverFrozen()) return new Set();
    const live = new Set(rawPrRows().map((row) => row.key));
    const ended = new Set<string>();
    for (const row of prRows()) {
      if (!live.has(row.key)) ended.add(row.key);
    }
    return ended;
  });
  const rawBgItems = createMemo(() => {
    if (!props.thread) return [];
    const items = withoutPrWatchWork(props.activity.bgItems(), rawPrRows());
    return prWatch()?.hostState(hostIdFromKey(props.thread.id))
      ? items
      : items.filter((item) => !isPrWatchWork(item));
  });
  const bgResetKey = createMemo(() => joinResetKey(orderResetKey(), props.activity.bgKnown()));
  const bgItems = createStableOrder({
    items: rawBgItems,
    key: (item) => item.id,
    when: popoverFrozen,
    resetKey: bgResetKey,
    onAdd: "defer",
    onRemove: "keep",
  });
  const endedBgIds = createMemo<ReadonlySet<string>>(() => {
    if (!popoverFrozen()) return new Set();
    const live = new Set(rawBgItems().map((item) => item.id));
    const ended = new Set<string>();
    for (const item of bgItems()) {
      if (!live.has(item.id)) ended.add(item.id);
    }
    return ended;
  });
  const stopError = createMemo(() => (props.thread ? props.activity.stopError() : null));

  const localOrigin = createMemo<LocalFileOrigin | null>(() => {
    const host = hostInfo();
    return !props.remote && (!host || host.isPrimary) && !isRemoteHostKey(threadId())
      ? LOCAL_FILE_ORIGIN
      : null;
  });
  const canReveal = () => isMacDesktop() && localOrigin() !== null;
  const contentHostAttr = createMemo(() => {
    const host = hostInfo();
    if (host && !host.isPrimary) return host.hostId;
    const keyHost = hostIdFromKey(threadId());
    if (keyHost) return keyHost;
    return props.remote ? undefined : "";
  });
  const hostNowMs = createOfflineRetryClock(hostInfo);
  const branch = createMemo(() => location()?.branch ?? null);
  const aheadText = createMemo(
    () => formatAheadBehind({ ahead: location()?.aheadCount }) || undefined,
  );
  const behindCount = createMemo(() => location()?.behindCount ?? 0);
  const updateBlocked = createMemo(
    () => location()?.kind === "main" && !baseRef() && location()?.isDirty === true,
  );
  const behindDetail = createMemo(() =>
    updateBlocked() ? t("rightSidebar.git.updateBlocked") : undefined,
  );
  const behindTone = createMemo(() => (updateBlocked() ? "warn" : undefined));
  const hasSubagentTree = createOpenSnapshot(
    () => Boolean(rawSubagentTree()?.hasTree),
    stabilizeDynamic,
    orderResetKey,
  );
  const [completedOpen, setCompletedOpen] = createKeyedSignal(
    () => (completedEntries().length > 0 ? (threadId() ?? "") : null),
    () => false,
  );
  const completedListId = createUniqueId();
  const sameHostAsSelected = (parentThreadId: string) =>
    hostIdFromKey(parentThreadId) === hostIdFromKey(threadId());
  const hasSubscribedTo = createMemo(() => threadId() !== null && subscriptions().peers.length > 0);
  const hasBackground = createMemo(
    () => bgItems().length > 0 || Boolean(stopError()) || prRows().length > 0,
  );
  const onOpenSubagent = createMemo(() => props.onOpenSubagent);
  const onOpenGit = createMemo(() => props.onOpenGit);
  const onOpenFiles = createMemo(() => props.onOpenFiles);
  const onOpenSetup = createMemo(() => props.onOpenSetup);
  const view = createMemo(() => props.view);
  const worktreeSetup = createMemo(() => props.worktreeSetup);
  const setupState = createMemo(() => (props.thread ? (worktreeSetup()?.state() ?? null) : null));
  const setupFolded = createMemo(() =>
    props.thread ? (worktreeSetup()?.folded() ?? false) : false,
  );
  const setupStarting = createMemo(() =>
    props.thread ? (worktreeSetup()?.starting() ?? false) : false,
  );
  const setupStartingSlow = createDelayedPending(setupStarting);
  const setupRerunError = createMemo(() =>
    props.thread ? (worktreeSetup()?.rerunError() ?? null) : null,
  );
  const rawSetupRank = createMemo<0 | 1 | 2>(() => {
    const current = setupState();
    if (!current) return 0;
    if (current.status === "failed" || current.status === "blocked") {
      return setupFolded() ? 1 : 2;
    }
    return 1;
  });
  const stabilizedSetupCap = createMemo<{
    active: boolean;
    resetKey: string;
    cap: 0 | 1 | 2;
  }>((prev) => {
    const active = stabilizeDynamic();
    const resetKey = orderResetKey();
    const raw = rawSetupRank();
    if (!active) return { active: false, resetKey, cap: 2 };
    if (!prev || !prev.active || prev.resetKey !== resetKey) {
      return { active: true, resetKey, cap: raw };
    }
    return { active: true, resetKey, cap: Math.min(prev.cap, raw) as 0 | 1 | 2 };
  });
  const setupDisplayMode = createMemo<"none" | "row" | "card">(() => {
    const rank = Math.min(rawSetupRank(), stabilizedSetupCap().cap);
    if (rank === 2) return "card";
    if (rank === 1) return "row";
    return "none";
  });
  let setupCardEl: HTMLDivElement | undefined;
  let setupRowEl: HTMLButtonElement | undefined;
  let locationSectionEl: HTMLElement | undefined;
  let setupCardOwnedFocus = false;
  let setupRowOwnedFocus = false;

  const recoverSetupFocus = (departed: HTMLElement | undefined, prefer: HTMLElement | null) => {
    queueMicrotask(() => {
      if (!isFocusLost(departed)) return;
      const locationButtons = locationSectionEl
        ? [...locationSectionEl.querySelectorAll<HTMLElement>("button:not(:disabled)")].reverse()
        : [];
      const sidebarFocusables = rootEl ? focusablesInScope(rootEl) : [];
      focusFirstAvailable([prefer, ...locationButtons, ...sidebarFocusables], { reveal: true });
    });
  };

  const foldSetupCard = () => {
    const card = setupCardEl;
    const owned = Boolean(card?.contains(document.activeElement)) || setupCardOwnedFocus;
    setupCardOwnedFocus = false;
    worktreeSetup()?.dismiss();
    if (owned) recoverSetupFocus(card, setupRowEl ?? null);
  };

  createEffect(
    on(
      threadId,
      () => {
        copy.reset();
        setRevealError(null);
        glide?.reset();
      },
      { defer: true },
    ),
  );

  const reveal = async (target: LocalFileRef) => {
    setRevealError(null);
    try {
      await openLocalPath(target, true);
    } catch (err) {
      setRevealError(
        err instanceof Error ? err.message : i18n().t("rightSidebar.location.revealFailed"),
      );
    }
  };

  const pathActions = (target: () => string, copyKey: "project-path" | "location-path") => (
    <span class={styles.pathActions}>
      <Show when={canReveal()}>
        <Button
          icon
          size="xs"
          variant="ghost"
          class={styles.revealBtn}
          onClick={() => {
            const origin = localOrigin();
            if (!origin) return;
            void reveal({ path: target(), origin });
          }}
          aria-label={t("rightSidebar.location.revealInFinder")}
          data-tooltip={t("rightSidebar.location.revealInFinder")}
        >
          <FolderOpen size={13} strokeWidth={1.85} aria-hidden="true" />
        </Button>
      </Show>
      <CopyButton
        text={target()}
        label={t("rightSidebar.location.copyPath")}
        copiedLabel={t("rightSidebar.location.copiedPath")}
        feedback={copy}
        copyKey={copyKey}
        class={styles.copyBtn}
      />
    </span>
  );

  return (
    <div
      ref={(el) => {
        rootEl = el;
        attachScrollFade(el);
        glide = attachHoverGlide(el, {
          rows: ACTIVITY_ROW_SELECTOR,
        });
        onCleanup(() => {
          if (rootEl === el) rootEl = undefined;
          glide = undefined;
        });
      }}
      class={`${props.class} ${styles.root} ${props.docked ? styles.docked : ""}`}
      inert={props.held}
      data-host-id={contentHostAttr()}
      onPointerEnter={(e) => {
        if (e.pointerType !== "touch") setPointerInside(true);
      }}
      onPointerLeave={() => setPointerInside(false)}
      onFocusIn={() => setFocusInside(true)}
      onFocusOut={(e) => {
        const next = e.relatedTarget;
        if (!(next instanceof Node) || !rootEl?.contains(next)) setFocusInside(false);
      }}
    >
      <Show when={location()}>
        {(info) => {
          const rows = createMemo(() => describeLocationRows(info()));
          const showFiles = createMemo(() => Boolean(info().rawCwd.trim() || props.worktreeBase));
          const filesDisabled = createMemo(() => !info().rawCwd.trim());
          return (
            <section
              ref={(el) => {
                locationSectionEl = el;
                onCleanup(() => {
                  if (locationSectionEl === el) locationSectionEl = undefined;
                });
              }}
              class={styles.section}
              aria-label={t("rightSidebar.section.location")}
            >
              <SectionHeader>{t("rightSidebar.section.location")}</SectionHeader>
              <Show when={hostInfo()}>
                {(host) => {
                  const status = createMemo(() => describeHostStatus(host(), hostNowMs()));
                  return (
                    <MetaRow
                      label={t("rightSidebar.location.host")}
                      icon={<HostGlyph tone={status().tone} size={14} />}
                    >
                      <span
                        class={styles.metaVal}
                        data-host-row=""
                        data-tooltip={host().label}
                        data-tooltip-overflow="true"
                      >
                        {host().label}
                      </span>
                      <span class={status().tone === "online" ? styles.srOnly : styles.hostState}>
                        {status().label}
                      </span>
                    </MetaRow>
                  );
                }}
              </Show>
              <Show when={resolveRepoRow(info())}>
                {(repo) => (
                  <Show
                    when={repo().url}
                    fallback={
                      <MetaRow
                        label={t("rightSidebar.location.project")}
                        icon={
                          <Dynamic
                            component={projectIcon(info())}
                            size={14}
                            strokeWidth={1.85}
                            aria-hidden="true"
                          />
                        }
                        actions={
                          <Show when={rows().project.path}>
                            {(path) => pathActions(path, "project-path")}
                          </Show>
                        }
                      >
                        <span
                          class={styles.metaVal}
                          data-selectable="true"
                          data-tooltip={rows().project.tooltip || repo().tooltip}
                          data-tooltip-overflow={rows().project.tooltip ? undefined : "true"}
                        >
                          {repo().label}
                        </span>
                      </MetaRow>
                    }
                  >
                    {(url) => (
                      <a
                        class={styles.navRow}
                        href={url()}
                        target="_blank"
                        rel="noopener noreferrer"
                        data-tooltip={repo().tooltip}
                        data-tooltip-overflow={repo().tooltipOverflow ? "true" : undefined}
                      >
                        <span class={styles.repoLead}>
                          <span class={styles.metaIcon} aria-hidden="true">
                            <Dynamic
                              component={projectIcon(info())}
                              size={14}
                              strokeWidth={1.85}
                              aria-hidden="true"
                            />
                          </span>
                          <span class={styles.metaVal}>{repo().label}</span>
                        </span>
                        <span class={styles.navTrailing}>
                          <ExternalLink
                            size={13}
                            strokeWidth={1.85}
                            class={styles.navArrow ?? ""}
                            aria-hidden="true"
                          />
                        </span>
                      </a>
                    )}
                  </Show>
                )}
              </Show>

              <Show when={rows().location}>
                {(location) => (
                  <MetaRow
                    label={LOCATION_KIND_LABELS[location().kind]}
                    icon={<LocationKindIcon kind={location().kind} />}
                    actions={
                      <Show when={location().path}>
                        {pathActions(() => location().path, "location-path")}
                      </Show>
                    }
                  >
                    <span
                      class={styles.metaVal}
                      data-selectable="true"
                      translate="no"
                      data-tooltip={location().tooltip || undefined}
                      data-tooltip-overflow={
                        location().tooltip === location().label ? "true" : undefined
                      }
                    >
                      {location().label}
                    </span>
                  </MetaRow>
                )}
              </Show>
              <Show when={showFiles()}>
                <NavRow
                  icon={Folder}
                  label={t("rightSidebar.location.files")}
                  disabled={filesDisabled()}
                  trailing={
                    <ChevronRight
                      size={13}
                      strokeWidth={1.85}
                      class={`${styles.navArrow ?? ""} ${styles.navChevron ?? ""}`}
                      aria-hidden="true"
                    />
                  }
                  onClick={(e) => {
                    const path = info().rawCwd.trim();
                    if (!path) return;
                    if (isKeyboardActivation(e)) onOpenFiles()(path, true);
                    else onOpenFiles()(path);
                  }}
                />
              </Show>
              <Show when={setupDisplayMode() !== "none" ? setupState() : null}>
                {(setup) => (
                  <Show
                    when={setupDisplayMode() === "card"}
                    fallback={
                      <BaseButton
                        ref={(el) => {
                          setupRowEl = el;
                          onCleanup(() => {
                            const hadFocus =
                              el.contains(document.activeElement) || setupRowOwnedFocus;
                            setupRowOwnedFocus = false;
                            if (setupRowEl === el) setupRowEl = undefined;
                            if (hadFocus) {
                              recoverSetupFocus(
                                el,
                                setupCardEl?.querySelector<HTMLElement>(
                                  "[data-worktree-setup-trigger]",
                                ) ?? null,
                              );
                            }
                          });
                        }}
                        class={styles.navRow}
                        data-worktree-setup-row={setup().status}
                        data-worktree-setup-trigger=""
                        onFocusIn={() => {
                          setupRowOwnedFocus = true;
                        }}
                        onFocusOut={(e) => {
                          const next = e.relatedTarget;
                          if (!(next instanceof Node) || !setupRowEl?.contains(next)) {
                            setupRowOwnedFocus = false;
                          }
                        }}
                        onClick={(e) => {
                          onOpenSetup()?.(e.currentTarget, isKeyboardActivation(e));
                        }}
                      >
                        <span class={styles.gitLead}>
                          <span class={styles.gitIcon} aria-hidden="true">
                            <Switch
                              fallback={
                                <Terminal size={14} strokeWidth={1.85} aria-hidden="true" />
                              }
                            >
                              <Match when={setup().status === "running"}>
                                <LiveDot />
                              </Match>
                              <Match when={setup().status === "failed"}>
                                <StatusDot tone="danger" />
                              </Match>
                              <Match when={setup().status === "blocked"}>
                                <StatusDot tone="warn" />
                              </Match>
                            </Switch>
                          </span>
                          <span class={styles.gitLabel}>
                            {setup().status === "running"
                              ? t("rightSidebar.location.settingUp")
                              : t("rightSidebar.location.setup")}
                          </span>
                        </span>
                        <span class={styles.setupMetaGroup}>
                          <Show
                            when={
                              setup().status === "running"
                                ? setup().detail
                                : setup().status === "completed"
                                  ? t("rightSidebar.location.setupFinished")
                                  : setup().status === "failed"
                                    ? t("locations.setup.failedBadge")
                                    : t("rightSidebar.location.setupBlocked")
                            }
                          >
                            {(meta) => (
                              <span
                                class={`${styles.gitMetaText} ${
                                  setup().status === "running" ? styles.setupMetaMono : ""
                                }`}
                                translate={setup().status === "running" ? "no" : undefined}
                                data-tooltip={meta()}
                                data-tooltip-overflow="true"
                              >
                                {meta()}
                              </span>
                            )}
                          </Show>
                          <span class={styles.navTrailing}>
                            <ChevronRight
                              size={13}
                              strokeWidth={1.85}
                              class={`${styles.navArrow ?? ""} ${styles.navChevron ?? ""}`}
                              aria-hidden="true"
                            />
                          </span>
                        </span>
                      </BaseButton>
                    }
                  >
                    <div
                      ref={(el) => {
                        setupCardEl = el;
                        onCleanup(() => {
                          const hadFocus =
                            el.contains(document.activeElement) || setupCardOwnedFocus;
                          setupCardOwnedFocus = false;
                          if (setupCardEl === el) setupCardEl = undefined;
                          if (hadFocus) {
                            recoverSetupFocus(el, setupRowEl ?? null);
                          }
                        });
                      }}
                      class={styles.setupCard}
                      data-worktree-setup-card={setup().status}
                      data-tone={setup().status === "failed" ? "danger" : "warn"}
                      onFocusIn={() => {
                        setupCardOwnedFocus = true;
                      }}
                      onFocusOut={(e) => {
                        const next = e.relatedTarget;
                        if (!(next instanceof Node) || !setupCardEl?.contains(next)) {
                          setupCardOwnedFocus = false;
                        }
                      }}
                    >
                      <div class={styles.setupCardHeader}>
                        <div class={styles.setupCardTitleWrap}>
                          <StatusDot
                            tone={setup().status === "failed" ? "danger" : "warn"}
                            class={styles.setupCardDot}
                          />
                          <span class={styles.setupCardTitle}>
                            {setup().status === "failed"
                              ? t("rightSidebar.location.setupFailed")
                              : t("locations.setup.blockedTitle")}
                          </span>
                        </div>
                        <div class={styles.setupCardTrailing}>
                          <Show when={setup().compactBadge}>
                            {(badge) => (
                              <Pill
                                size="xs"
                                tone={setup().status === "failed" ? "danger" : "warn"}
                                class={styles.setupCardBadge}
                                translate={setup().status === "blocked" ? "no" : undefined}
                                data-tooltip={
                                  setup().status === "blocked"
                                    ? (setup().badge ?? undefined)
                                    : undefined
                                }
                              >
                                <span class={styles.setupCardBadgeText}>{badge()}</span>
                              </Pill>
                            )}
                          </Show>
                          <Button
                            icon
                            size="xs"
                            variant="ghost"
                            class={styles.setupCardDismiss}
                            aria-label={t("thread.worktreeSetup.dismissLabel")}
                            data-tooltip={t("thread.worktreeSetup.dismiss")}
                            onClick={foldSetupCard}
                          >
                            <X size={13} strokeWidth={1.85} />
                          </Button>
                        </div>
                      </div>
                      <Show
                        when={
                          setup().previewCommand ??
                          (setup().status === "blocked"
                            ? (setup().badge ?? t("thread.worktreeSetup.commandsSource"))
                            : null)
                        }
                      >
                        {(preview) => (
                          <div class={styles.setupPreview}>
                            <code
                              class={styles.setupPreviewCode}
                              data-selectable="true"
                              translate={setup().previewCommand || setup().badge ? "no" : undefined}
                              data-tooltip={preview()}
                              data-tooltip-overflow="true"
                            >
                              {preview()}
                            </code>
                          </div>
                        )}
                      </Show>
                      <Show when={setup().status === "blocked"}>
                        <ErrorBanner message={setupRerunError()} />
                      </Show>
                      <div class={styles.setupCardActions}>
                        <Button
                          variant="secondary"
                          size="sm"
                          class={styles.setupActionBtn}
                          data-worktree-setup-trigger=""
                          onClick={(e) => {
                            onOpenSetup()?.(e.currentTarget, isKeyboardActivation(e));
                          }}
                        >
                          {setup().status === "failed"
                            ? t("rightSidebar.location.viewLog")
                            : t("rightSidebar.location.inspect")}
                        </Button>
                        <Show when={setup().canRun}>
                          <Button
                            variant="primary"
                            size="sm"
                            class={styles.setupActionBtn}
                            aria-disabled={setupStarting() ? "true" : undefined}
                            aria-busy={setupStarting() || undefined}
                            pending={setupStartingSlow()}
                            onKeyDown={(e) => {
                              blockRepeatedEnter(e);
                            }}
                            onClick={(e) => {
                              if (setupStarting()) return;
                              if (isKeyboardActivation(e)) ignoreHeldKey();
                              void worktreeSetup()?.rerun();
                            }}
                          >
                            {t("thread.worktreeSetup.run")}
                          </Button>
                        </Show>
                      </div>
                    </div>
                  </Show>
                )}
              </Show>
              <ErrorBanner
                class={styles.revealError}
                message={revealError()}
                onDismiss={() => setRevealError(null)}
              />
            </section>
          );
        }}
      </Show>

      <Show when={isGit()}>
        <section class={styles.section} aria-label={t("rightSidebar.section.git")}>
          <SectionHeader>{t("rightSidebar.section.git")}</SectionHeader>
          <Show
            when={branch()}
            fallback={
              <Show when={props.worktreeBase}>
                {(base) => {
                  const baseIcon = createMemo(() =>
                    base().kind === "pr" ? GitPullRequest : GitBranch,
                  );
                  return (
                    <MetaRow
                      label={base().label}
                      icon={
                        <Dynamic
                          component={baseIcon()}
                          size={14}
                          strokeWidth={1.85}
                          aria-hidden="true"
                        />
                      }
                    >
                      <TailVal value={base().value} />
                    </MetaRow>
                  );
                }}
              </Show>
            }
          >
            {(br) => (
              <MetaRow
                label={t("rightSidebar.git.branch")}
                icon={<GitBranch size={14} strokeWidth={1.85} aria-hidden="true" />}
                actions={
                  <CopyButton
                    text={br()}
                    label={t("rightSidebar.git.copyBranch")}
                    copiedLabel={t("rightSidebar.git.copiedBranch")}
                    feedback={copy}
                    copyKey="branch"
                    class={styles.copyBtn}
                  />
                }
              >
                <TailVal value={br()} />
                <Show when={behindCount() > 0}>
                  <span
                    class={`${styles.behind} ${updateBlocked() ? styles.behindWarn : ""}`}
                    tabIndex={0}
                    data-tooltip={behindTooltip(behindCount(), baseRef(), i18n())}
                    data-tooltip-detail={behindDetail()}
                    data-tooltip-tone={behindTone()}
                  >
                    <span aria-hidden="true">{formatAheadBehind({ behind: behindCount() })}</span>
                    <span class={styles.srOnly}>
                      {(() => {
                        const detail = behindDetail();
                        const behind = behindTooltip(behindCount(), baseRef(), i18n());
                        return detail
                          ? t("rightSidebar.git.behindSrWithDetail", { behind, detail })
                          : t("rightSidebar.git.behindSr", { behind });
                      })()}
                    </span>
                  </span>
                </Show>
              </MetaRow>
            )}
          </Show>
          <NavRow
            icon={GitCompareArrows}
            label={t("rightSidebar.git.changes")}
            tooltip={changesRowTooltip()}
            tooltipDetail={changesRowTooltipDetail()}
            meta={
              <Show when={changesCounts()} fallback={changesMetaText()}>
                {(counts) => (
                  <DiffCounts
                    added={counts().additions}
                    removed={counts().deletions}
                    hideZero
                    format={formatGitCount}
                    class={styles.diffGroup}
                  />
                )}
              </Show>
            }
            metaText={changesMetaText()}
            disabled={gitDisabled()}
            onClick={(e) =>
              isKeyboardActivation(e) ? onOpenGit()("changes", true) : onOpenGit()("changes")
            }
          />
          <NavRow
            icon={GitCommitHorizontal}
            label={t("rightSidebar.git.commits")}
            tooltip={t("rightSidebar.git.commitsTooltip")}
            meta={aheadText()}
            metaText={aheadText()}
            disabled={gitDisabled()}
            onClick={(e) =>
              isKeyboardActivation(e) ? onOpenGit()("commits", true) : onOpenGit()("commits")
            }
          />
          <ErrorBanner
            class={styles.notice}
            message={view().error()}
            action={t("rightSidebar.actions.retry")}
            onAction={() => view().retry()}
          />
        </section>
      </Show>

      <Show when={instructionRows().length > 0}>
        <section class={styles.section} aria-label={t("rightSidebar.section.instructions")}>
          <SectionHeader>{t("rightSidebar.section.instructions")}</SectionHeader>
          <Keyed each={instructionRows()} by={(layer) => `${layer.scope}:${layer.key}`}>
            {(layer) => (
              <NavRow
                icon={ScrollText}
                label={layer().label}
                tooltip={
                  layer().state === "live"
                    ? t("rightSidebar.instructions.liveTooltip")
                    : layer().state === "after-reload"
                      ? t("rightSidebar.instructions.afterReloadTooltip")
                      : layer().label
                }
                tooltipDetail={layer().preview}
                meta={
                  layer().state === "after-reload"
                    ? t("rightSidebar.instructions.afterReloadMeta")
                    : undefined
                }
                onClick={(e) =>
                  instructions?.open(
                    { scope: layer().scope, key: layer().key, edit: true },
                    e.currentTarget,
                    isKeyboardActivation(e),
                  )
                }
              />
            )}
          </Keyed>
        </section>
      </Show>

      <Show when={hasSubagentTree()}>
        <section class={styles.section} aria-label={t("rightSidebar.section.subagentTree")}>
          <SectionHeader>{t("rightSidebar.section.subagentTree")}</SectionHeader>
          <Keyed each={activeTreeEntries()} by={(entry) => entry.key}>
            {(entry) => {
              const threadEntry = () => {
                const current = entry();
                return current.kind === "thread" ? current : null;
              };
              const harnessEntry = () => {
                const current = entry();
                return current.kind === "harness" ? current : null;
              };
              return (
                <Switch>
                  <Match when={threadEntry()}>
                    {(t) => (
                      <ThreadRow
                        node={t().node}
                        depth={t().depth}
                        active={t().isCurrent}
                        quiet={t().quiet}
                        hostLabel={t().hostLabel}
                        onDirectSelect={props.onSelectThread}
                        onPeek={props.onPeekThread}
                      />
                    )}
                  </Match>
                  <Match when={harnessEntry()}>
                    {(h) => (
                      <HarnessSubagentRow
                        subagent={h().subagent}
                        parentThreadId={h().parentThreadId}
                        depth={h().depth}
                        catalog={sameHostAsSelected(h().parentThreadId) ? subagentCatalog() : []}
                        parentHarnessByAccountId={
                          sameHostAsSelected(h().parentThreadId)
                            ? subagentParentHarnesses()
                            : undefined
                        }
                        onOpen={onOpenSubagent()}
                      />
                    )}
                  </Match>
                </Switch>
              );
            }}
          </Keyed>

          <Show when={completedEntries().length > 0}>
            <div class={styles.completedWrap}>
              <BaseButton
                class={styles.completedToggle}
                aria-expanded={completedOpen()}
                aria-controls={completedOpen() ? completedListId : undefined}
                onClick={() => setCompletedOpen((open) => !open)}
              >
                <span>{t("rightSidebar.subagents.completed")}</span>
                <DisclosureChevron open={completedOpen()} />
              </BaseButton>
              <Disclosure id={completedListId} open={completedOpen()} class={styles.completedList}>
                <Keyed each={completedEntries()} by={(entry) => entry.key}>
                  {(entry) => {
                    const archivedEntry = () => {
                      const current = entry();
                      return current.kind === "archived" ? current : null;
                    };
                    const harnessEntry = () => {
                      const current = entry();
                      return current.kind === "harness" ? current : null;
                    };
                    return (
                      <Switch>
                        <Match when={archivedEntry()}>
                          {(archived) => {
                            const sameHost = createMemo(() =>
                              sameHostAsSelected(archived().thread.id),
                            );
                            const catalog = createMemo(() => (sameHost() ? subagentCatalog() : []));
                            const parentHarnesses = createMemo(() =>
                              sameHost() ? subagentParentHarnesses() : undefined,
                            );
                            return (
                              <ArchivedSubagentRow
                                thread={archived().thread}
                                depth={1}
                                hostLabel={archived().hostLabel}
                                catalog={catalog()}
                                parentHarnessByAccountId={parentHarnesses()}
                                onPeek={props.onPeekThread}
                              />
                            );
                          }}
                        </Match>
                        <Match when={harnessEntry()}>
                          {(h) => {
                            const sameHost = createMemo(() =>
                              sameHostAsSelected(h().parentThreadId),
                            );
                            const catalog = createMemo(() => (sameHost() ? subagentCatalog() : []));
                            const parentHarnesses = createMemo(() =>
                              sameHost() ? subagentParentHarnesses() : undefined,
                            );
                            return (
                              <HarnessSubagentRow
                                subagent={h().subagent}
                                parentThreadId={h().parentThreadId}
                                depth={1}
                                catalog={catalog()}
                                parentHarnessByAccountId={parentHarnesses()}
                                onOpen={onOpenSubagent()}
                              />
                            );
                          }}
                        </Match>
                      </Switch>
                    );
                  }}
                </Keyed>
              </Disclosure>
            </div>
          </Show>
        </section>
      </Show>

      <Show when={hasSubscribedTo()}>
        <section class={styles.section} aria-label={t("rightSidebar.section.subscribedTo")}>
          <SectionHeader>{t("rightSidebar.section.subscribedTo")}</SectionHeader>

          <Keyed each={subscriptions().peers} by={(n) => n.thread.id}>
            {(n) => <ThreadRow node={n()} />}
          </Keyed>
        </section>
      </Show>

      <Show when={hasBackground()}>
        <section class={styles.section} aria-label={t("rightSidebar.section.background")}>
          <SectionHeader>{t("rightSidebar.section.background")}</SectionHeader>

          <BackgroundRows
            items={bgItems()}
            endedIds={endedBgIds()}
            activity={props.activity}
            threadId={threadId()}
          />

          <Show when={prRows().length > 0 && props.thread}>
            {(shown) => (
              <Suspense>
                <PrWatchBackgroundRows
                  threadKey={shown().id}
                  rows={prRows()}
                  endedKeys={endedPrKeys()}
                />
              </Suspense>
            )}
          </Show>
        </section>
      </Show>

      <Show when={siblings().length > 0}>
        <section class={styles.section} aria-label={t("rightSidebar.section.sameWorktree")}>
          <SectionHeader>{t("rightSidebar.section.sameWorktree")}</SectionHeader>

          <Keyed each={siblings()} by={(n) => n.thread.id}>
            {(n) => (
              <ThreadRow
                node={n()}
                disabled={stabilizeDynamic() && !liveSiblingIds().has(n().thread.id)}
              />
            )}
          </Keyed>
        </section>
      </Show>
    </div>
  );
}
