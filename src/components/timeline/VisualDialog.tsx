import { ownedRef } from "../../lib/ownedRef";
import { createMemo, createSignal, lazy, Show } from "solid-js";
import LayoutPanelTop from "@lucide/solid/icons/layout-panel-top";
import { t } from "../../lib/i18n/runtime";
import { addVisualDraft, type VisualDialogTarget } from "../../lib/visuals/visualInteract";
import { LazyBoundary } from "../shared/LazyBoundary";
import { ReadingDialog, ReadingHeader } from "../ui/ReadingDialog";
import styles from "./VisualDialog.module.css";

const VisualDialogView = lazy(() => import("./VisualDialogView"));

interface VisualDialogProps {
  target: VisualDialogTarget | null;
  isMobile: boolean;
  restoreFocus?: boolean | undefined;
  onClose: () => void;
}

export function VisualDialog(props: VisualDialogProps) {
  const [panelEl, setPanelEl] = createSignal<HTMLDivElement>();
  const openedByKeyboard = createMemo<boolean>((prev = false) =>
    props.target ? Boolean(props.target.byKeyboard) : prev,
  );
  const hostId = createMemo<string | null>((previous = null) =>
    props.target ? (props.target.hostId ?? null) : previous,
  );
  const close = createMemo(() => props.onClose);
  let headerEl: HTMLDivElement | undefined;

  return (
    <ReadingDialog
      kind="visual"
      when={props.target}
      sheet={props.isMobile}
      byKeyboard={openedByKeyboard()}
      aria-label={props.target?.title || t("timeline.visual.title")}
      data-host-id={hostId() ?? ""}
      ref={setPanelEl}
      returnFocus={() => props.target?.returnFocus?.()}
      restoreFocus={props.restoreFocus}
      dragHandle={() => headerEl}
      onClose={() => close()()}
    >
      {(target) => (
        <Show when={`${target().hostId ?? ""}\0${target().path}`} keyed>
          {(_key) => (
            <>
              <ReadingHeader
                ref={ownedRef((el) => {
                  headerEl = el;
                  return () => {
                    if (headerEl === el) headerEl = undefined;
                  };
                })}
                title={target().title || t("timeline.visual.title")}
                leading={
                  <LayoutPanelTop
                    size={14}
                    strokeWidth={1.85}
                    class={styles.headerIcon ?? ""}
                    aria-hidden="true"
                  />
                }
                closeLabel={t("timeline.visual.close")}
                onClose={() => close()()}
              />
              <LazyBoundary
                title={t("timeline.visual.loadErrorTitle")}
                label={t("timeline.visual.loading")}
              >
                <VisualDialogView
                  target={target()}
                  panelEl={panelEl}
                  onClose={() => close()()}
                  onAddDraft={(text) =>
                    addVisualDraft({ text, threadId: target().threadId ?? null, fromDialog: true })
                  }
                />
              </LazyBoundary>
            </>
          )}
        </Show>
      )}
    </ReadingDialog>
  );
}
