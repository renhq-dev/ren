import { ownedRef } from "../../lib/ownedRef";
import { createMemo, createSignal, lazy, Show } from "solid-js";
import LayoutPanelTop from "@lucide/solid/icons/layout-panel-top";
import Play from "@lucide/solid/icons/play";
import { asHostId } from "../../lib/daemon/hostRef";
import { t } from "../../lib/i18n/runtime";
import { createKeyedSignal } from "../../lib/interaction/reactive";
import { addVisualDraft, type VisualDialogTarget } from "../../lib/visuals/visualInteract";
import { visualDocs } from "../../lib/visuals/visualStore";
import { HostTag } from "../shared/EntityTags";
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
  const targetKey = createMemo(() =>
    props.target ? `${props.target.hostId ?? ""}\0${props.target.path}` : "",
  );
  const [detectedInteractive, setDetectedInteractive] = createKeyedSignal<boolean | null, string>(
    targetKey,
    () => null,
  );
  const isInteractive = (target: VisualDialogTarget) => {
    const detected = detectedInteractive();
    if (detected !== null) return detected;
    if (target.interactive !== undefined) return target.interactive;
    const peeked = visualDocs.peek(target.path, target.hostId).doc;
    return Boolean(peeked && !peeked.visual);
  };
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
                  <Show
                    when={isInteractive(target())}
                    fallback={
                      <LayoutPanelTop
                        size={14}
                        strokeWidth={1.85}
                        class={styles.headerIcon ?? ""}
                        aria-hidden="true"
                      />
                    }
                  >
                    <Play
                      size={14}
                      strokeWidth={1.85}
                      class={styles.headerIcon ?? ""}
                      aria-hidden="true"
                    />
                  </Show>
                }
                meta={
                  <Show when={target().hostId}>
                    {(id) => (
                      <HostTag
                        size={props.isMobile ? "compact" : "default"}
                        hostId={asHostId(id())}
                      />
                    )}
                  </Show>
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
                  onInteractiveChange={setDetectedInteractive}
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
