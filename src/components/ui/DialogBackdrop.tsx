import { createEffect, createMemo, onCleanup, Show } from "solid-js";
import { Portal } from "@solidjs/web";
import { bindDialogScrim, dialogLayers } from "../../lib/interaction/overlay";
import { createEnterPhase, createPresence, SHEET_EXIT_MS } from "../../lib/motion/presence";
import { ownedRef } from "../../lib/ownedRef";
import { prefersReducedMotion } from "../../lib/platform/media";
import { registerSheetThemeColor } from "../../lib/platform/themeColor";
import styles from "./DialogBackdrop.module.css";

export function DialogBackdrop() {
  const top = createMemo(() => dialogLayers().at(-1));
  const presence = createPresence(() => Boolean(top()), SHEET_EXIT_MS);
  const sheet = createMemo<boolean>((prev = false) => top()?.backdrop?.sheet() ?? prev);
  const instant = createMemo<boolean>((prev = false) => {
    const layer = top();
    return layer ? layer.backdrop?.motion() === "none" : prev;
  });
  const entered = createEnterPhase({
    ...presence,
    immediate: () => instant() || !presence.animated() || prefersReducedMotion(),
  });
  const progress = createMemo<number>((prev = 1) => {
    if (!top()) return prev;
    return dialogLayers().length === 1 ? (top()?.backdrop?.progress() ?? 1) : 1;
  });
  const dragging = () => Boolean(top()) && progress() > 0 && progress() < 1;
  const theme = registerSheetThemeColor();
  createEffect(
    () => (presence.mounted() ? progress() : 0),
    (value) => {
      theme.setProgress(value);
    },
  );
  onCleanup(theme.dispose);
  const scrimRef = ownedRef<HTMLDivElement>(bindDialogScrim());
  return (
    <Portal>
      <Show when={presence.mounted()}>
        <div
          ref={scrimRef}
          class={styles.scrim}
          data-dialog-backdrop=""
          data-sheet={sheet() ? "true" : undefined}
          data-motion={instant() ? "none" : undefined}
          data-state={entered() && progress() > 0 ? "open" : "closed"}
          data-active={top() ? "true" : undefined}
          data-swiping={dragging() ? "true" : undefined}
          style={{ opacity: dragging() ? progress() : undefined }}
        />
      </Show>
    </Portal>
  );
}
