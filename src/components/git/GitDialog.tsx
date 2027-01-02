import { HostRuntimeContext } from "../../lib/hostRuntime";
import { ownedRef } from "../../lib/ownedRef";
import type { describeHostStatus } from "../../lib/daemon/hostsAdmin";
import { createHostStatus } from "../../lib/harnesses/hostScope";
import { useBlockedAction } from "../../lib/daemon/hostConnectivity";
import { asHostId, type HostInfo } from "../../lib/daemon/hostRef";
import { createMemo, createSignal, lazy, Show, useContext } from "solid-js";
import { pickCommit, type GitHistoryStore } from "../../lib/git/gitHistory";
import { blockRepeatedEnter, isImeComposing } from "../../lib/interaction/inputGuards";
import { ensureI18nNamespaces, t } from "../../lib/i18n/runtime";
import {
  GIT_BRAND,
  gitBack,
  gitDepth,
  gitViewKey,
  gitViewLabel,
  type ChangesView,
  type LocationDiffStore,
} from "../../lib/git/locationDiff";
import { HostTag } from "../shared/EntityTags";
import { SplitDialog } from "../ui/SplitDialog";
import { DialogHeader } from "../ui/DialogHeader";
import { bindTrailSlide } from "../ui/DialogTrail";
import { LazyBoundary } from "../shared/LazyBoundary";
import split from "../ui/SplitDialog.module.css";
import { GitRailHeader, GitRefreshButton } from "./BranchPill";
import styles from "./GitDialog.module.css";

const GitWindow = lazy(async () => {
  const [mod] = await Promise.all([import("./GitWindow"), ensureI18nNamespaces(["git"])]);
  return mod;
});

export interface GitDialogProps {
  view: ChangesView | null;
  diff: LocationDiffStore;
  host?: HostInfo | null;
  showPrimaryHost?: boolean;
  history: GitHistoryStore;
  branch: string | null;
  ahead: number;
  behind: number;
  isMobile: boolean;
  motion?: "none" | undefined;
  getReturnFocusEl?: () => HTMLElement | null;
  hostsReturnFocus?: (() => HTMLElement | null) | undefined;
  onViewChange: (view: ChangesView) => void;
  onClose: () => void;
}

export type GitWindowProps = GitDialogProps & {
  view: ChangesView;
  hostLabel?: string | null;
  hostStatus?: ReturnType<typeof describeHostStatus> | undefined;
  offlineNotice?: string | undefined;
  onOfflinePaneChange?: ((open: boolean) => void) | undefined;
};

function GitLoadingHeader(props: GitWindowProps) {
  const label = createMemo(() =>
    gitViewLabel(gitViewKey(props.view.tab, props.diff.mode()), props.diff.baseRef()),
  );
  const hostId = createMemo(() => {
    const id = props.diff.hostId();
    return id ? asHostId(id) : undefined;
  });
  return (
    <Show
      when={!props.isMobile}
      fallback={
        <DialogHeader
          title={GIT_BRAND}
          meta={
            <HostTag
              hostId={hostId()}
              size="compact"
              label={props.hostLabel}
              status={props.hostStatus}
            />
          }
          class={styles.header}
          closeLabel={t("git.dialog.close")}
          onClose={() => props.onClose()}
        />
      }
    >
      <div class={split.headers}>
        <GitRailHeader
          branch={props.branch}
          action={<GitRefreshButton pending={false} disabled onRefresh={() => {}} />}
        />
        <DialogHeader
          title={label()}
          meta={<HostTag hostId={hostId()} label={props.hostLabel} status={props.hostStatus} />}
          closeLabel={t("git.dialog.close")}
          class={split.paneHeader}
          onClose={() => props.onClose()}
        />
      </div>
    </Show>
  );
}

export function GitDialog(props: GitDialogProps) {
  const hostLabelFor = useContext(HostRuntimeContext).hostLabel;
  const host = createMemo(() => (props.view ? (props.host ?? null) : null));
  const hostStatus = createHostStatus(host);
  const blocked = useBlockedAction(
    () => {
      const id = props.diff.hostId();
      return id ? asHostId(id) : null;
    },
    () => !props.diff.offline(),
  );
  const hostLabel = createMemo(() => {
    if (!props.view) return null;
    const id = props.diff.hostId();
    if (id) return host()?.label ?? hostLabelFor(asHostId(id));
    return props.showPrimaryHost ? hostLabelFor(null) : null;
  });
  const [panel, setPanel] = createSignal<HTMLDivElement>();
  const [stage, setStage] = createSignal<HTMLElement>();
  const [viewOfflinePane, setViewOfflinePane] = createSignal(false);
  let bodyEl: HTMLDivElement | undefined;
  const offlinePane = createMemo(() => {
    const view = props.view;
    if (!view || !blocked()) return false;
    if (viewOfflinePane()) return true;
    return view.tab === "commits" ? props.history.commits() === null : !props.diff.settled();
  });
  const commit = createMemo(() => {
    const view = props.view;
    return view?.tab === "commits"
      ? pickCommit(props.history.commits(), view.sha, props.isMobile)
      : null;
  });
  const single = () => commit()?.files.length === 1;
  const depth = () => gitDepth(props.view, props.isMobile, single());
  const place = () => {
    const view = props.view;
    const key = gitViewKey(view?.tab ?? "changes", props.diff.mode());
    const tab = !props.isMobile && key === "commits" ? `commits:${commit()?.sha ?? ""}` : key;
    return { tab, depth: depth() };
  };
  bindTrailSlide({
    host: panel,
    content: () => (props.isMobile ? bodyEl : stage()),
    place,
    open: () => props.view !== null,
  });
  const bindStage = ownedRef((el: HTMLElement) => {
    setStage(el);
    return () => {
      setStage((current) => (current === el ? undefined : current));
    };
  });

  return (
    <SplitDialog
      when={props.view}
      sheet={props.isMobile}
      split={!props.isMobile}
      tone="canvas"
      motion={props.motion}
      data-host-id={props.diff.hostId() ?? ""}
      offline={{
        hostId: () => props.diff.hostId() ?? null,
        hasOwnOfflinePane: offlinePane,
        hostsReturnFocus: () => props.hostsReturnFocus?.(),
      }}
      ref={ownedRef((el) => {
        setPanel(el);
        return () => setPanel(undefined);
      })}
      class={`${styles.panel} ${props.isMobile ? styles.panelSheet : ""}`}
      aria-label={GIT_BRAND}
      returnFocus={props.getReturnFocusEl}
      onKeyDown={(event) => {
        if (!isImeComposing(event)) blockRepeatedEnter(event);
      }}
      onClose={(reason) => {
        const view = props.view;
        if (reason === "escape" && view && depth() > 0) {
          props.onViewChange(gitBack(view, props.isMobile, single()));
          return;
        }
        props.onClose();
      }}
    >
      {(view) => (
        <LazyBoundary
          title={view().tab === "commits" ? t("git.commits.loadError") : t("format.git.loadError")}
          label={view().tab === "commits" ? t("git.commits.loading") : t("git.changes.loading")}
          header={
            <GitLoadingHeader
              {...props}
              view={view()}
              hostLabel={hostLabel()}
              hostStatus={hostStatus()}
            />
          }
          stageClass={props.isMobile ? undefined : split.paneOnly}
        >
          <GitWindow
            {...props}
            view={view()}
            hostLabel={hostLabel()}
            hostStatus={hostStatus()}
            offlineNotice={blocked()}
            onOfflinePaneChange={setViewOfflinePane}
            panel={panel}
            bodyRef={(el) => {
              bodyEl = el;
            }}
            stageRef={bindStage}
          />
        </LazyBoundary>
      )}
    </SplitDialog>
  );
}
