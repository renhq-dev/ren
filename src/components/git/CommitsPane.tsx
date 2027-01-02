import {
  createListFocusPreserve,
  createRailReturn,
  revealSelected,
} from "../../lib/git/gitRailFocus";
import { ownedRef } from "../../lib/ownedRef";
import { createMemo, createSignal, Show, untrack, type Accessor } from "solid-js";
import CloudUpload from "@lucide/solid/icons/cloud-upload";
import { createCopyFeedback } from "../../lib/copyFeedback";
import { ignoreWhitespace } from "../../lib/git/diffWhitespace";
import { t } from "../../lib/i18n/runtime";
import { createAnimationFrames } from "../../lib/platform/clock";
import { bindDiffTreeAncestors, createOrderedDiffTree, fileNodeKey } from "../../lib/git/fileTree";
import { formatFileCount, gitBack, gitDepth, summarizeDiffFiles } from "../../lib/git/locationDiff";
import {
  baseName,
  bindGitHistoryFile,
  commitsStructureKey,
  createHeldRail,
  groupCommits,
  pickCommit,
  resolveCommitFileSelection,
  stepCommitFile,
  type GitCommit,
} from "../../lib/git/gitHistory";
import { createKeyMatcher, Keyed } from "../../lib/keyed";
import {
  bindDeferredFocus,
  bindObserver,
  bindScrollReset,
  createKeyedSignal,
} from "../../lib/interaction/reactive";
import { rovingTabIndexRef, LISTBOX_OPTIONS } from "../../lib/interaction/rovingFocus";
import { hoverGlideRef } from "../../lib/motion/hoverGlide";
import { scrollFadeRef } from "../../lib/motion/scrollFade";
import { formatFullTimestamp, formatRelativeTime } from "../../lib/timeFormat";
import { asHostId } from "../../lib/daemon/hostRef";
import { DiffCounts, HostTag } from "../shared/EntityTags";
import { BaseButton } from "../ui/BaseButton";
import { CopyIcon } from "../ui/CopyIcon";
import { DialogHeader, type Crumb } from "../ui/DialogHeader";
import { Pill } from "../ui/Pill";
import { SectionHeader } from "../ui/SectionHeader";
import split from "../ui/SplitDialog.module.css";
import { ErrorBanner } from "../ui/Notice";
import { LoadingPane, MessagePane, PaneAction } from "../ui/EmptyPane";
import { DiffFileList } from "./DiffFileList";
import { FileDiff } from "./FileDiff";
import type { GitViewProps } from "./GitView";
import { DiffViewButton, FileTitle, RailRow, railKeyDown } from "./gitNav";
import { GitStepper } from "./GitStepper";
import styles from "./GitView.module.css";

const FILE_STATUS_KEYS = {
  added: "format.git.changeTag.new",
  deleted: "format.git.changeTag.deleted",
  renamed: "format.git.changeTag.renamed",
  modified: null,
} as const;

type CommitFile = GitCommit["files"][number];

const commitFileTag = (file: CommitFile) => {
  if (file.additions !== 0 || file.deletions !== 0) return null;
  const key = FILE_STATUS_KEYS[file.status ?? "modified"];
  return key ? t(key) : null;
};

export function createCommitsState(props: GitViewProps) {
  const frames = createAnimationFrames();
  const active = () => props.view.tab === "commits";
  const held = createHeldRail<{ commits: readonly GitCommit[] | null; baseRef: string | null }>({
    live: () => ({ commits: props.history.commits(), baseRef: props.history.baseRef() }),
    structureOf: (entry) => commitsStructureKey(entry.commits, entry.baseRef),
    canHold: (prev, live) =>
      live.commits !== null && prev.commits !== null && prev.commits.length > 0,
  });
  const shownCommits = createMemo(() => held.shown().commits);
  const shownBaseRef = createMemo(() => held.shown().baseRef);
  const groups = createMemo(() => groupCommits(shownCommits() ?? []));
  const commit = createMemo(() => pickCommit(shownCommits(), props.view.sha, props.isMobile));
  const tree = createOrderedDiffTree({
    sourceFiles: () => commit()?.files ?? [],
    collapseScopeKey: () => commit()?.sha ?? "",
  });
  const fileSelection = createMemo(() =>
    resolveCommitFileSelection(tree.positions(), props.view.path, props.isMobile),
  );
  const path = createMemo(() => fileSelection().path);
  bindDiffTreeAncestors({ trees: tree.trees, collapse: tree.collapse, path });
  const single = createMemo(() => fileSelection().single);
  const depth = createMemo(() => gitDepth(props.view, props.isMobile, single()));
  bindObserver(
    () => !active() || (props.isMobile && depth() > 0),
    () => held.clearHold(),
  );
  const overviewDepth = createMemo(() => (props.isMobile ? depth() - 1 : depth()));
  const overviewShown = createMemo(() => overviewDepth() === 0 && path() === null);
  const listed = createMemo(() => (shownCommits()?.length ?? 0) > 0);
  const railHidden = createMemo(() => depth() > 0 || !listed());
  const stageHidden = createMemo(() => depth() === 0 && listed());
  const [stageEl, setStageEl] = createSignal<HTMLElement>();

  const shownFile = createMemo(() => {
    const ref = props.history.selected();
    return ref && ref.sha === commit()?.sha && ref.path === path() ? props.history.file() : null;
  });
  const fileMeta = createMemo(() => tree.files()[fileSelection().index] ?? null);
  const expectedFile = createMemo(() => {
    const meta = fileMeta();
    if (!meta) return null;
    return { additions: meta.additions, deletions: meta.deletions, tag: commitFileTag(meta) };
  });

  bindGitHistoryFile({
    history: () => props.history,
    sha: () => (active() ? (commit()?.sha ?? null) : null),
    path,
  });

  const commitsReturn = createRailReturn(() => (props.isMobile ? depth() : 0));
  const filesReturn = createRailReturn(overviewDepth);

  bindObserver(path, (next) => {
    if (untrack(overviewDepth) === 1) filesReturn.remember(next, true);
  });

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
    const next = stepCommitFile(tree.files(), fileSelection().index, delta);
    if (!sha || !next) return;
    props.onViewChange({ tab: "commits", sha, path: next });
  };
  const back = () => props.onViewChange(gitBack(props.view, props.isMobile, single()));

  return {
    shownCommits,
    shownBaseRef,
    groups,
    selection: fileSelection,
    commit,
    path,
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
    tree,
    held,
  };
}

type CommitsState = ReturnType<typeof createCommitsState>;
type CommitsPaneProps = GitViewProps & { state: CommitsState };

function ShaButton(props: { commit: GitCommit }) {
  const copy = createCopyFeedback();
  const sha = createMemo(() => props.commit.sha);
  const copied = () => copy.isCopied(sha());
  return (
    <BaseButton
      class={styles.sha}
      aria-label={
        copied()
          ? t("git.commits.copiedShaAria")
          : t("git.commits.copyShaAria", { sha: props.commit.shortSha })
      }
      data-tooltip={copied() ? t("common.actions.copied") : t("git.commits.copyShaTooltip")}
      onClick={() => void copy.copy(sha(), sha(), t("git.commits.copiedShaAria"))}
    >
      <span translate="no">{props.commit.shortSha}</span>
      <CopyIcon copied={copied()} size={11} checkClass={styles.copied} />
    </BaseButton>
  );
}

function CommitAuthor(props: { name: string }) {
  return (
    <span class={styles.author} data-tooltip={props.name} data-tooltip-overflow="true">
      {props.name}
    </span>
  );
}

function CommitTime(props: { commit: GitCommit }) {
  return (
    <time
      class={styles.fixed}
      datetime={props.commit.authorDate}
      tabindex={0}
      data-tooltip={formatFullTimestamp(props.commit.authorDate)}
    >
      {formatRelativeTime(props.commit.authorDate)}
    </time>
  );
}

function Unpushed(props: { commit: GitCommit; class?: string | undefined }) {
  return (
    <Show when={!props.commit.isOnRemote}>
      <Pill size="sm" tone="neutral" class={props.class}>
        {t("git.commits.notPushed")}
      </Pill>
    </Show>
  );
}

function CommitBanner(props: { commit: GitCommit }) {
  const totals = createMemo(() => summarizeDiffFiles(props.commit.files));

  return (
    <div class={styles.banner}>
      <p class={styles.commitSubject} data-selectable="true">
        {props.commit.subject || t("git.commits.noMessage")}
      </p>
      <div class={styles.bannerMeta}>
        <ShaButton commit={props.commit} />
        <CommitAuthor name={props.commit.authorName} />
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
        {props.commit.subject || t("git.commits.noMessage")}
      </p>
      <div class={styles.summaryMeta}>
        <span>{t("git.commits.filesChanged", { count: props.commit.files.length })}</span>
        <DiffCounts added={totals().additions} removed={totals().deletions} hideZero />
        <Show when={props.commit.files.length > 1}>
          <DiffViewButton
            multiple
            variant="section"
            class={styles.summaryOrder}
            resetKey={props.resetKey}
          />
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
        data-tooltip={props.commit.subject || t("git.commits.noMessage")}
        data-tooltip-overflow="true"
      >
        {props.commit.subject || t("git.commits.noMessage")}
      </span>
      <span class={styles.stripMeta}>
        <CommitAuthor name={props.commit.authorName} />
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
          oldPath={props.state.shownFile()?.oldPath ?? undefined}
          additions={props.state.shownFile()?.additions ?? meta().additions}
          deletions={props.state.shownFile()?.deletions ?? meta().deletions}
          tag={commitFileTag(meta())}
        />
      )}
    </Show>
  );
  return (
    <Show when={props.state.commit()} fallback={t("format.git.view.commits")}>
      {(commit) => (
        <Show when={props.state.path() === null || props.state.single()} fallback={fileTitle()}>
          <span class={styles.commitTitle}>
            <ShaButton commit={commit()} />
            <Show
              when={props.state.single() && props.state.path() !== null}
              fallback={
                <span class={styles.commitByline}>
                  <CommitAuthor name={commit().authorName} />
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
    if (!commit) return t("format.git.view.commits");
    return props.state.path() ?? commit.shortSha;
  });

  const hostId = createMemo(() => {
    const id = props.diff.hostId();
    return id ? asHostId(id) : undefined;
  });

  bindDeferredFocus(drilled, (next) =>
    next ? headerEl?.querySelector<HTMLElement>("[data-crumb-back]") : null,
  );

  return (
    <DialogHeader
      ref={(el) => {
        headerEl = el;
      }}
      title={title()}
      titleContent={<CommitTitle state={props.state} />}
      meta={<HostTag hostId={hostId()} label={props.hostLabel} />}
      trail={trail()}
      action={
        <>
          <Show when={props.state.path()}>
            <DiffViewButton variant="header" resetKey={props.state.commit()?.sha} />
          </Show>
          <Show when={drilled() && props.state.tree.files().length > 1}>
            <GitStepper
              index={props.state.selection().index}
              total={props.state.tree.files().length}
              onStep={(delta) => props.state.step(delta)}
            />
          </Show>
        </>
      }
      closeLabel={t("git.dialog.close")}
      class={split.paneHeader}
      onClose={() => props.onClose()}
    />
  );
}

export function CommitsRail(props: CommitsPaneProps) {
  let listEl: HTMLDivElement | undefined;
  createListFocusPreserve(
    () => listEl,
    () => props.state.shownCommits(),
  );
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
  const isSelectedSha = createKeyMatcher(() =>
    props.isMobile ? null : (props.state.commit()?.sha ?? null),
  );
  const isTabbableSha = createKeyMatcher(tabbableSha);

  const renderCommit = (entry: Accessor<GitCommit>) => {
    const subject = createMemo(() => entry().subject || t("git.commits.noMessage"));
    return (
      <RailRow
        itemKey={entry().sha}
        selected={isSelectedSha(entry().sha)}
        tabbable={isTabbableSha(entry().sha)}
        drill={props.isMobile}
        tooltip={entry().isOnRemote ? subject() : t("git.commits.notPushed")}
        tooltipOverflow={entry().isOnRemote}
        tooltipOverflowText={entry().isOnRemote ? undefined : subject()}
        primary={subject()}
        secondary={
          <span class={styles.commitMeta}>
            <span class={styles.commitSha} translate="no">
              {entry().shortSha}
            </span>{" "}
            {formatRelativeTime(entry().authorDate)}
            {t("git.commits.metaFilesSuffix", { files: formatFileCount(entry().files.length) })}
          </span>
        }
        end={
          <Show when={!entry().isOnRemote}>
            <span class={styles.unpushedCue} role="img" aria-label={t("git.commits.notPushed")}>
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
        message={props.offlineNotice ? null : props.history.error()}
        action={t("git.actions.retry")}
        dismissible
        onAction={() => void props.history.load()}
      />
      <div
        ref={[
          (el) => {
            listEl = el;
            props.state.commitsReturn.ref(el);
          },
          scrollFadeRef(),
          hoverGlideRef({ rows: `.${styles.row}` }),
        ]}
        class={styles.list}
      >
        <Show when={props.state.shownBaseRef() && props.state.groups().own.length === 0}>
          <div class={styles.groupList}>
            <SectionHeader class={styles.group}>{t("git.commits.thisBranchGroup")}</SectionHeader>
            <div class={styles.note}>{t("git.commits.emptyBranch")}</div>
          </div>
        </Show>
        <div
          ref={rovingTabIndexRef({ items: LISTBOX_OPTIONS })}
          class={styles.listItems}
          role="listbox"
          aria-label={t("git.commits.listAria")}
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
            <div
              class={styles.groupList}
              role="group"
              aria-label={t("git.commits.thisBranchGroup")}
            >
              <Show when={props.state.shownBaseRef()}>
                <SectionHeader class={styles.group} aria-hidden="true">
                  {t("git.commits.thisBranchGroup")}
                </SectionHeader>
              </Show>
              <Keyed each={props.state.groups().own} by={(entry) => entry.sha}>
                {renderCommit}
              </Keyed>
            </div>
          </Show>
          <Show when={props.state.groups().base.length > 0}>
            <div class={styles.groupList} role="group" aria-label={t("git.commits.baseGroup")}>
              <Show when={props.state.shownBaseRef()}>
                {(ref) => (
                  <SectionHeader class={styles.group} aria-hidden="true" meta={baseName(ref())}>
                    {t("git.commits.baseGroup")}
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
  const openedState = createMemo<{ sha: string; path: string | null }>(
    (prev = { sha: untrack(() => props.commit.sha), path: null }) => {
      const sha = props.commit.sha;
      const next = props.state.path();
      if (prev.sha !== sha) return { sha, path: next };
      return next !== null ? { sha, path: next } : prev;
    },
  );
  const opened = () => openedState().path;
  const focusResetKey = createMemo(() => `${openedState().sha}\0${openedState().path ?? ""}`);
  const [focusedKey, setFocusedKey] = createKeyedSignal<string | null, string>(
    focusResetKey,
    () => {
      const next = opened();
      return next !== null ? fileNodeKey(next) : null;
    },
  );
  const isMobile = createMemo(() => props.isMobile);
  const rovingKey = createMemo(() => {
    const files = props.state.tree.files();
    const last = opened();
    return files.some((file) => file.path === last) ? last : (files[0]?.path ?? null);
  });
  const effectiveFocusedKey = createMemo(() => {
    const direct = focusedKey();
    if (direct) return direct;
    const roving = rovingKey();
    return roving ? fileNodeKey(roving) : null;
  });

  bindScrollReset(
    () => filesEl,
    () => props.commit.sha,
  );

  return (
    <DiffFileList
      tree={props.state.tree}
      selectedPath={null}
      tabbablePath={rovingKey()}
      focusedKey={effectiveFocusedKey()}
      onFocusKey={setFocusedKey}
      onSelectFile={(next) => props.state.pickFile(next)}
      fileTag={commitFileTag}
      isMobile={isMobile()}
      follow={false}
      drill={true}
      back={isMobile() ? () => props.state.back() : undefined}
      ariaLabel={t("git.commits.filesInCommitAria", { sha: props.commit.shortSha })}
      listClass={isMobile() ? "" : styles.overviewList}
      listTabIndex={-1}
      scrollRef={(el) => {
        filesEl = el;
        props.state.filesReturn.ref(el);
      }}
    />
  );
}

export function CommitsStage(props: CommitsPaneProps) {
  const summaryResetKey = createMemo(
    () => `${props.state.commit()?.sha ?? ""}:${props.state.overviewShown()}`,
  );
  const fileFallback = createMemo(() => {
    if (props.offlineNotice) return props.offlineNotice;
    const err = props.history.fileError();
    if (err) return err;
    const expected = props.state.expectedFile();
    if (ignoreWhitespace() && expected && (expected.additions > 0 || expected.deletions > 0)) {
      return t("format.git.note.whitespaceHidden");
    }
    return t("git.commits.noTextChanges");
  });
  const fileDiff = () => (
    <FileDiff
      path={props.state.path()}
      active={!props.state.overviewShown() && (!props.isMobile || !props.state.stageHidden())}
      showHeader={props.isMobile}
      file={props.state.shownFile()}
      expected={props.state.expectedFile()}
      loading={!props.offlineNotice && props.history.fileLoading()}
      fallback={fileFallback()}
      isError={!props.offlineNotice && props.history.fileError() !== null}
      onRetry={
        !props.offlineNotice && props.history.fileError()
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
      when={props.state.shownCommits()}
      fallback={
        <Show
          when={!props.offlineNotice}
          fallback={<MessagePane title={props.offlineNotice ?? ""} />}
        >
          <Show
            when={props.history.error()}
            fallback={<LoadingPane label={t("git.commits.loading")} />}
          >
            {(message) => (
              <MessagePane error title={t("git.commits.loadError")} detail={message()}>
                <PaneAction onClick={() => void props.history.load()}>
                  {t("git.actions.retry")}
                </PaneAction>
              </MessagePane>
            )}
          </Show>
        </Show>
      }
    >
      <Show
        when={props.state.listed()}
        fallback={<MessagePane title={t("git.commits.emptyList")} />}
      >
        <Show
          when={props.state.commit()}
          fallback={<MessagePane title={t("git.commits.notListed")} />}
        >
          {(commit) => (
            <div
              ref={ownedRef((el) => {
                props.state.setStageEl(el);
                return () => props.state.setStageEl(undefined);
              })}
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
                  fallback={<MessagePane title={t("git.commits.emptyFiles")} />}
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
