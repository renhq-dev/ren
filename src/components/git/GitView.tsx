import { createEffect, createMemo, createSignal, onSettled, Show, untrack } from "solid-js";
import { bindObserver } from "../../lib/interaction/reactive";
import { diffOrderMode } from "../../lib/git/diffOrder";
import {
  bindDiffTreeAncestors,
  createOrderedDiffTree,
  diffLayoutMode,
  fileNodeKey,
} from "../../lib/git/fileTree";
import { createHeldRail, stepCommitFile } from "../../lib/git/gitHistory";
import {
  createDiffListing,
  diffStructureKey,
  emptyChangesLabel,
  fileChangeTag,
  gitDepth,
  gitViewItems,
  gitViewKey,
  gitViewLabel,
  isGitRefreshElement,
  selectGitView,
  shownChangePath,
  type DiffListing,
  type DiffMode,
  type GitViewItem,
  type GitViewKey,
  type LocationDiffFile,
} from "../../lib/git/locationDiff";
import { createDelayedPending, PANE_LOADING_DELAY_MS, useLoadingStart } from "../../lib/pending";
import { t } from "../../lib/i18n/runtime";
import { HostTag } from "../ui/HostTag";
import { DialogHeader } from "../ui/DialogHeader";
import { SectionHeader } from "../ui/SectionHeader";
import split from "../ui/SplitDialog.module.css";
import { GitRefreshButton } from "./BranchPill";
import { createCommitsState, CommitsHeader, CommitsRail, CommitsStage } from "./CommitsPane";
import { DiffFileList } from "./DiffFileList";
import { FileDiff } from "./FileDiff";
import type { GitWindowProps } from "./GitDialog";
import { GitFrame } from "./GitFrame";
import { createRailReturn, DiffViewButton, FileTitle, revealSelected } from "./gitNav";
import styles from "./GitView.module.css";

export interface GitNavigation {
  value: () => GitViewKey;
  items: () => GitViewItem[];
  select: (key: GitViewKey) => void;
  shortSha: () => string | undefined;
  fileCount: () => number;
  index: () => number;
  step: (delta: -1 | 1) => void;
  pending: () => boolean;
  refresh: (trigger?: HTMLElement | null) => void;
  clearFocusHold: () => void;
}

export type GitViewProps = GitWindowProps & {
  stageRef: (el: HTMLElement) => void;
  onNavigation?: ((navigation: GitNavigation | null) => void) | undefined;
};

function createChangesState(props: GitViewProps) {
  const active = () => props.view.tab === "changes";
  const depth = createMemo(() => gitDepth(props.view, props.isMobile));
  const loadSlow = createDelayedPending(
    () => props.diff.loading(),
    PANE_LOADING_DELAY_MS,
    useLoadingStart(),
  );
  const liveShown = createDiffListing(() => props.diff, loadSlow);
  const held = createHeldRail<DiffListing & { mode: DiffMode }>({
    live: () => {
      const live = liveShown();
      return { source: live.source, mode: props.diff.mode(), files: live.files };
    },
    initial: {
      source: { hostId: null, cwd: null, baseRef: null },
      mode: untrack(() => props.diff.mode()),
      files: [],
    },
    structureOf: (entry) => diffStructureKey(entry.files),
    canHold: (prev, live) =>
      prev.files.length > 0 &&
      prev.source.hostId === live.source.hostId &&
      prev.source.cwd === live.source.cwd &&
      prev.source.baseRef === live.source.baseRef &&
      prev.source.ignoreWhitespace === live.source.ignoreWhitespace &&
      prev.mode === live.mode,
    resetHoldWhen: () => !active() || depth() === 1,
  });
  const tree = createOrderedDiffTree({
    sourceFiles: () => held.shown().files,
    collapseScopeKey: () =>
      `${held.shown().source.hostId ?? ""}\0${held.shown().source.cwd ?? ""}\0${props.diff.mode()}`,
  });
  let shownMode: DiffMode | null = null;
  const path = createMemo<string | null>((prev = null) => {
    if (!active()) {
      shownMode = null;
      return null;
    }
    const picked = props.view.path;
    if (props.isMobile) return picked;
    const mode = props.diff.mode();
    const scopeChanged = shownMode !== null && mode !== shownMode;
    shownMode = mode;
    return shownChangePath({
      picked,
      previous: prev,
      paths: tree.positions(),
      scopeChanged,
    });
  });
  bindDiffTreeAncestors({ trees: tree.trees, collapse: tree.collapse, path });
  const index = createMemo(() => {
    const selected = path();
    return selected === null ? -1 : (tree.positions().get(selected) ?? -1);
  });
  const file = createMemo(() => {
    if (held.shown().source.ignoreWhitespace !== props.diff.source().ignoreWhitespace) return null;
    return tree.files()[index()] ?? null;
  });
  const diffPath = createMemo(() => (tree.files().length > 0 || depth() === 1 ? path() : null));
  const isBranch = () => props.diff.mode() === "branch";
  const fallback = () => {
    const error = props.diff.error();
    if (error) return error;
    if (tree.files().length > 0) {
      return isBranch()
        ? t("git.changes.fileNoLongerOnBranch")
        : t("git.changes.fileNoLongerUncommitted");
    }
    return emptyChangesLabel(isBranch() ? props.diff.baseRef() : null);
  };
  const railHidden = createMemo(() => depth() === 1 || tree.files().length === 0);
  const stageHidden = createMemo(() => depth() === 0 && tree.files().length > 0);
  return {
    depth,
    loadSlow,
    ordered: tree.ordered,
    treeSections: tree.treeSections,
    structureSignature: tree.structureSignature,
    files: tree.files,
    collapse: tree.collapse,
    path,
    file,
    diffPath,
    index,
    fallback,
    railHidden,
    stageHidden,
    hasPendingChanges: held.hasPending,
    applyPendingChanges: held.applyPending,
    setRailPointerInside: held.setRailPointerInside,
    setRailFocusInside: held.setRailFocusInside,
  };
}

type ChangesState = ReturnType<typeof createChangesState>;

function ChangesHeader(props: GitViewProps & { state: ChangesState }) {
  const file = () => props.state.file();
  const tag = createMemo(() => {
    const shown = file();
    return shown ? fileChangeTag(shown) : null;
  });
  const label = createMemo(() => gitViewLabel(props.diff.mode(), props.diff.baseRef()));
  return (
    <DialogHeader
      title={props.state.diffPath() ?? label()}
      titleContent={
        <Show when={props.state.diffPath()} fallback={label()}>
          {(path) => (
            <FileTitle
              path={path()}
              oldPath={file()?.oldPath ?? undefined}
              additions={file()?.additions ?? 0}
              deletions={file()?.deletions ?? 0}
              tag={tag()}
            />
          )}
        </Show>
      }
      closeLabel={t("git.dialog.close")}
      class={split.paneHeader}
      onClose={() => props.onClose()}
    />
  );
}

function ChangesRail(props: GitViewProps & { state: ChangesState }) {
  let listEl: HTMLDivElement | undefined;
  const [opened, setOpened] = createSignal<string | null>(null);
  const [focusedKey, setFocusedKey] = createSignal<string | null>(null);
  const isMobile = createMemo(() => props.isMobile);
  const railReturn = createRailReturn(() => props.state.depth());
  const showDesktopHeader = createMemo(() => !isMobile() && props.state.files().length > 0);
  const topHeader = createMemo(() => {
    const ordered = props.state.ordered();
    const first = ordered.grouped ? ordered.groups[0] : undefined;
    if (first) return { label: first.label, count: String(first.files.length) };
    return { label: t("git.changes.filesHeading"), count: String(ordered.files.length) };
  });
  const orderResetKey = createMemo(() => props.diff.mode());
  const revealKey = createMemo(() => `${diffOrderMode()}:${diffLayoutMode()}`);
  createEffect(
    () => props.diff.mode(),
    () => {
      setOpened(null);
      setFocusedKey(null);
    },
    { defer: true },
  );
  createEffect(
    () => [props.state.path(), diffLayoutMode(), isMobile()] as const,
    ([next, layout, mobile]) => {
      if (next) setOpened(next);
      if (mobile && next !== null && untrack(props.state.depth) === 1) {
        railReturn.remember(next, true);
      }
      if (layout === "tree" && next) setFocusedKey(fileNodeKey(next));
    },
  );
  revealSelected(
    () => listEl,
    () => (isMobile() ? null : props.state.path()),
    revealKey,
  );

  const pick = (next: string) => {
    if (isMobile()) railReturn.remember(next);
    props.onViewChange({ tab: "changes", path: next, sha: null });
  };

  const tabbablePath = createMemo(() => {
    const files = props.state.files();
    if (!isMobile()) return props.state.path() ?? files.at(0)?.path ?? null;
    const last = opened();
    return files.some((file) => file.path === last) ? last : (files.at(0)?.path ?? null);
  });

  const fileTooltip = (entry: LocationDiffFile) => ({
    tooltip: entry.oldPath
      ? t("git.diff.renamedPath", { from: entry.oldPath, to: entry.path })
      : entry.path,
    overflow: !entry.oldPath,
  });

  return (
    <Show when={props.state.files().length > 0}>
      <DiffFileList
        ordered={props.state.ordered()}
        treeSections={props.state.treeSections()}
        structureSignature={props.state.structureSignature()}
        collapse={props.state.collapse}
        selectedPath={props.state.path()}
        tabbablePath={tabbablePath()}
        focusedKey={focusedKey()}
        onFocusKey={setFocusedKey}
        onSelectFile={pick}
        fileTag={fileChangeTag}
        fileTooltip={fileTooltip}
        isMobile={isMobile()}
        follow={!isMobile()}
        drill={isMobile()}
        ariaLabel={t("git.changes.changedFilesAria")}
        hideCoreGroupHeader={showDesktopHeader()}
        scrollRef={(el) => {
          listEl = el;
          railReturn.ref(el);
        }}
        header={
          <Show when={showDesktopHeader()}>
            <SectionHeader
              class={styles.fileGroup}
              meta={topHeader().count}
              action={
                <DiffViewButton
                  variant="section"
                  multiple={props.state.files().length > 1}
                  resetKey={orderResetKey()}
                />
              }
            >
              {topHeader().label}
            </SectionHeader>
          </Show>
        }
      />
    </Show>
  );
}

function ChangesStage(props: GitViewProps & { state: ChangesState }) {
  return (
    <FileDiff
      path={props.state.diffPath()}
      showHeader={props.isMobile}
      file={props.state.file()}
      loading={props.diff.loading()}
      loadingShown={props.state.loadSlow()}
      fallback={props.state.fallback()}
      isError={props.diff.error() !== null}
      onRetry={props.diff.error() ? props.diff.retry : undefined}
    />
  );
}

export default function GitView(props: GitViewProps) {
  const tab = createMemo(() => props.view.tab);
  bindObserver(
    () => tab() === "commits",
    () => {
      void props.history.load();
    },
  );
  const changes = createChangesState(props);
  const commits = createCommitsState(props);
  const isCommits = createMemo(() => tab() === "commits");
  const value = createMemo(() => gitViewKey(tab(), props.diff.mode()));
  const items = createMemo(() =>
    gitViewItems({
      baseRef: props.diff.baseRef(),
      uncommitted: {
        files: props.diff.uncommitted.files().length,
        settled: props.diff.uncommitted.settled(),
      },
      branch: { files: props.diff.branch.files().length, settled: props.diff.branch.settled() },
      ahead: props.ahead,
      behind: props.behind,
    }),
  );
  const railHidden = createMemo(() => (isCommits() ? commits.railHidden() : changes.railHidden()));
  const stageHidden = createMemo(() =>
    isCommits() ? commits.stageHidden() : changes.stageHidden(),
  );
  let railEl: HTMLDivElement | undefined;
  const hasPendingRefresh = createMemo(() =>
    isCommits() ? commits.hasPendingCommits() : changes.hasPendingChanges(),
  );
  const setActiveRailPointer = (inside: boolean) => {
    if (isCommits()) commits.setRailPointerInside(inside);
    else changes.setRailPointerInside(inside);
  };
  const setActiveRailFocus = (inside: boolean) => {
    if (isCommits()) commits.setRailFocusInside(inside);
    else changes.setRailFocusInside(inside);
  };
  const clearFocusHold = () => {
    changes.setRailFocusInside(false);
    commits.setRailFocusInside(false);
  };
  const syncFocusHold = () => {
    const active = document.activeElement;
    const inside = Boolean(active instanceof Node && railEl?.contains(active));
    const commitsTab = untrack(isCommits);
    changes.setRailFocusInside(inside && !commitsTab);
    commits.setRailFocusInside(inside && commitsTab);
  };
  const applyPendingRefresh = (trigger?: HTMLElement | null) => {
    const wasPending = untrack(hasPendingRefresh);
    const wasFocused = Boolean(trigger && document.activeElement === trigger);
    clearFocusHold();
    if (isCommits()) {
      if (wasPending) commits.applyPendingCommits();
      else void props.history.load();
    } else if (wasPending) {
      changes.applyPendingChanges();
    } else {
      props.diff.retry();
    }
    if (!wasFocused) {
      syncFocusHold();
      return;
    }
    queueMicrotask(() => {
      const target =
        railEl?.querySelector<HTMLElement>(
          '[role="option"][aria-selected="true"],[role="treeitem"][aria-selected="true"]',
        ) ??
        railEl?.querySelector<HTMLElement>(
          '[role="option"][tabindex="0"],[role="treeitem"][tabindex="0"]',
        );
      target?.focus({ preventScroll: true });
      syncFocusHold();
    });
  };

  const onViewChange = createMemo(() => props.onViewChange);
  const view = createMemo(() => props.view);
  const diff = createMemo(() => props.diff);
  const select = (key: GitViewKey) =>
    selectGitView({ view: view(), diff: diff(), key, onViewChange: onViewChange() });
  const step = (delta: -1 | 1) => {
    if (isCommits()) {
      commits.step(delta);
      return;
    }
    const next = stepCommitFile(changes.files(), changes.index(), delta);
    if (next) onViewChange()({ tab: "changes", sha: null, path: next });
  };
  onSettled(() => {
    props.onNavigation?.({
      value,
      items,
      select,
      shortSha: () => commits.commit()?.shortSha,
      fileCount: () => (isCommits() ? commits.files() : changes.files()).length,
      index: () => (isCommits() ? commits.selection().index : changes.index()),
      step,
      pending: hasPendingRefresh,
      refresh: applyPendingRefresh,
      clearFocusHold,
    });
    return () => props.onNavigation?.(null);
  });

  return (
    <GitFrame
      isMobile={props.isMobile}
      branch={props.branch}
      items={items()}
      value={value()}
      railHidden={railHidden()}
      stageHidden={stageHidden()}
      railRef={(el) => {
        railEl = el;
      }}
      onRailPointerEnter={(e) => {
        if (e.pointerType !== "touch") setActiveRailPointer(true);
      }}
      onRailPointerLeave={() => {
        changes.setRailPointerInside(false);
        commits.setRailPointerInside(false);
      }}
      onRailFocusIn={() => setActiveRailFocus(true)}
      onRailFocusOut={(e) => {
        if (props.isMobile && isGitRefreshElement(e.relatedTarget)) return;
        clearFocusHold();
      }}
      stageRef={props.stageRef}
      onSelect={select}
      railHeaderAction={
        <>
          <HostTag compact label={props.hostLabel} />
          <GitRefreshButton
            pending={hasPendingRefresh()}
            onRefresh={(trigger) => applyPendingRefresh(trigger)}
          />
        </>
      }
      header={
        <Show when={isCommits()} fallback={<ChangesHeader {...props} state={changes} />}>
          <CommitsHeader {...props} state={commits} />
        </Show>
      }
      rail={
        <Show when={isCommits()} fallback={<ChangesRail {...props} state={changes} />}>
          <CommitsRail {...props} state={commits} />
        </Show>
      }
      stage={
        <Show when={isCommits()} fallback={<ChangesStage {...props} state={changes} />}>
          <CommitsStage {...props} state={commits} />
        </Show>
      }
    />
  );
}
