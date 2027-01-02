import { createSignal, lazy, Show } from "solid-js";
import { asHostId } from "../../lib/daemon/hostRef";
import { ensureI18nNamespaces, t } from "../../lib/i18n/runtime";
import { blockRepeatedEnter, isImeComposing } from "../../lib/interaction/inputGuards";
import { ownedRef } from "../../lib/ownedRef";
import type { TurnDiffTarget } from "../../lib/timeline/turnDiff";
import { HostTag } from "../shared/EntityTags";
import { LazyBoundary } from "../shared/LazyBoundary";
import { SplitDialog } from "../ui/SplitDialog";
import { DialogHeader } from "../ui/DialogHeader";
import { bindTrailSlide } from "../ui/DialogTrail";
import split from "../ui/SplitDialog.module.css";
import gitDialogStyles from "./GitDialog.module.css";

const TurnDiffView = lazy(async () => {
  const [mod] = await Promise.all([import("./TurnDiffView"), ensureI18nNamespaces(["git"])]);
  return mod;
});

export interface TurnDiffDialogProps {
  target: TurnDiffTarget | null;
  isMobile: boolean;
  byKeyboard?: boolean | undefined;
  hasGit?: boolean | undefined;
  connected?: boolean | undefined;
  getReturnFocusEl?: (() => HTMLElement | null) | undefined;
  onSelectPath: (path: string | null) => void;
  onOpenFile?:
    | ((path: string, hostId: string | null, trigger: HTMLElement, byKeyboard: boolean) => void)
    | undefined;
  onOpenGit?: ((trigger: HTMLElement, byKeyboard: boolean) => void) | undefined;
  onClose: () => void;
}

export function TurnDiffDialog(props: TurnDiffDialogProps) {
  const [panel, setPanel] = createSignal<HTMLDivElement>();
  const [stage, setStage] = createSignal<HTMLElement>();
  let bodyEl: HTMLDivElement | undefined;

  const depth = () => (props.isMobile && props.target?.path != null ? 1 : 0);
  bindTrailSlide({
    host: panel,
    content: () => (props.isMobile ? bodyEl : stage()),
    place: () => ({ tab: props.target?.diff.key ?? "", depth: depth() }),
    open: () => props.target !== null,
  });

  const bindStage = ownedRef((el: HTMLElement) => {
    setStage(el);
    return () => {
      setStage((current) => (current === el ? undefined : current));
    };
  });

  return (
    <SplitDialog
      when={props.target}
      sheet={props.isMobile}
      split={!props.isMobile}
      tone="canvas"
      motion={props.byKeyboard ? "none" : undefined}
      data-host-id={props.target?.hostId ?? ""}
      ref={ownedRef((el) => {
        setPanel(el);
        return () => setPanel(undefined);
      })}
      class={`${gitDialogStyles.panel} ${props.isMobile ? gitDialogStyles.panelSheet : ""}`}
      aria-label={t("timeline.turnDiff.title")}
      returnFocus={props.getReturnFocusEl}
      onKeyDown={(event) => {
        if (!isImeComposing(event)) blockRepeatedEnter(event);
      }}
      onClose={(reason) => {
        if (reason === "escape" && depth() > 0) {
          props.onSelectPath(null);
          return;
        }
        props.onClose();
      }}
    >
      {(target) => (
        <LazyBoundary
          title={t("format.git.loadError")}
          label={t("git.changes.loading")}
          header={
            <Show
              when={!props.isMobile}
              fallback={
                <DialogHeader
                  title={t("timeline.turnDiff.title")}
                  class={gitDialogStyles.header}
                  meta={
                    <Show when={depth() === 0 && target().hostId}>
                      {(id) => <HostTag size="compact" hostId={asHostId(id())} />}
                    </Show>
                  }
                  closeLabel={t("timeline.turnDiff.close")}
                  onClose={() => props.onClose()}
                />
              }
            >
              <div class={split.headers}>
                <div class={split.railHeader}>
                  <h2 class={split.railTitle}>{t("timeline.turnDiff.title")}</h2>
                </div>
                <DialogHeader
                  title={t("timeline.turnDiff.title")}
                  closeLabel={t("timeline.turnDiff.close")}
                  class={split.paneHeader}
                  meta={
                    <Show when={target().hostId}>
                      {(id) => <HostTag hostId={asHostId(id())} />}
                    </Show>
                  }
                  onClose={() => props.onClose()}
                />
              </div>
            </Show>
          }
          stageClass={props.isMobile ? undefined : split.paneOnly}
        >
          <TurnDiffView
            target={target()}
            isMobile={props.isMobile}
            byKeyboard={props.byKeyboard}
            hasGit={props.hasGit}
            connected={props.connected}
            onSelectPath={props.onSelectPath}
            onOpenFile={props.onOpenFile}
            onOpenGit={props.onOpenGit}
            onClose={props.onClose}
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
