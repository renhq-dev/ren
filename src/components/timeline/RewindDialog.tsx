import { createMemo, createSignal, createUniqueId, For, Show, untrack } from "solid-js";
import TriangleExclamationPoint from "@lucide/solid/icons/triangle-exclamation-point";
import { createDelayedPending } from "../../lib/pending";
import { t } from "../../lib/i18n/runtime";
import { haptic } from "../../lib/platform/platform";
import { hoverGlideRef } from "../../lib/motion/hoverGlide";
import { scrollFadeRef, SCROLL_FADE_SM } from "../../lib/motion/scrollFade";
import {
  emptyMessageLabel,
  formatThreadActionError,
  rewindRevertsFiles,
  type RewindMode,
} from "../../lib/threads/threadActions";
import type { UserItem } from "../../lib/timeline/timeline";
import { Button } from "../ui/Button";
import { Callout } from "../ui/Callout";
import { ChoiceRow } from "../ui/ChoiceRow";
import { Dialog } from "../ui/Dialog";
import { DialogFooter } from "../ui/DialogFooter";
import { DialogHeader } from "../ui/DialogHeader";
import { ErrorBanner } from "../ui/Notice";
import styles from "./RewindDialog.module.css";

export interface RewindTarget {
  threadId: string;
  messageId: string;
  item: UserItem;
  preview: string;
  modes: readonly RewindMode[];
  byKeyboard?: boolean;
}

interface RewindDialogProps {
  target: RewindTarget | null;
  sheet: boolean;
  byKeyboard?: boolean | undefined;
  blocked: string | null;
  onRewind: (target: RewindTarget, mode: RewindMode) => Promise<void>;
  onClose: () => void;
}

const MODE_COPY_KEYS = {
  conversation: {
    label: "timeline.rewind.threadOnlyLabel",
    description: "timeline.rewind.threadOnlyDesc",
    confirm: "timeline.rewind.confirmThread",
  },
  files: {
    label: "timeline.rewind.filesOnlyLabel",
    description: "timeline.rewind.filesOnlyDesc",
    confirm: "timeline.rewind.confirmFiles",
  },
  both: {
    label: "timeline.rewind.bothLabel",
    description: "timeline.rewind.bothDesc",
    confirm: "timeline.rewind.confirmBoth",
  },
} as const satisfies Record<RewindMode, { label: string; description: string; confirm: string }>;

interface RewindPanelProps extends Pick<RewindDialogProps, "blocked" | "onClose"> {
  target: RewindTarget;
  initialMode: RewindMode;
  running: boolean;
  cancelRef: (el: HTMLButtonElement) => void;
  onConfirm: (mode: RewindMode) => Promise<void>;
}

function RewindPanel(props: RewindPanelProps) {
  const radioName = createUniqueId();
  const [mode, setMode] = createSignal<RewindMode>(untrack(() => props.initialMode));
  const [error, setError] = createSignal<string | null>(null);
  const preview = () => props.target.preview.trim() || emptyMessageLabel();
  const blocked = () => (props.running ? null : props.blocked);
  const runningSlow = createDelayedPending(() => props.running);

  const confirm = async () => {
    haptic("confirm");
    setError(null);
    try {
      await props.onConfirm(mode());
    } catch (err) {
      setError(formatThreadActionError("rewind", err));
    }
  };

  return (
    <>
      <DialogHeader
        title={t("timeline.rewind.title")}
        closeLabel={t("timeline.rewind.closeLabel")}
        closeDisabled={props.running}
        onClose={() => props.onClose()}
      />

      <div class={styles.bodyFrame}>
        <div
          ref={scrollFadeRef({ focusLabel: () => t("timeline.rewind.detailsLabel") })}
          class={styles.body}
        >
          <div
            ref={scrollFadeRef({ size: SCROLL_FADE_SM })}
            class={styles.preview}
            tabindex={0}
            role="region"
            aria-label={t("timeline.rewind.messageLabel")}
            data-selectable="true"
          >
            {preview()}
          </div>

          <Show
            when={props.target.modes.length > 1}
            fallback={
              <div class={styles.scope}>
                <span class={styles.scopeLabel}>{t(MODE_COPY_KEYS[mode()].label)}</span>
                <span class={styles.scopeDescription}>{t(MODE_COPY_KEYS[mode()].description)}</span>
              </div>
            }
          >
            <div
              ref={hoverGlideRef({
                rows: "label:not(:has(:disabled))",
                isSelected: (row) => Boolean(row.querySelector("input:checked")),
              })}
              role="radiogroup"
              aria-label={t("timeline.rewind.whatToRewind")}
              class={styles.options}
            >
              <For keyed={(mode) => mode} each={props.target.modes}>
                {(option) => (
                  <ChoiceRow
                    type="radio"
                    card
                    name={radioName}
                    checked={mode() === option()}
                    disabled={props.running}
                    label={t(MODE_COPY_KEYS[option()].label)}
                    description={t(MODE_COPY_KEYS[option()].description)}
                    onChange={() => {
                      setMode(option());
                      setError(null);
                    }}
                  />
                )}
              </For>
            </div>
          </Show>

          <Show when={rewindRevertsFiles(mode())}>
            <Callout
              variant="filled"
              tone="danger"
              role="note"
              class={styles.banner}
              icon={<TriangleExclamationPoint size={13} strokeWidth={1.85} aria-hidden="true" />}
            >
              {t("timeline.rewind.warning")}
            </Callout>
          </Show>
          <ErrorBanner class={styles.error} message={error()} onDismiss={() => setError(null)} />
        </div>
      </div>

      <DialogFooter status={blocked() ?? undefined}>
        <Button
          ref={(el) => props.cancelRef(el)}
          variant="ghost"
          size="sm"
          disabled={props.running}
          onClick={() => props.onClose()}
        >
          {t("common.actions.cancel")}
        </Button>
        <Button
          variant="primary"
          tone={rewindRevertsFiles(mode()) ? "danger" : undefined}
          size="sm"
          disabled={props.running || Boolean(blocked())}
          pending={runningSlow()}
          aria-busy={props.running ? "true" : undefined}
          onClick={() => void confirm()}
        >
          {t(MODE_COPY_KEYS[mode()].confirm)}
        </Button>
      </DialogFooter>
    </>
  );
}

export function RewindDialog(props: RewindDialogProps) {
  const [running, setRunning] = createSignal<RewindTarget | null>(null);
  let cancelEl: HTMLButtonElement | undefined;
  const isRunning = () => running() !== null && running() === props.target;

  const rewind = async (target: RewindTarget, mode: RewindMode) => {
    setRunning(target);
    try {
      await props.onRewind(target, mode);
      if (props.target === target) props.onClose();
    } finally {
      setRunning((current) => (current === target ? null : current));
    }
  };

  const close = () => {
    if (!isRunning()) props.onClose();
  };

  const openedByKeyboard = createMemo<boolean>((prev = false) =>
    props.target ? Boolean(props.byKeyboard ?? props.target.byKeyboard) : prev,
  );

  const activeTarget = createMemo(() => {
    const target = props.target;
    const initialMode = target?.modes[0];
    return target && initialMode ? { target, initialMode } : null;
  });

  return (
    <Dialog
      when={activeTarget()}
      sheet={props.sheet}
      byKeyboard={openedByKeyboard()}
      motion={openedByKeyboard() ? "none" : undefined}
      class={styles.panel}
      aria-label={t("timeline.rewind.title")}
      initialFocus={() => cancelEl}
      canDismiss={() => !isRunning()}
      onClose={close}
    >
      {(entry) => (
        <RewindPanel
          target={entry().target}
          initialMode={entry().initialMode}
          blocked={props.blocked}
          running={isRunning()}
          cancelRef={(el) => {
            cancelEl = el;
          }}
          onConfirm={(mode) => rewind(entry().target, mode)}
          onClose={close}
        />
      )}
    </Dialog>
  );
}
