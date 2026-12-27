import {
  createComputed,
  createEffect,
  createMemo,
  createSignal,
  lazy,
  on,
  onCleanup,
  Show,
  untrack,
} from "solid-js";
import { diffOrderMode, orderDiffFiles } from "../../lib/git/diffOrder";
import { bindDeferredFocus, bindObserver, createKeyedSignal } from "../../lib/interaction/reactive";
import { scheduleAnimationFrame } from "../../lib/platform/clock";
import { diffLayoutMode, orderFilesForLayout } from "../../lib/git/fileTree";
import {
  resolveCommitSelection,
  stepCommitFile,
  type GitHistoryStore,
} from "../../lib/git/gitHistory";
import { preloadSoon } from "../../lib/idle";
import { t } from "../../lib/i18n/runtime";
import {
  GIT_BRAND,
  gitBack,
  gitDepth,
  gitViewItems,
  gitViewKey,
  gitViewLabel,
  selectGitView,
  splitFilePath,
  type ChangesView,
  type GitViewKey,
  type LocationDiffStore,
} from "../../lib/git/locationDiff";
import { BaseButton } from "../ui/BaseButton";
import { Dialog } from "../ui/Dialog";
import { DialogHeader, type Crumb } from "../ui/DialogHeader";
import { bindTrailSlide } from "../ui/DialogTrail";
import { FileName } from "../ui/FileName";
import { LazyBoundary } from "../ui/LazyBoundary";
import split from "../ui/SplitDialog.module.css";
import type { TabItem } from "../ui/Tabs";
import { BranchPill, GitRailHeader, GitRefreshButton } from "./BranchPill";
import { DiffViewButton } from "./gitNav";
import { GitStepper } from "./GitStepper";
import type { GitRefreshControl } from "./GitView";
import styles from "./GitDialog.module.css";

const GitView = lazy(() => import("./GitView"));

export interface GitDialogProps {
  view: ChangesView | null;
  diff: LocationDiffStore;
  history: GitHistoryStore;
  branch: string | null;
  ahead: number;
  behind: number;
  isMobile: boolean;
  motion?: "none" | undefined;
  getReturnFocusEl?: () => HTMLElement | null;
  onViewChange: (view: ChangesView) => void;
  onClose: () => void;
}

type GitWindowProps = GitDialogProps & { view: ChangesView };

function createGitSelection(props: {
  view: ChangesView | null;
  history: GitHistoryStore;
  isMobile: boolean;
}) {
  const selection = createMemo(() => {
    const view = props.view;
    return view?.tab === "commits"
      ? resolveCommitSelection(
          props.history.commits(),
          view,
          props.isMobile,
          diffOrderMode(),
          diffLayoutMode(),
        )
      : null;
  });
  const single = createMemo(() => selection()?.single ?? false);
  const depth = createMemo(() => gitDepth(props.view, props.isMobile, single()));
  return { selection, single, depth };
}

function pill(branch: string | null) {
  return <Show when={branch}>{(name) => <BranchPill branch={name()} />}</Show>;
}

function GitLoadingHeader(props: GitWindowProps) {
  const label = createMemo(() =>
    gitViewLabel(gitViewKey(props.view.tab, props.diff.mode()), props.diff.baseRef()),
  );
  return (
    <Show when={!props.isMobile}>
      <div class={split.headers}>
        <GitRailHeader
          branch={props.branch}
          action={<GitRefreshButton pending={false} disabled onRefresh={() => {}} />}
        />
        <DialogHeader
          title={label()}
          closeLabel={t("git.dialog.close")}
          class={split.paneHeader}
          onClose={() => props.onClose()}
        />
      </div>
    </Show>
  );
}

function GitPhoneHeader(
  props: GitWindowProps & { refreshControl: () => GitRefreshControl | null },
) {
  const git = createGitSelection(props);
  const depth = git.depth;
  const value = createMemo(() => gitViewKey(props.view.tab, props.diff.mode()));
  const tabs = createMemo<TabItem<GitViewKey>[]>(() =>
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
  const shortSha = createMemo(() => {
    const sha = props.view.sha;
    return git.selection()?.commit?.shortSha ?? sha?.slice(0, 7) ?? GIT_BRAND;
  });
  const title = createMemo(() => {
    if (depth() === 0) return GIT_BRAND;
    if (props.view.tab === "commits" && depth() === 1) return shortSha();
    return props.view.path ? splitFilePath(props.view.path).name : GIT_BRAND;
  });
  const titlePath = createMemo(() =>
    depth() > 0 && !(props.view.tab === "commits" && depth() === 1)
      ? (props.view.path ?? undefined)
      : undefined,
  );
  const trail = createMemo<Crumb[] | undefined>(() => {
    if (depth() === 0) return undefined;
    const root = () => props.onViewChange({ tab: props.view.tab, path: null, sha: null });
    const crumbs: Crumb[] = [
      {
        label: gitViewLabel(value(), props.diff.baseRef()),
        noTranslate: value() === "branch",
        onSelect: root,
      },
    ];
    if (depth() === 2) {
      crumbs.push({
        label: shortSha(),
        noTranslate: true,
        onSelect: () => props.onViewChange(gitBack(props.view, true)),
      });
    }
    return crumbs;
  });
  const changesFiles = createMemo(() => {
    if (props.view.tab !== "changes") return [];
    const ordered = orderDiffFiles(props.diff.files(), { mode: diffOrderMode() });
    return orderFilesForLayout(ordered, diffLayoutMode(), diffOrderMode());
  });
  const stepper = createMemo(() => {
    if (props.view.tab === "changes") {
      const currentPath = props.view.path;
      if (depth() !== 1 || !currentPath) return null;
      const files = changesFiles();
      const index = files.findIndex((file) => file.path === currentPath);
      if (files.length < 2 || index < 0) return null;
      return {
        kind: "changes" as const,
        index,
        total: files.length,
        files,
        path: currentPath,
      };
    }
    const selection = git.selection();
    if (depth() !== 2 || !selection?.commit || selection.total < 2 || selection.index < 0)
      return null;
    return {
      kind: "commits" as const,
      index: selection.index,
      total: selection.total,
      files: selection.files,
      sha: selection.commit.sha,
      path: selection.path ?? props.view.path,
    };
  });
  bindObserver(
    () =>
      props.view.tab === "changes" &&
      Boolean(props.view.path) &&
      !props.diff.loading() &&
      props.diff.settled() &&
      props.diff.error() === null &&
      !changesFiles().some((file) => file.path === props.view.path),
    () => {
      props.onViewChange({ tab: "changes", path: null, sha: null });
    },
  );
  const fileCount = createMemo(() =>
    props.view.tab === "commits" ? (git.selection()?.total ?? 0) : changesFiles().length,
  );
  const showView = createMemo(
    (shown: boolean) =>
      fileCount() > 0 || (shown && props.view.tab === "changes" && props.diff.loading()),
    false,
  );
  const orderResetKey = createMemo(
    () => `${value()}:${depth()}:${git.selection()?.commit?.sha ?? ""}`,
  );
  let headerEl: HTMLDivElement | undefined;
  let prevStepper = untrack(stepper);
  let focusWasInStepper = false;

  const closeSelector = () => `[aria-label="${CSS.escape(t("git.dialog.close"))}"]`;

  createComputed(() => {
    const next = stepper();
    if (prevStepper && !next) {
      const active = document.activeElement;
      focusWasInStepper = Boolean(
        active && headerEl?.contains(active) && active.closest("[data-git-stepper]"),
      );
    } else if (next) {
      focusWasInStepper = false;
    }
    prevStepper = next;
  });

  bindObserver(
    () => !stepper(),
    () => {
      if (!focusWasInStepper) return;
      focusWasInStepper = false;
      const active = document.activeElement;
      if (active && active !== document.body && active.isConnected) return;
      const fallback =
        headerEl?.querySelector<HTMLElement>("[data-crumb-back]") ??
        headerEl?.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]') ??
        headerEl?.querySelector<HTMLElement>(closeSelector());
      fallback?.focus({ preventScroll: true });
    },
    { defer: true },
  );

  let prevDepth = untrack(depth);
  createEffect(() => {
    const next = depth();
    const prev = prevDepth;
    prevDepth = next;
    if (next > prev) {
      scheduleAnimationFrame(() =>
        headerEl?.querySelector<HTMLElement>("[data-crumb-back]")?.focus({ preventScroll: true }),
      );
      return;
    }
    if (next === 0 && prev > 0) {
      queueMicrotask(() => {
        const dialog = headerEl?.closest<HTMLElement>('[role="dialog"]');
        const active = document.activeElement;
        if (active && active !== document.body && dialog?.contains(active)) return;
        const fallback =
          headerEl?.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]') ??
          headerEl?.querySelector<HTMLElement>(closeSelector());
        fallback?.focus({ preventScroll: true });
      });
    }
  });

  const [pathShown, setPathShown] = createKeyedSignal(titlePath, () => false);
  const titleContent = createMemo(() => {
    const path = titlePath();
    if (!path) return undefined;
    return (
      <BaseButton
        class={styles.titlePath}
        translate="no"
        aria-expanded={pathShown()}
        onClick={() => setPathShown((shown) => !shown)}
      >
        <Show when={pathShown()} fallback={<FileName name={title()} />}>
          {path}
        </Show>
      </BaseButton>
    );
  });

  return (
    <DialogHeader<GitViewKey>
      ref={(el) => {
        headerEl = el;
      }}
      title={title()}
      titleContent={titleContent()}
      meta={pill(props.branch)}
      trail={trail()}
      tabs={tabs()}
      tab={value()}
      tabsLabel={t("git.dialog.tabsLabel")}
      closeLabel={t("git.dialog.close")}
      class={styles.header}
      action={
        <>
          <Show when={showView()}>
            <DiffViewButton
              variant="header"
              multiple={fileCount() > 1 && !props.view.path}
              resetKey={orderResetKey()}
            />
          </Show>
          <Show when={depth() === 0}>
            <GitRefreshButton
              pending={Boolean(props.refreshControl()?.pending())}
              onRefresh={(trigger) => props.refreshControl()?.refresh(trigger)}
              onFocusOut={() => props.refreshControl()?.clearFocusHold()}
            />
          </Show>
          <Show when={stepper()}>
            {(step) => (
              <GitStepper
                index={step().index}
                total={step().total}
                onStep={(delta) => {
                  const current = step();
                  const anchorIndex = current.path
                    ? current.files.findIndex((file) => file.path === current.path)
                    : current.index;
                  const next = stepCommitFile(current.files, anchorIndex, delta);
                  if (!next) return;
                  if (current.kind === "changes") {
                    props.onViewChange({ tab: "changes", sha: null, path: next });
                  } else {
                    props.onViewChange({ tab: "commits", sha: current.sha, path: next });
                  }
                }}
              />
            )}
          </Show>
        </>
      }
      onTabChange={(key) =>
        selectGitView({ view: props.view, diff: props.diff, key, onViewChange: props.onViewChange })
      }
      onClose={() => props.onClose()}
    />
  );
}

function GitWindow(
  props: GitWindowProps & {
    panel: () => HTMLElement | undefined;
    bodyRef: (el: HTMLDivElement | undefined) => void;
    stageRef: (el: HTMLElement) => void;
  },
) {
  let focused: Element | null = null;
  const [refreshControl, setRefreshControl] = createSignal<GitRefreshControl | null>(null);

  createComputed(
    on(
      () => props.isMobile,
      () => {
        focused = document.activeElement;
      },
      { defer: true },
    ),
  );

  bindDeferredFocus(
    () => props.isMobile,
    () => {
      if (!focused || focused.isConnected) return null;
      const label = focused.getAttribute("aria-label");
      const twin = focused.matches('[role="tab"]')
        ? '[role="tab"][aria-selected="true"]'
        : label && `[aria-label="${CSS.escape(label)}"]`;
      return twin ? props.panel()?.querySelector<HTMLElement>(twin) : null;
    },
    { sync: true },
  );

  return (
    <>
      <Show when={props.isMobile}>
        <GitPhoneHeader {...props} refreshControl={refreshControl} />
      </Show>
      <div
        ref={(el) => {
          props.bodyRef(el);
          onCleanup(() => props.bodyRef(undefined));
        }}
        class={styles.body}
      >
        <LazyBoundary
          title={t("format.git.loadError")}
          label={t("git.changes.loading")}
          header={<GitLoadingHeader {...props} />}
          stageClass={props.isMobile ? undefined : split.paneOnly}
        >
          <GitView
            {...props}
            view={props.view}
            stageRef={props.stageRef}
            onRefreshControl={setRefreshControl}
          />
        </LazyBoundary>
      </div>
    </>
  );
}

export function GitDialog(props: GitDialogProps) {
  preloadSoon(() => GitView.preload());
  const [panel, setPanel] = createSignal<HTMLDivElement>();
  const [stage, setStage] = createSignal<HTMLElement>();
  let bodyEl: HTMLDivElement | undefined;
  const git = createGitSelection(props);
  const place = () => {
    const view = props.view;
    const key = gitViewKey(view?.tab ?? "changes", props.diff.mode());
    const tab =
      !props.isMobile && key === "commits" ? `commits:${git.selection()?.commit?.sha ?? ""}` : key;
    return { tab, depth: git.depth() };
  };
  bindTrailSlide({
    host: panel,
    content: () => (props.isMobile ? bodyEl : stage()),
    place,
    open: () => props.view !== null,
  });
  const bindStage = (el: HTMLElement) => {
    setStage(el);
    onCleanup(() => setStage((current) => (current === el ? undefined : current)));
  };

  return (
    <Dialog
      when={props.view}
      sheet={props.isMobile}
      surface={props.isMobile ? "opaque" : "split"}
      tone="canvas"
      motion={props.motion}
      data-host-id={props.diff.hostId() ?? ""}
      ref={(el) => {
        setPanel(el);
        onCleanup(() => setPanel(undefined));
      }}
      class={`${styles.panel} ${props.isMobile ? styles.panelSheet : ""}`}
      aria-label={GIT_BRAND}
      returnFocus={props.getReturnFocusEl}
      onClose={(reason) => {
        const view = props.view;
        if (reason === "escape" && view && git.depth() > 0) {
          props.onViewChange(gitBack(view, props.isMobile, git.single()));
          return;
        }
        props.onClose();
      }}
    >
      {(view) => (
        <GitWindow
          {...props}
          view={view()}
          panel={panel}
          bodyRef={(el) => {
            bodyEl = el;
          }}
          stageRef={bindStage}
        />
      )}
    </Dialog>
  );
}
