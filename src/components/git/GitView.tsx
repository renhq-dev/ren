import {
  createComputed,
  createEffect,
  createMemo,
  createSignal,
  on,
  onCleanup,
  Show,
  untrack,
  type Accessor,
} from "solid-js";
import { attachRovingTabIndex, LISTBOX_OPTIONS } from "../../lib/interaction/rovingFocus";
import { bindObserver } from "../../lib/interaction/reactive";
import { attachHoverGlide } from "../../lib/motion/hoverGlide";
import { Keyed } from "../../lib/keyed";
import { diffOrderMode, orderDiffFiles } from "../../lib/git/diffOrder";
import {
  ancestorKeysForOrdered,
  createTreeCollapseState,
  diffLayoutMode,
  fileNodeKey,
  orderFilesForLayout,
  resolveTreeScope,
  treeStructureSignature,
} from "../../lib/git/fileTree";
import {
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
  type ChangesView,
  type DiffMode,
  type DiffSource,
  type LocationDiffFile,
} from "../../lib/git/locationDiff";
import { createDelayedPending, PANE_LOADING_DELAY_MS, useLoadingStart } from "../../lib/pending";
import { attachScrollFade } from "../../lib/motion/scrollFade";
import { i18n, t } from "../../lib/i18n/runtime";
import { DialogHeader } from "../ui/DialogHeader";
import { SectionHeader } from "../ui/SectionHeader";
import split from "../ui/SplitDialog.module.css";
import { GitRefreshButton } from "./BranchPill";
import { createCommitsState, CommitsHeader, CommitsRail, CommitsStage } from "./CommitsPane";
import { FileDiff } from "./FileDiff";
import { FileTree, type FileTreeFileDisplay, type FileTreeSection } from "./FileTree";
import type { GitDialogProps } from "./GitDialog";
import { GitFrame } from "./GitFrame";
import {
  createListFocusPreserve,
  createRailReturn,
  DiffViewButton,
  FileRow,
  FileTitle,
  railKeyDown,
  revealSelected,
} from "./gitNav";
import styles from "./GitView.module.css";

export interface GitRefreshControl {
  pending: () => boolean;
  refresh: (trigger?: HTMLElement | null) => void;
  clearFocusHold: () => void;
}

export type GitViewProps = Omit<GitDialogProps, "view"> & {
  view: ChangesView;
  stageRef: (el: HTMLElement) => void;
  onRefreshControl?: ((control: GitRefreshControl | null) => void) | undefined;
};

function createChangesState(props: GitViewProps) {
  const active = () => props.view.tab === "changes";
  const depth = createMemo(() => gitDepth(props.view, props.isMobile));
  const [railPointerInside, setRailPointerInside] = createSignal(false);
  const [railFocusInside, setRailFocusInside] = createSignal(false);
  const [applyVersion, setApplyVersion] = createSignal(0);
  const railEngaged = createMemo(() => railPointerInside() || railFocusInside());
  bindObserver(
    () => !active() || depth() === 1,
    () => {
      setRailPointerInside(false);
      setRailFocusInside(false);
    },
  );
  const loadSlow = createDelayedPending(
    () => props.diff.loading(),
    PANE_LOADING_DELAY_MS,
    useLoadingStart(),
  );
  const liveShown = createMemo<{ source: DiffSource; files: readonly LocationDiffFile[] }>(
    (prev) => {
      const source = props.diff.source();
      const same = prev.source.cwd === source.cwd && prev.source.baseRef === source.baseRef;
      if (same && props.diff.loading() && !loadSlow()) return prev;
      return { source, files: props.diff.files() };
    },
    { source: { hostId: null, cwd: null, baseRef: null }, files: [] },
  );
  const shown = createMemo<{
    source: DiffSource;
    mode: DiffMode;
    files: readonly LocationDiffFile[];
    structure: string;
    appliedVersion: number;
    pending: boolean;
  }>(
    (prev) => {
      const live = liveShown();
      const mode = props.diff.mode();
      const version = applyVersion();
      const engaged = railEngaged();
      const liveStructure = diffStructureKey(live.files);
      const sameScope =
        prev.source.hostId === live.source.hostId &&
        prev.source.cwd === live.source.cwd &&
        prev.source.baseRef === live.source.baseRef &&
        prev.mode === mode;

      if (!engaged || !sameScope || prev.files.length === 0 || prev.appliedVersion !== version) {
        return {
          source: live.source,
          mode,
          files: live.files,
          structure: liveStructure,
          appliedVersion: version,
          pending: false,
        };
      }

      if (liveStructure === prev.structure) {
        return {
          source: live.source,
          mode,
          files: live.files,
          structure: liveStructure,
          appliedVersion: version,
          pending: false,
        };
      }

      return {
        source: prev.source,
        mode: prev.mode,
        files: prev.files,
        structure: prev.structure,
        appliedVersion: version,
        pending: true,
      };
    },
    {
      source: { hostId: null, cwd: null, baseRef: null },
      mode: untrack(() => props.diff.mode()),
      files: [],
      structure: "",
      appliedVersion: 0,
      pending: false,
    },
  );
  const ordered = createMemo(() =>
    orderDiffFiles(shown().files, { mode: diffOrderMode(), translator: i18n() }),
  );
  const files = createMemo(() => orderFilesForLayout(ordered(), diffLayoutMode(), diffOrderMode()));
  let shownMode: DiffMode | null = null;
  const path = createMemo<string | null>((prev) => {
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
      paths: files().map((file) => file.path),
      scopeChanged,
    });
  }, null);
  const collapse = createTreeCollapseState(
    () => `${shown().source.hostId ?? ""}\0${shown().source.cwd ?? ""}\0${props.diff.mode()}`,
  );
  const activeAncestors = createMemo(() => {
    const nextPath = path();
    if (!nextPath || diffLayoutMode() !== "tree") return "";
    return ancestorKeysForOrdered(ordered(), nextPath, diffOrderMode()).join("\0");
  });
  createComputed(
    on([path, diffLayoutMode, activeAncestors], ([nextPath, layout, ancestorsStr], prev) => {
      if (!nextPath || layout !== "tree" || !ancestorsStr) return;
      if (prev?.[0] === nextPath && prev[1] === layout && prev[2] === ancestorsStr) return;
      collapse.expandMany(ancestorsStr.split("\0"));
    }),
  );
  const file = createMemo(() => files().find((entry) => entry.path === path()) ?? null);
  const diffPath = createMemo(() => (files().length > 0 || depth() === 1 ? path() : null));
  const isBranch = () => props.diff.mode() === "branch";
  const fallback = () => {
    const error = props.diff.error();
    if (error) return error;
    if (files().length > 0) {
      return isBranch()
        ? t("git.changes.fileNoLongerOnBranch")
        : t("git.changes.fileNoLongerUncommitted");
    }
    return emptyChangesLabel(isBranch() ? props.diff.baseRef() : null);
  };
  const railHidden = createMemo(() => depth() === 1 || files().length === 0);
  const stageHidden = createMemo(() => depth() === 0 && files().length > 0);
  const hasPendingChanges = createMemo(() => shown().pending);
  const applyPendingChanges = () => setApplyVersion((v) => v + 1);
  return {
    depth,
    loadSlow,
    ordered,
    files,
    collapse,
    path,
    file,
    diffPath,
    fallback,
    railHidden,
    stageHidden,
    hasPendingChanges,
    applyPendingChanges,
    setRailPointerInside,
    setRailFocusInside,
  };
}

type ChangesState = ReturnType<typeof createChangesState>;

function ChangesHeader(props: GitViewProps & { state: ChangesState }) {
  const file = createMemo(() => (props.state.files().length > 0 ? props.state.file() : null));
  const label = createMemo(() => gitViewLabel(props.diff.mode(), props.diff.baseRef()));
  return (
    <DialogHeader
      title={file()?.path ?? label()}
      titleContent={
        <Show when={file()} fallback={label()}>
          {(shown) => (
            <FileTitle
              path={shown().path}
              oldPath={shown().oldPath ?? undefined}
              additions={shown().additions}
              deletions={shown().deletions}
              tag={
                shown().additions === 0 && shown().deletions === 0 ? fileChangeTag(shown()) : null
              }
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
  const isTree = createMemo(() => diffLayoutMode() === "tree");
  const railReturn = createRailReturn(() => props.state.depth());
  const grouped = createMemo(() => props.state.ordered().grouped);
  const showDesktopHeader = createMemo(() => !isMobile() && props.state.files().length > 1);
  const topHeader = createMemo(() => {
    const ordered = props.state.ordered();
    const first = ordered.grouped ? ordered.groups[0] : undefined;
    if (first) return { label: first.label, count: String(first.files.length) };
    return { label: t("git.changes.filesHeading"), count: String(ordered.files.length) };
  });
  const orderResetKey = createMemo(() => props.diff.mode());
  const structureKey = createMemo(() =>
    isTree() ? treeStructureSignature(props.state.ordered(), diffOrderMode()) : "",
  );
  const focusPreserveKey = createMemo(
    () => `${grouped()}:${diffLayoutMode()}:${diffOrderMode()}:${structureKey()}`,
  );
  const revealKey = createMemo(() => `${diffOrderMode()}:${diffLayoutMode()}`);
  createEffect(
    on(
      () => props.diff.mode(),
      () => {
        setOpened(null);
        setFocusedKey(null);
      },
      { defer: true },
    ),
  );
  createEffect(
    on([() => props.state.path(), diffLayoutMode], ([next, layout]) => {
      if (next) setOpened(next);
      if (isMobile() && next !== null && untrack(props.state.depth) === 1) {
        railReturn.remember(next, true);
      }
      if (layout === "tree" && next) setFocusedKey(fileNodeKey(next));
    }),
  );
  const toDisplay = (entry: LocationDiffFile): FileTreeFileDisplay => ({
    path: entry.path,
    oldPath: entry.oldPath,
    additions: entry.additions,
    deletions: entry.deletions,
    tag: fileChangeTag(entry),
  });
  const treeSections = createMemo<readonly FileTreeSection<FileTreeFileDisplay>[]>(() => {
    const ordered = props.state.ordered();
    if (ordered.grouped) {
      return ordered.groups.map((group) => ({
        id: group.id,
        label: group.label,
        hideHeader: showDesktopHeader() && group.id === "core",
        files: group.files.map(toDisplay),
      }));
    }
    return [
      {
        id: resolveTreeScope(ordered, diffOrderMode()),
        files: ordered.files.map(toDisplay),
      },
    ];
  });
  createListFocusPreserve(() => listEl, focusPreserveKey);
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

  const renderFile = (entry: Accessor<LocationDiffFile>) => (
    <FileRow
      path={entry().path}
      tooltip={
        entry().oldPath
          ? t("git.diff.renamedPath", { from: entry().oldPath ?? "", to: entry().path })
          : entry().path
      }
      tooltipOverflow={!entry().oldPath}
      additions={entry().additions}
      deletions={entry().deletions}
      tag={fileChangeTag(entry())}
      selected={!isMobile() && entry().path === props.state.path()}
      tabbable={entry().path === tabbablePath()}
      drill={isMobile()}
      onSelect={() => pick(entry().path)}
    />
  );

  return (
    <Show when={props.state.files().length > 0}>
      <div
        ref={(el) => {
          listEl = el;
          railReturn.ref(el);
          attachScrollFade(el);
          attachHoverGlide(el, { rows: "[data-git-row]" });
        }}
        class={styles.list}
      >
        <Show when={showDesktopHeader()}>
          <SectionHeader
            class={styles.fileGroup}
            meta={topHeader().count}
            action={<DiffViewButton variant="section" resetKey={orderResetKey()} />}
          >
            {topHeader().label}
          </SectionHeader>
        </Show>
        <Show
          when={isTree()}
          fallback={
            <div
              ref={(el) => attachRovingTabIndex(el, { items: LISTBOX_OPTIONS })}
              class={styles.listItems}
              role="listbox"
              aria-label={t("git.changes.changedFilesAria")}
              aria-orientation="vertical"
              onKeyDown={(e) => {
                if (!listEl) return;
                railKeyDown(e, listEl, { follow: !isMobile(), drill: isMobile() });
              }}
            >
              <Show
                when={props.state.ordered().grouped}
                fallback={
                  <Keyed each={props.state.ordered().files} by={(entry) => entry.path}>
                    {renderFile}
                  </Keyed>
                }
              >
                <Keyed each={props.state.ordered().groups} by={(group) => group.id}>
                  {(group) => (
                    <div class={styles.groupList} role="group" aria-label={group().label}>
                      <Show when={!showDesktopHeader() || group().id !== "core"}>
                        <SectionHeader
                          class={`${styles.group} ${styles.fileGroup}`}
                          aria-hidden="true"
                          meta={String(group().files.length)}
                        >
                          {group().label}
                        </SectionHeader>
                      </Show>
                      <Keyed each={group().files} by={(entry) => entry.path}>
                        {renderFile}
                      </Keyed>
                    </div>
                  )}
                </Keyed>
              </Show>
            </div>
          }
        >
          <FileTree
            sections={treeSections()}
            collapsed={props.state.collapse.collapsed()}
            onToggleFolder={props.state.collapse.toggle}
            onExpandFolder={props.state.collapse.expand}
            onCollapseFolder={props.state.collapse.collapse}
            selectedPath={isMobile() ? null : props.state.path()}
            focusedKey={focusedKey()}
            onFocusKey={setFocusedKey}
            onSelectFile={pick}
            isMobile={isMobile()}
            follow={!isMobile()}
            drill={isMobile()}
            ariaLabel={t("git.changes.changedFilesAria")}
            scrollContainer={() => listEl}
          />
        </Show>
      </div>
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

  untrack(() =>
    props.onRefreshControl?.({
      pending: hasPendingRefresh,
      refresh: applyPendingRefresh,
      clearFocusHold,
    }),
  );
  onCleanup(() => props.onRefreshControl?.(null));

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
      onSelect={(key) =>
        selectGitView({ view: props.view, diff: props.diff, key, onViewChange: props.onViewChange })
      }
      railHeaderAction={
        <GitRefreshButton
          pending={hasPendingRefresh()}
          onRefresh={(trigger) => applyPendingRefresh(trigger)}
        />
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
