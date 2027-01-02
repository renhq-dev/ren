import { createEffect, createMemo, createRenderEffect, onCleanup, Show } from "solid-js";
import { Portal } from "@solidjs/web";
import { dialogLayers, topPopover } from "../../lib/interaction/overlay";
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
    immediate: () => instant() || prefersReducedMotion(),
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
  let pressed: ReturnType<typeof top>;
  let pressedPopover: ReturnType<typeof topPopover>;
  createRenderEffect(top, () => {
    pressed = undefined;
    pressedPopover = undefined;
  });
  const scrimRef = ownedRef<HTMLDivElement>((el) => {
    const onPointerDown = (e: Event) => {
      const pop = topPopover();
      if (pop) {
        pressed = undefined;
        const mouse = e instanceof MouseEvent;
        pressedPopover =
          pop.absorbs && (!mouse || (e.button === 0 && !e.ctrlKey)) ? pop : undefined;
        return;
      }
      pressedPopover = undefined;
      pressed = top();
    };
    const onMouseDown = (e: MouseEvent) => {
      if (e.button === 0 && !e.ctrlKey && topPopover()?.absorbs) e.preventDefault();
    };
    const onPointerCancel = () => {
      pressed = undefined;
      pressedPopover = undefined;
    };
    const onClick = () => {
      const pop = pressedPopover;
      pressedPopover = undefined;
      if (pop) {
        pressed = undefined;
        if (pop === topPopover()) pop.onClose("dismiss", el);
        return;
      }
      const owner = pressed;
      pressed = undefined;
      if (owner && owner === top() && !owner.host()?.inert) owner.onClose("dismiss");
    };
    const onContextMenu = (e: MouseEvent) => {
      const pop = topPopover();
      if (!pop?.absorbs) return;
      e.preventDefault();
      pressed = undefined;
      pressedPopover = undefined;
      pop.onClose("dismiss", el);
    };
    el.addEventListener("pointerdown", onPointerDown);
    el.addEventListener("mousedown", onMouseDown);
    el.addEventListener("pointercancel", onPointerCancel);
    el.addEventListener("click", onClick);
    el.addEventListener("contextmenu", onContextMenu);
    return () => {
      pressed = undefined;
      pressedPopover = undefined;
      el.removeEventListener("pointerdown", onPointerDown);
      el.removeEventListener("mousedown", onMouseDown);
      el.removeEventListener("pointercancel", onPointerCancel);
      el.removeEventListener("click", onClick);
      el.removeEventListener("contextmenu", onContextMenu);
    };
  });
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
