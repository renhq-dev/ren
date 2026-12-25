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
import CloudUpload from "lucide-solid/icons/cloud-upload";
import { createCopyFeedback } from "../../lib/copyFeedback";
import { createAnimationFrames, scheduleAnimationFrame } from "../../lib/platform/clock";
import { diffOrderMode, orderDiffFiles } from "../../lib/git/diffOrder";
import {
  ancestorKeysForOrdered,
  createTreeCollapseState,
  diffLayoutMode,
  fileNodeKey,
  resolveTreeScope,
  treeStructureSignature,
} from "../../lib/git/fileTree";
import { formatFileCount, gitBack, gitDepth, summarizeDiffFiles } from "../../lib/git/locationDiff";
import {
  baseName,
  findCommitFile,
  groupCommits,
  resolveCommitSelection,
  stepCommitFile,
  type GitCommit,
} from "../../lib/git/gitHistory";
import { Keyed } from "../../lib/keyed";
import { attachRovingTabIndex, LISTBOX_OPTIONS } from "../../lib/interaction/rovingFocus";
import { attachHoverGlide } from "../../lib/motion/hoverGlide";
import { attachScrollFade } from "../../lib/motion/scrollFade";
import { formatFullTimestamp, formatRelativeTime } from "../../lib/timeline/turns";
import { BaseButton } from "../ui/BaseButton";
import { CopyIcon } from "../ui/CopyIcon";
import { DialogHeader, type Crumb } from "../ui/DialogHeader";
import { DiffCounts } from "../ui/DiffCounts";
import { Pill } from "../ui/Pill";
import { SectionHeader } from "../ui/SectionHeader";
import split from "../ui/SplitDialog.module.css";
import { ErrorBanner, LoadingPane, MessagePane, PaneAction } from "../ui/States";
import { FileDiff } from "./FileDiff";
import { FileTree, type FileTreeFileDisplay, type FileTreeSection } from "./FileTree";
import type { GitViewProps } from "./GitView";
import {
  createListFocusPreserve,
  createRailReturn,
  DiffViewButton,
  FileRow,
  FileTitle,
  RailRow,
  railKeyDown,
  revealSelected,
} from "./gitNav";
import { GitStepper } from "./GitStepper";
import styles from "./GitView.module.css";

const FILE_STATUS_LABELS = {
  added: "New",
  deleted: "Deleted",
  renamed: "Renamed",
  modified: null,
} as const;

type CommitFile = GitCommit["files"][number];

const commitFileTag = (file: CommitFile) =>
  file.additions === 0 && file.deletions === 0
    ? FILE_STATUS_LABELS[file.status ?? "modified"]
    : null;

export function createCommitsState(props: GitViewProps) {
  const frames = createAnimationFrames();
  const active = () => props.view.tab === "commits";
  const groups = createMemo(() => groupCommits(props.history.commits() ?? []));
  const selection = createMemo(() =>
    resolveCommitSelection(
      props.history.commits(),
      props.view,
      props.isMobile,
      diffOrderMode(),
      diffLayoutMode(),
    ),
  );
  const commit = createMemo(() => selection().commit);
  const ordered = createMemo(() =>
    orderDiffFiles(commit()?.files ?? [], { mode: diffOrderMode() }),
  );
  const collapse = createTreeCollapseState(() => commit()?.sha ?? "");
  const path = createMemo(() => selection().path);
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
  const files = () => selection().files;
  const single = createMemo(() => selection().single);
  const depth = createMemo(() => gitDepth(props.view, props.isMobile, single()));
  const overviewDepth = createMemo(() => (props.isMobile ? depth() - 1 : depth()));
  const overviewShown = createMemo(() => overviewDepth() === 0 && path() === null);
  const listed = createMemo(() => (props.history.commits()?.length ?? 0) > 0);
  const railHidden = createMemo(() => depth() > 0 || !listed());
  const stageHidden = createMemo(() => depth() === 0 && listed());
  const [stageEl, setStageEl] = createSignal<HTMLElement>();

  const shownFile = createMemo(() => {
    const ref = props.history.selected();
    return ref && ref.sha === commit()?.sha && ref.path === path() ? props.history.file() : null;
  });
  const fileMeta = createMemo(() => {
    const sha = commit()?.sha;
    const shown = path();
    return findCommitFile(props.history.commits(), sha && shown ? { sha, path: shown } : null);
  });
  const expectedFile = createMemo(() => {
    const meta = fileMeta();
    if (!meta) return null;
    return { additions: meta.additions, deletions: meta.deletions, tag: commitFileTag(meta) };
  });

  createEffect(() => {
    const sha = active() ? (commit()?.sha ?? null) : null;
    const next = path();
    const current = untrack(props.history.selected);
    if (sha && next) {
      if (current?.sha !== sha || current.path !== next)
        void props.history.openFile({ sha, path: next });
    } else if (current) {
      props.history.closeFile();
    }
  });
  onCleanup(() => props.history.closeFile());

  const commitsReturn = createRailReturn(() => (props.isMobile ? depth() : 0));
  const filesReturn = createRailReturn(overviewDepth);

  createEffect(
    on(path, (next) => {
      if (next !== null && untrack(overviewDepth) === 1) filesReturn.remember(next, true);
    }),
  );

  const focusStage = () =>
    frames.replace(() => {
      const stage = untrack(stageEl);
      const target =
        stage?.querySelector<HTMLElement>(
          '[role="listbox"]:not([hidden] *) [role="option"][tabindex="0"], [role="tree"]:not([hidden] *) [role="treeitem"][tabindex="0"]',
        ) ?? stage?.querySelector<HTMLElement>('[role="region"]:not([hidden] *)');
      target?.focus({ preventScroll: true });
    });

  const selectCommit = (sha: string) => {
    if (props.isMobile) commitsReturn.remember(sha);
    if (sha !== commit()?.sha) filesReturn.forget();
    if (sha !== props.view.sha || props.view.path !== null || props.isMobile) {
      props.onViewChange({ tab: "commits", sha, path: null });
    }
  };
  const openCommit = (sha: string, byKeyboard: boolean) => {
    selectCommit(sha);
    if (byKeyboard && !props.isMobile) focusStage();
  };
  const pickFile = (next: string) => {
    const sha = commit()?.sha;
    if (!sha) return;
    filesReturn.remember(next);
    props.onViewChange({ tab: "commits", sha, path: next });
  };
  const step = (delta: -1 | 1) => {
    const sha = commit()?.sha;
    const next = stepCommitFile(files(), selection().index, delta);
    if (!sha || !next) return;
    props.onViewChange({ tab: "commits", sha, path: next });
  };
  const back = () => props.onViewChange(gitBack(props.view, props.isMobile, single()));

  return {
    groups,
    selection,
    commit,
    ordered,
    collapse,
    path,
    files,
    single,
    depth,
    overviewShown,
    listed,
    railHidden,
    stageHidden,
    shownFile,
    fileMeta,
    expectedFile,
    commitsReturn,
    filesReturn,
    stageEl,
    setStageEl,
    selectCommit,
    openCommit,
    pickFile,
    step,
    back,
  };
}

type CommitsState = ReturnType<typeof createCommitsState>;
type CommitsPaneProps = GitViewProps & { state: CommitsState };

function ShaButton(props: { commit: GitCommit }) {
  const copy = createCopyFeedback();
  const copied = () => copy.isCopied("sha");
  return (
    <BaseButton
      class={styles.sha}
      aria-label={copied() ? "Copied commit SHA" : `Copy commit SHA ${props.commit.shortSha}`}
      data-tooltip={copied() ? "Copied" : "Copy commit SHA"}
      onClick={() => void copy.copy(props.commit.sha, "sha", "Copied commit SHA")}
    >
      <span translate="no">{props.commit.shortSha}</span>
      <CopyIcon copied={copied()} size={11} checkClass={styles.copied} />
    </BaseButton>
  );
}

function CommitTime(props: { commit: GitCommit }) {
  return (
    <span class={styles.fixed} data-tooltip={formatFullTimestamp(props.commit.authorDate)}>
      {formatRelativeTime(props.commit.authorDate)}
    </span>
  );
}

function Unpushed(props: { commit: GitCommit; class?: string }) {
  return (
    <Show when={!props.commit.isOnRemote}>
      <Pill size="sm" tone="neutral" class={props.class}>
        Not pushed
      </Pill>
    </Show>
  );
}

function CommitBanner(props: { commit: GitCommit }) {
  const totals = createMemo(() => summarizeDiffFiles(props.commit.files));

  return (
    <div class={styles.banner}>
      <p class={styles.commitSubject} data-selectable="true">
        {props.commit.subject || "No message"}
      </p>
      <div class={styles.bannerMeta}>
        <ShaButton commit={props.commit} />
        <span class={styles.author}>{props.commit.authorName}</span>
        <CommitTime commit={props.commit} />
        <DiffCounts added={totals().additions} removed={totals().deletions} hideZero />
        <Unpushed commit={props.commit} />
      </div>
    </div>
  );
}

function CommitSummary(props: { commit: GitCommit; resetKey: string }) {
  const totals = createMemo(() => summarizeDiffFiles(props.commit.files));
  return (
    <div class={styles.summary}>
      <p class={styles.commitSubject} data-selectable="true">
        {props.commit.subject || "No message"}
      </p>
      <div class={styles.summaryMeta}>
        <span>{`${formatFileCount(props.commit.files.length)} changed`}</span>
        <DiffCounts added={totals().additions} removed={totals().deletions} hideZero />
        <Show when={props.commit.files.length > 1}>
          <DiffViewButton variant="section" class={styles.summaryOrder} resetKey={props.resetKey} />
        </Show>
      </div>
    </div>
  );
}

function CommitStrip(props: { commit: GitCommit }) {
  return (
    <div class={styles.strip}>
      <span
        class={styles.stripSubject}
        data-selectable="true"
        data-tooltip={props.commit.subject || "No message"}
        data-tooltip-overflow="true"
      >
        {props.commit.subject || "No message"}
      </span>
      <span class={styles.stripMeta}>
        <span class={styles.author}>{props.commit.authorName}</span>
        <CommitTime commit={props.commit} />
      </span>
    </div>
  );
}

function CommitTitle(props: { state: CommitsState }) {
  const fileTitle = () => (
    <Show when={props.state.fileMeta()}>
      {(meta) => (
        <FileTitle
          path={meta().path}
          additions={meta().additions}
          deletions={meta().deletions}
          tag={commitFileTag(meta())}
        />
      )}
    </Show>
  );
  return (
    <Show when={props.state.commit()} fallback="Commits">
      {(commit) => (
        <Show when={props.state.path() === null || props.state.single()} fallback={fileTitle()}>
          <span class={styles.commitTitle}>
            <ShaButton commit={commit()} />
            <Show
              when={props.state.single() && props.state.path() !== null}
              fallback={
                <span class={styles.commitByline}>
                  <span class={styles.author}>{commit().authorName}</span>
                  <CommitTime commit={commit()} />
                </span>
              }
            >
              {fileTitle()}
            </Show>
            <Unpushed commit={commit()} class={styles.unpushedBadge} />
          </span>
        </Show>
      )}
    </Show>
  );
}

export function CommitsHeader(props: CommitsPaneProps) {
  let headerEl: HTMLDivElement | undefined;
  const drilled = createMemo(() => props.state.depth() > 0);
  const trail = createMemo<Crumb[] | undefined>(() => {
    const commit = props.state.commit();
    if (!drilled() || !commit) return undefined;
    return [{ label: commit.shortSha, onSelect: () => props.state.back() }];
  });
  const title = createMemo(() => {
    const commit = props.state.commit();
    if (!commit) return "Commits";
    return props.state.path() ?? commit.shortSha;
  });

  createEffect(
    on(
      drilled,
      (next) => {
        if (!next) return;
        scheduleAnimationFrame(() =>
          headerEl?.querySelector<HTMLElement>("[data-crumb-back]")?.focus({ preventScroll: true }),
        );
      },
      { defer: true },
    ),
  );

  return (
    <DialogHeader
      ref={(el) => {
        headerEl = el;
      }}
      title={title()}
      titleContent={<CommitTitle state={props.state} />}
      trail={trail()}
      action={
        <Show when={drilled() && props.state.files().length > 1}>
          <GitStepper
            index={props.state.selection().index}
            total={props.state.files().length}
            onStep={(delta) => props.state.step(delta)}
          />
        </Show>
      }
      closeLabel="Close Git"
      class={split.paneHeader}
      onClose={() => props.onClose()}
    />
  );
}

export function CommitsRail(props: CommitsPaneProps) {
  let listEl: HTMLDivElement | undefined;
  revealSelected(
    () => listEl,
    () => (props.isMobile ? null : (props.state.commit()?.sha ?? null)),
  );

  const tabbableSha = createMemo(() => {
    const active = !props.isMobile ? props.state.commit()?.sha : null;
    if (active) return active;
    const { own, base } = props.state.groups();
    return (own.at(0) ?? base.at(0))?.sha ?? null;
  });

  const renderCommit = (entry: Accessor<GitCommit>) => {
    const selected = () => !props.isMobile && entry().sha === props.state.commit()?.sha;
    return (
      <RailRow
        itemKey={entry().sha}
        selected={selected()}
        tabbable={entry().sha === tabbableSha()}
        drill={props.isMobile}
        tooltip={entry().subject}
        tooltipOverflow
        primary={entry().subject || "No message"}
        secondary={
          <span class={styles.commitMeta}>
            <span class={styles.commitSha} translate="no">
              {entry().shortSha}
            </span>{" "}
            <span data-tooltip={formatFullTimestamp(entry().authorDate)}>
              {formatRelativeTime(entry().authorDate)}
            </span>
            {`, ${formatFileCount(entry().files.length)}`}
          </span>
        }
        end={
          <Show when={!entry().isOnRemote}>
            <span
              class={styles.unpushedCue}
              role="img"
              aria-label="Not pushed"
              data-tooltip="Not pushed"
            >
              <CloudUpload size={13} strokeWidth={1.85} aria-hidden="true" />
            </span>
          </Show>
        }
        onSelect={(e) => props.state.openCommit(entry().sha, e.detail === 0)}
      />
    );
  };

  return (
    <Show when={props.state.listed()}>
      <ErrorBanner
        class={styles.error}
        message={props.history.error()}
        action="Retry"
        dismissible
        onAction={() => void props.history.load()}
      />
      <div
        ref={(el) => {
          listEl = el;
          props.state.commitsReturn.ref(el);
          attachScrollFade(el);
          attachHoverGlide(el, { rows: `.${styles.row}` });
        }}
        class={styles.list}
      >
        <Show when={props.history.baseRef() && props.state.groups().own.length === 0}>
          <div class={styles.groupList}>
            <SectionHeader class={styles.group}>This branch</SectionHeader>
            <div class={styles.note}>No commits on this branch yet</div>
          </div>
        </Show>
        <div
          ref={(el) => attachRovingTabIndex(el, { items: LISTBOX_OPTIONS })}
          class={styles.listItems}
          role="listbox"
          aria-label="Commits"
          aria-orientation="vertical"
          onKeyDown={(e) => {
            if (!listEl) return;
            railKeyDown(e, listEl, {
              follow: !props.isMobile,
              preview: (sha) => props.state.selectCommit(sha),
              drill: true,
            });
          }}
        >
          <Show when={props.state.groups().own.length > 0}>
            <div class={styles.groupList} role="group" aria-label="This branch">
              <Show when={props.history.baseRef()}>
                <SectionHeader class={styles.group} aria-hidden="true">
                  This branch
                </SectionHeader>
              </Show>
              <Keyed each={props.state.groups().own} by={(entry) => entry.sha}>
                {renderCommit}
              </Keyed>
            </div>
          </Show>
          <Show when={props.state.groups().base.length > 0}>
            <div class={styles.groupList} role="group" aria-label="Base">
              <Show when={props.history.baseRef()}>
                {(ref) => (
                  <SectionHeader class={styles.group} aria-hidden="true" meta={baseName(ref())}>
                    Base
                  </SectionHeader>
                )}
              </Show>
              <Keyed each={props.state.groups().base} by={(entry) => entry.sha}>
                {renderCommit}
              </Keyed>
            </div>
          </Show>
        </div>
      </div>
    </Show>
  );
}

function CommitFiles(props: CommitsPaneProps & { commit: GitCommit }) {
  let filesEl: HTMLDivElement | undefined;
  const [opened, setOpened] = createSignal<string | null>(null);
  const [focusedKey, setFocusedKey] = createSignal<string | null>(null);
  const isMobile = createMemo(() => props.isMobile);
  const isTree = createMemo(() => diffLayoutMode() === "tree");
  const grouped = createMemo(() => props.state.ordered().grouped);
  const structureKey = createMemo(() =>
    isTree() ? treeStructureSignature(props.state.ordered(), diffOrderMode()) : "",
  );
  const focusPreserveKey = createMemo(
    () => `${grouped()}:${diffLayoutMode()}:${diffOrderMode()}:${structureKey()}`,
  );
  createListFocusPreserve(() => filesEl, focusPreserveKey);
  const rovingKey = createMemo(() => {
    const files = props.state.files();
    const last = opened();
    return files.some((file) => file.path === last) ? last : (files[0]?.path ?? null);
  });
  const effectiveFocusedKey = createMemo(() => {
    const direct = focusedKey();
    if (direct) return direct;
    const roving = rovingKey();
    return roving ? fileNodeKey(roving) : null;
  });
  const toDisplay = (file: CommitFile): FileTreeFileDisplay => ({
    path: file.path,
    additions: file.additions,
    deletions: file.deletions,
    tag: commitFileTag(file),
  });
  const treeSections = createMemo<readonly FileTreeSection<FileTreeFileDisplay>[]>(() => {
    const ordered = props.state.ordered();
    if (ordered.grouped) {
      return ordered.groups.map((group) => ({
        id: group.id,
        label: group.label,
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

  createEffect(
    on(
      () => props.commit.sha,
      () => {
        setOpened(null);
        setFocusedKey(null);
        if (filesEl) filesEl.scrollTop = 0;
      },
      { defer: true },
    ),
  );
  createEffect(
    on(
      () => props.state.path(),
      (next) => {
        if (next !== null) {
          setOpened(next);
          setFocusedKey(fileNodeKey(next));
        }
      },
    ),
  );

  const renderFile = (file: Accessor<CommitFile>) => (
    <FileRow
      path={file().path}
      additions={file().additions}
      deletions={file().deletions}
      tag={commitFileTag(file())}
      selected={false}
      tabbable={file().path === rovingKey()}
      drill={isMobile()}
      onSelect={() => props.state.pickFile(file().path)}
    />
  );

  return (
    <div
      ref={(el) => {
        filesEl = el;
        props.state.filesReturn.ref(el);
        attachScrollFade(el);
        attachHoverGlide(el, { rows: "[data-git-row]" });
      }}
      class={`${styles.list} ${isMobile() ? "" : styles.overviewList}`}
    >
      <Show
        when={isTree()}
        fallback={
          <div
            ref={(el) => attachRovingTabIndex(el, { items: LISTBOX_OPTIONS })}
            class={styles.listItems}
            role="listbox"
            tabIndex={-1}
            aria-label={`Files in commit ${props.commit.shortSha}`}
            aria-orientation="vertical"
            onKeyDown={(e) => {
              if (!filesEl) return;
              railKeyDown(e, filesEl, {
                follow: false,
                drill: true,
                back: isMobile() ? () => props.state.back() : undefined,
              });
            }}
          >
            <Show
              when={props.state.ordered().grouped}
              fallback={
                <Keyed each={props.state.ordered().files} by={(file) => file.path}>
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
                    <Keyed each={group().files} by={(file) => file.path}>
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
          selectedPath={null}
          focusedKey={effectiveFocusedKey()}
          onFocusKey={setFocusedKey}
          onSelectFile={(next) => props.state.pickFile(next)}
          isMobile={isMobile()}
          follow={false}
          drill={true}
          back={isMobile() ? () => props.state.back() : undefined}
          ariaLabel={`Files in commit ${props.commit.shortSha}`}
          scrollContainer={() => filesEl}
        />
      </Show>
    </div>
  );
}

export function CommitsStage(props: CommitsPaneProps) {
  const summaryResetKey = createMemo(
    () => `${props.state.commit()?.sha ?? ""}:${props.state.overviewShown()}`,
  );
  const fileDiff = () => (
    <FileDiff
      path={props.state.path()}
      showHeader={props.isMobile}
      file={props.state.shownFile()}
      expected={props.state.expectedFile()}
      loading={props.history.fileLoading()}
      fallback={props.history.fileError() ?? "No text changes to show"}
      isError={props.history.fileError() !== null}
      onRetry={
        props.history.fileError()
          ? () => {
              const ref = props.history.selected();
              if (ref) void props.history.openFile(ref);
            }
          : undefined
      }
    />
  );

  return (
    <Show
      when={props.history.commits()}
      fallback={
        <Show when={props.history.error()} fallback={<LoadingPane label="Loading commits" />}>
          {(message) => (
            <MessagePane error title="Couldn't load commits" detail={message()}>
              <PaneAction onClick={() => void props.history.load()}>Retry</PaneAction>
            </MessagePane>
          )}
        </Show>
      }
    >
      <Show when={props.state.listed()} fallback={<MessagePane title="No commits yet" />}>
        <Show
          when={props.state.commit()}
          fallback={<MessagePane title="Commit no longer listed" />}
        >
          {(commit) => (
            <div
              ref={(el) => {
                props.state.setStageEl(el);
                onCleanup(() => props.state.setStageEl(undefined));
              }}
              class={styles.stagePages}
            >
              <div class={styles.stagePage} hidden={!props.state.overviewShown()}>
                <Show
                  when={props.isMobile}
                  fallback={<CommitSummary commit={commit()} resetKey={summaryResetKey()} />}
                >
                  <CommitBanner commit={commit()} />
                </Show>
                <Show
                  when={commit().files.length > 0}
                  fallback={<MessagePane title="No files changed" />}
                >
                  <CommitFiles {...props} commit={commit()} />
                </Show>
              </div>
              <div class={styles.stagePage} hidden={props.state.overviewShown()}>
                <Show when={!props.isMobile && props.state.single()}>
                  <CommitStrip commit={commit()} />
                </Show>
                {fileDiff()}
              </div>
            </div>
          )}
        </Show>
      </Show>
    </Show>
  );
}
