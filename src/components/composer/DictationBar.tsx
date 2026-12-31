import { createEffect, createMemo, For, Show, untrack } from "solid-js";
import Check from "@lucide/solid/icons/check";
import X from "@lucide/solid/icons/x";
import {
  blockRepeatedEnter,
  ignoreHeldKey,
  isKeyboardActivation,
} from "../../lib/interaction/inputGuards";
import { formatDictationTime, type DictationPhase } from "../../lib/voice/dictation";
import { t } from "../../lib/i18n/runtime";
import { createDelayedPending } from "../../lib/pending";
import { createEnterPhase, createPresenceValue } from "../../lib/motion/presence";
import { ownedRef } from "../../lib/ownedRef";
import { Button } from "../ui/Button";
import { StatusDot } from "../ui/StatusDot";
import { DictationStatus } from "./DictationStatus";
import styles from "./DictationBar.module.css";

export interface DictationView {
  phase: Exclude<DictationPhase, "idle">;
  live: boolean;
  listening: boolean;
  seconds: number;
  waveform: readonly number[];
}

interface DictationBarProps {
  view: DictationView | null;
  sessionKey: string | null;
  shouldFocusFinish: () => boolean;
  barRef?: (el: HTMLElement | undefined) => void;
  onDiscard: () => void;
  onFinish: (viaKeyboard?: boolean) => void;
}

const BAR_REST = 0.1;
const DICTATION_EXIT_MS = 220;

export function DictationBar(props: DictationBarProps) {
  let finishEl: HTMLButtonElement | undefined;
  const onDiscard = createMemo(() => props.onDiscard);
  const onFinish = createMemo(() => props.onFinish);
  const barRef = createMemo(() => props.barRef);
  const presence = createPresenceValue(
    () => props.view,
    DICTATION_EXIT_MS,
    () => props.sessionKey,
  );
  const entered = createEnterPhase({
    mounted: () => presence.value() !== null,
    visible: presence.visible,
    immediate: () => !presence.animated(),
  });
  const isTranscribing = () => presence.value()?.phase === "transcribing";
  const statusInBar = createMemo(() => {
    const view = presence.value();
    return view && !view.live && !view.listening;
  });
  const isRecording = createMemo(() => presence.value()?.phase === "recording");
  const transcribeSlow = createDelayedPending(
    () => props.view?.phase === "transcribing" && !props.view.live,
  );
  const showSpinner = createMemo<boolean>((shown = false) =>
    props.view ? transcribeSlow() : shown,
  );

  const focusable = createMemo(
    () => props.view?.phase === "starting" || props.view?.phase === "recording",
  );
  const mounted = createMemo(() => presence.value() !== null);

  createEffect(
    () => focusable() && mounted(),
    (ready) => {
      if (!ready || !untrack(() => props.shouldFocusFinish())) return;
      finishEl?.focus({ preventScroll: true });
    },
  );

  return (
    <Show when={presence.value()}>
      {(view) => (
        <div
          ref={ownedRef((el) => {
            barRef()?.(el);
            return () => barRef()?.(undefined);
          })}
          class={styles.row}
          data-state={entered() ? "open" : "closed"}
          data-enter={presence.animated() ? "true" : undefined}
          data-phase={view().phase}
          inert={presence.exiting()}
          role="group"
          aria-label={t("composer.dictation.groupLabel")}
        >
          <Button
            variant="ghost"
            size="lg"
            icon
            class={styles.discard}
            onKeyDown={(e) => {
              blockRepeatedEnter(e);
            }}
            onClick={(e) => {
              if (isKeyboardActivation(e)) ignoreHeldKey("Enter");
              onDiscard()();
            }}
            aria-label={t("composer.dictation.discardLabel")}
            data-tooltip={t("composer.dictation.discard")}
          >
            <X size={18} strokeWidth={2} />
          </Button>
          <StatusDot tone="danger" pulse={isRecording()} class={styles.dot} />
          <span class={styles.meter}>
            <Show when={statusInBar()}>
              <DictationStatus transcribing={isTranscribing()} />
            </Show>
            <span class={styles.wave} aria-hidden="true">
              <For keyed={false} each={view().waveform}>
                {(level) => (
                  <i style={{ "--bar": (BAR_REST + level() * (1 - BAR_REST)).toFixed(3) }} />
                )}
              </For>
            </span>
            <span
              class={styles.time}
              role="timer"
              aria-label={t("composer.dictation.recordingTime")}
              aria-hidden={isTranscribing() ? "true" : undefined}
            >
              {formatDictationTime(view().seconds)}
            </span>
          </span>
          <Button
            ref={(el) => {
              finishEl = el;
            }}
            variant="primary"
            size="lg"
            icon
            pending={showSpinner()}
            disabled={isTranscribing()}
            aria-busy={isTranscribing() ? "true" : undefined}
            onKeyDown={(e) => {
              blockRepeatedEnter(e);
            }}
            onClick={(e) => onFinish()(isKeyboardActivation(e))}
            aria-label={t("composer.dictation.finish")}
            data-tooltip={t("composer.dictation.finish")}
          >
            <Check size={18} strokeWidth={2} />
          </Button>
        </div>
      )}
    </Show>
  );
}
