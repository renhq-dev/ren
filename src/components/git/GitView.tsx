import { createEffect, createMemo, on, Show, type Accessor } from "solid-js";
import { attachHoverGlide } from "../../lib/motion/hoverGlide";
import { Keyed } from "../../lib/keyed";
import { diffOrderMode, orderDiffFiles } from "../../lib/git/diffOrder";
import {
  emptyChangesLabel,
  fileChangeTag,
  gitDepth,
  gitViewItems,
  gitViewKey,
  gitViewLabel,
  selectGitView,
  shownChangePath,
  type ChangesView,
  type DiffMode,
  type DiffSource,
  type LocationDiffFile,
} from "../../lib/git/locationDiff";
import { createDelayedPending, PANE_LOADING_DELAY_MS, useLoadingStart } from "../../lib/pending";
import { attachScrollFade } from "../../lib/motion/scrollFade";
import { DialogHeader } from "../ui/DialogHeader";
import { SectionHeader } from "../ui/SectionHeader";
import split from "../ui/SplitDialog.module.css";
import { createCommitsState, CommitsHeader, CommitsRail, CommitsStage } from "./CommitsPane";
import { FileDiff } from "./FileDiff";
import type { GitDialogProps } from "./GitDialog";
import { GitFrame } from "./GitFrame";
import {
  createListFocusPreserve,
  createRailReturn,
  DiffOrderBar,
  FileRow,
  FileTitle,
  railKeyDown,
  revealSelected,
} from "./gitNav";
import styles from "./GitView.module.css";

export type GitViewProps = Omit<GitDialogProps, "view"> & {
  view: ChangesView;
  stageRef: (el: HTMLElement) => void;
};

function createChangesState(props: GitViewProps) {
  const active = () => props.view.tab === "changes";
  const depth = createMemo(() => gitDepth(props.view, props.isMobile));
  const loadSlow = createDelayedPending(
    () => props.diff.loading(),
    PANE_LOADING_DELAY_MS,
    useLoadingStart(),
  );
  const shown = createMemo<{ source: DiffSource; files: readonly LocationDiffFile[] }>(
    (prev) => {
      const source = props.diff.source();
      const same = prev.source.cwd === source.cwd && prev.source.baseRef === source.baseRef;
      if (same && props.diff.loading() && !loadSlow()) return prev;
      return { source, files: props.diff.files() };
    },
    { source: { hostId: null, cwd: null, baseRef: null }, files: [] },
  );
  const ordered = createMemo(() => orderDiffFiles(shown().files, { mode: diffOrderMode() }));
  const files = () => ordered().files;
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
  const file = createMemo(() => files().find((entry) => entry.path === path()) ?? null);
  const diffPath = createMemo(() => (files().length > 0 || depth() === 1 ? path() : null));
  const isBranch = () => props.diff.mode() === "branch";
  const fallback = () => {
    const error = props.diff.error();
    if (error) return error;
    if (files().length > 0) {
      return `File no longer has ${isBranch() ? "changes on this branch" : "uncommitted changes"}`;
    }
    return emptyChangesLabel(isBranch() ? props.diff.baseRef() : null);
  };
  const railHidden = createMemo(() => depth() === 1 || files().length === 0);
  const stageHidden = createMemo(() => depth() === 0 && files().length > 0);
  return {
    depth,
    loadSlow,
    ordered,
    files,
    path,
    file,
    diffPath,
    fallback,
    railHidden,
    stageHidden,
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
      closeLabel="Close Git"
      class={split.paneHeader}
      onClose={() => props.onClose()}
    />
  );
}

function ChangesRail(props: GitViewProps & { state: ChangesState }) {
  let listEl: HTMLDivElement | undefined;
  const railReturn = createRailReturn(() => props.state.depth());
  const grouped = createMemo(() => props.state.ordered().grouped);
  createListFocusPreserve(() => listEl, grouped);
  revealSelected(
    () => listEl,
    () => (props.isMobile ? null : props.state.path()),
    diffOrderMode,
  );

  const pick = (next: string) => {
    if (props.isMobile) railReturn.remember(next);
    props.onViewChange({ tab: "changes", path: next, sha: null });
  };

  const renderFile = (entry: Accessor<LocationDiffFile>) => (
    <FileRow
      path={entry().path}
      tooltip={entry().oldPath ? `${entry().oldPath} → ${entry().path}` : entry().path}
      tooltipOverflow={!entry().oldPath}
      additions={entry().additions}
      deletions={entry().deletions}
      tag={fileChangeTag(entry())}
      selected={!props.isMobile && entry().path === props.state.path()}
      tabbable={props.isMobile || entry().path === props.state.path()}
      drill={props.isMobile}
      onSelect={() => pick(entry().path)}
    />
  );

  return (
    <Show when={props.state.files().length > 0}>
      <Show when={props.state.files().length > 1}>
        <DiffOrderBar />
      </Show>
      <div
        ref={(el) => {
          listEl = el;
          railReturn.ref(el);
          attachScrollFade(el);
          attachHoverGlide(el, { rows: `.${styles.row}` });
        }}
        class={styles.list}
        role="listbox"
        aria-label="Changed files"
        aria-orientation="vertical"
        onKeyDown={(e) =>
          railKeyDown(e, e.currentTarget, { follow: !props.isMobile, drill: props.isMobile })
        }
      >
        <Show
          when={props.state.ordered().grouped}
          fallback={
            <Keyed each={props.state.files()} by={(entry) => entry.path}>
              {renderFile}
            </Keyed>
          }
        >
          <Keyed each={props.state.ordered().groups} by={(group) => group.id}>
            {(group) => (
              <div class={styles.groupList} role="group" aria-label={group().label}>
                <SectionHeader
                  class={`${styles.group} ${styles.fileGroup}`}
                  aria-hidden="true"
                  meta={String(group().files.length)}
                >
                  {group().label}
                </SectionHeader>
                <Keyed each={group().files} by={(entry) => entry.path}>
                  {renderFile}
                </Keyed>
              </div>
            )}
          </Keyed>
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
  createEffect(
    on(tab, (current) => {
      if (current === "commits") void props.history.load();
    }),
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

  return (
    <GitFrame
      isMobile={props.isMobile}
      branch={props.branch}
      items={items()}
      value={value()}
      railHidden={railHidden()}
      stageHidden={stageHidden()}
      stageRef={props.stageRef}
      onSelect={(key) =>
        selectGitView({ view: props.view, diff: props.diff, key, onViewChange: props.onViewChange })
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
