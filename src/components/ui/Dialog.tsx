import type { JSX } from "@solidjs/web";
import {
  createEffect,
  createMemo,
  createRenderEffect,
  createSignal,
  onCleanup,
  Show,
  omit,
  untrack,
  type Accessor,
} from "solid-js";
import { Portal } from "@solidjs/web";
import {
  bindDialog,
  createDragDismissal,
  createExitVariant,
  forwardKeyDown,
  resolveDialogExitMs,
  type DialogExitVariant,
} from "../../lib/interaction/dialog";
import { bindBottomSheetDrag, type BottomSheetDragOptions } from "../../lib/motion/gestures";
import { registerSheetThemeColor } from "../../lib/platform/themeColor";
import { hasAnyHover, prefersReducedMotion } from "../../lib/platform/media";
import { ownedRef } from "../../lib/ownedRef";
import { glassSheen, glassSheenRef } from "../../lib/motion/glassSheen";
import { cancelHoverGlidesWithin } from "../../lib/motion/hoverGlide";
import { createOpenSession } from "../../lib/interaction/openSession";
import {
  dialogLayers,
  focusTarget,
  hasPopover,
  tabbableIn,
  wrapFocus,
  type ModalOfflineMeta,
  type OverlayCloseReason,
} from "../../lib/interaction/overlay";
import {
  bindExitingFocus,
  canAnimate,
  createOverlayMotion,
  layeredSurfaceLayers,
  WAAPI_SAFETY_EXIT_MS,
} from "../../lib/interaction/overlayExit";
import { createEnterPhase, createPresence, SHEET_EXIT_MS } from "../../lib/motion/presence";
import { SPRING_OVERLAY_IN, SPRING_OVERLAY_OUT, SPRING_UI } from "../../lib/motion/spring";
import { dismissActiveTooltips } from "../../lib/interaction/tooltip";
import styles from "./Overlay.module.css";
import split from "./SplitDialog.module.css";

type DialogTone = "canvas" | "surface";

const TONE_CLASS: Record<DialogTone, string | undefined> = {
  canvas: styles.toneCanvas,
  surface: styles.toneSurface,
};

export interface OverlayProps<T> extends Omit<
  JSX.HTMLAttributes<HTMLDivElement>,
  "children" | "onClose" | "ref" | "style"
> {
  when: T | null | undefined | false;
  onClose: (reason: OverlayCloseReason) => void;
  returnFocus?: (() => HTMLElement | null | undefined) | undefined;
  byKeyboard?: boolean | undefined;
  motion?: "none" | undefined;
  children: (value: Accessor<T>) => JSX.Element;
}

export interface DialogProps<T>
  extends
    OverlayProps<T>,
    Pick<BottomSheetDragOptions, "dragHandle" | "canDismiss" | "requestDismiss"> {
  sheet: boolean;
  surface?: "opaque" | "glass" | "split" | undefined;
  tone?: DialogTone | undefined;
  "aria-label": string;
  restoreFocus?: boolean | undefined;
  initialFocus?: (() => HTMLElement | null | undefined) | undefined;
  exitMs?: number | undefined;
  promoteExit?: boolean | undefined;
  grabber?: boolean | undefined;
  expandForKeyboard?: boolean | undefined;
  tabStops?: (() => HTMLElement[]) | undefined;
  passKey?: ((e: KeyboardEvent) => boolean) | undefined;
  offline?: ModalOfflineMeta | undefined;
  onInteractiveChange?: ((interactive: boolean) => void) | undefined;
  ref?: ((el: HTMLDivElement) => void) | undefined;
  onPanelChange?: ((el: HTMLDivElement | undefined) => void) | undefined;
}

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
  createRenderEffect(top, () => {
    pressed = undefined;
  });
  return (
    <Portal>
      <Show when={presence.mounted()}>
        <div
          class={styles.scrim}
          data-dialog-backdrop=""
          data-sheet={sheet() ? "true" : undefined}
          data-motion={instant() ? "none" : undefined}
          data-state={entered() && progress() > 0 ? "open" : "closed"}
          data-active={top() ? "true" : undefined}
          data-swiping={dragging() ? "true" : undefined}
          style={{ opacity: dragging() ? progress() : undefined }}
          ref={(el) => {
            el.addEventListener("pointerdown", () => {
              pressed = hasPopover() ? undefined : top();
            });
          }}
          onPointerCancel={() => {
            pressed = undefined;
          }}
          onClick={() => {
            const owner = pressed;
            pressed = undefined;
            if (owner && owner === top() && !owner.host()?.inert) owner.onClose("dismiss");
          }}
        />
      </Show>
    </Portal>
  );
}

export function Dialog<T>(props: DialogProps<T>) {
  const rest = omit(
    props,
    "when",
    "sheet",
    "surface",
    "tone",
    "onClose",
    "returnFocus",
    "restoreFocus",
    "byKeyboard",
    "initialFocus",
    "exitMs",
    "promoteExit",
    "grabber",
    "motion",
    "expandForKeyboard",
    "dragHandle",
    "canDismiss",
    "requestDismiss",
    "tabStops",
    "passKey",
    "offline",
    "onInteractiveChange",
    "onKeyDown",
    "ref",
    "onPanelChange",
    "class",
    "children",
  );
  const session = createOpenSession<T>(() => props.when);
  const exitVariant = (): DialogExitVariant | undefined =>
    props.promoteExit ? "promote" : undefined;
  const [host, setHost] = createSignal<HTMLDivElement>();
  const [panel, setPanel] = createSignal<HTMLDivElement>();
  let grabberEl: HTMLDivElement | undefined;
  let dialogGlassEl: HTMLSpanElement | undefined;
  let dialogRimEl: HTMLSpanElement | undefined;
  let railGlassEl: HTMLSpanElement | undefined;
  let contentEl: HTMLDivElement | undefined;
  let windowRimEl: HTMLSpanElement | undefined;
  const modalMotion = createOverlayMotion();
  let hasEntered = false;
  let flushRestore: (() => void) | undefined;

  const usesWaapiExit = () =>
    canAnimate(untrack(panel)) &&
    !prefersReducedMotion() &&
    props.exitMs !== 0 &&
    untrack(() => props.motion) !== "none" &&
    !dismissal.hasLeft() &&
    hasEntered &&
    !(props.sheet && untrack(() => props.promoteExit));

  const dismissal = createDragDismissal(session.isOpen, () => close("dismiss"));
  const presence = createPresence(session.isOpen, () => {
    if (!hasEntered) return 0;
    const baseExit = resolveDialogExitMs({
      sheet: props.sheet,
      hasLeft: dismissal.hasLeft(),
      exitMs: props.exitMs,
      exitVariant: untrack(exitVariant),
      motion: untrack(() => props.motion),
    });
    return baseExit > 0 && usesWaapiExit() ? Math.max(baseExit, WAAPI_SAFETY_EXIT_MS) : baseExit;
  });
  const mounted = createMemo(presence.mounted);
  const activeExit = createExitVariant(presence.exiting, exitVariant);
  const exitAttr = () => (activeExit() === "promote" ? "promote" : undefined);
  const entered = createEnterPhase({
    mounted: presence.mounted,
    visible: presence.visible,
    immediate: () => props.motion === "none" || (!props.sheet && prefersReducedMotion()),
  });

  const canDismiss = () => props.canDismiss?.() ?? true;
  const [progress, setProgress] = createSignal<number>((prev = 1) => (session.isOpen() ? 1 : prev));
  const close = bindDialog({
    backdrop: { sheet: () => props.sheet, motion: () => props.motion, progress },
    isOpen: session.isOpen,
    host,
    panel,
    returnFocus: () => props.returnFocus?.(),
    restoreFocus: () => props.restoreFocus !== false,
    openedByKeyboard: () => Boolean(props.byKeyboard),
    initialFocus: () => props.initialFocus?.(),
    focusReady: () => !props.sheet || props.byKeyboard || entered(),
    tabStops: () => props.tabStops?.(),
    passKey: (e) => props.passKey?.(e) ?? false,
    offline: {
      hostId: () => props.offline?.hostId?.() ?? null,
      notice: () => props.offline?.notice?.(),
      hasOwnOfflinePane: () => props.offline?.hasOwnOfflinePane?.() ?? false,
      suppressesHostNotice: () => props.offline?.suppressesHostNotice?.() ?? false,
      suppressesQuietConnection: () => props.offline?.suppressesQuietConnection?.() ?? false,
      hostsReturnFocus: () => props.offline?.hostsReturnFocus?.(),
    },
    deferRestoreMs: () => (usesWaapiExit() ? WAAPI_SAFETY_EXIT_MS : 0),
    registerFlushRestore: (flush) => {
      flushRestore = flush;
    },
    onClose: (reason) => {
      if (canDismiss()) props.onClose(reason);
      dismissal.cancel();
    },
  });
  const stacked = createMemo<boolean>((prev = false) => {
    const index = dialogLayers().findIndex((layer) => layer.host === host);
    return index < 0 ? prev : index > 0;
  });
  createEffect(
    session.isOpen,
    (open) => {
      if (open) return;
      const hostEl = untrack(host);
      if (hostEl) cancelHoverGlidesWithin(hostEl);
      dismissActiveTooltips();
    },
    { defer: true },
  );

  createEffect(
    dismissal.isActive,
    (active) => {
      const panelEl = untrack(panel);
      if (active) {
        if (contentEl?.contains(document.activeElement)) panelEl?.focus({ preventScroll: true });
        return;
      }
      if (!untrack(session.isOpen) || panelEl?.contains(document.activeElement)) return;
      panelEl?.focus({ preventScroll: true });
    },
    { defer: true },
  );

  const state = () => (entered() && !dismissal.isActive() ? "open" : "closed");
  createEffect(
    () => (mounted() ? state() : null),
    (phase) => {
      if (!phase) hasEntered = false;
      else if (phase === "open") hasEntered = true;
    },
  );
  const surface = () => (props.sheet ? "opaque" : (props.surface ?? "opaque"));
  const isGlass = () => surface() === "glass";
  const isSplit = () => surface() === "split";
  const isOpaqueModal = () => !props.sheet && surface() === "opaque";

  createEffect(
    () => (presence.exiting() ? host() : undefined),
    (hostEl) => {
      if (!hostEl) return undefined;
      return bindExitingFocus(hostEl, (e, inExiting) => {
        flushRestore?.();
        const stops = tabbableIn(document.body).filter(
          (el) => !inExiting(el) && !el.closest('[data-dialog-host][aria-hidden="true"]'),
        );
        const active = focusTarget(document.activeElement);
        if (stops.length === 0) {
          if (inExiting(active)) {
            e.preventDefault();
            active?.blur();
          }
          return;
        }
        const first = stops[0];
        const last = stops.at(-1);
        if (!first || !last) return;
        if (
          !active ||
          active === document.body ||
          inExiting(active) ||
          active === (e.shiftKey ? first : last)
        ) {
          e.preventDefault();
          (e.shiftKey ? last : first).focus({ preventScroll: true });
        }
      });
    },
  );

  let sheetDrag: ReturnType<typeof bindBottomSheetDrag> | undefined;
  createEffect(
    () => (mounted() && props.sheet ? { sheetEl: panel(), dragHandle: props.dragHandle } : null),
    (current) => {
      if (!current?.sheetEl) return undefined;
      const { sheetEl, dragHandle } = current;
      sheetDrag = bindBottomSheetDrag({
        sheetEl,
        isOpen: () => state() === "open",
        canReopen: () => session.isOpen(),
        onDismiss: (durationMs) => {
          if (untrack(session.isOpen)) dismissal.start(durationMs);
        },
        onRest: (open) => {
          setProgress(open ? 1 : 0);
          if (open || untrack(session.isOpen)) return;
          presence.finishExit();
          flushRestore?.();
        },
        onScrimProgress: setProgress,
        canDismiss,
        requestDismiss: () => props.requestDismiss?.() ?? true,
        isDismissing: dismissal.isActive,
        isExiting: () => presence.exiting(),
        suppressExitGlide: () => sheetEl.dataset.exit === "promote",
        onCatch: () => {
          dismissal.cancel();
          if (!untrack(session.isOpen)) presence.pauseExit();
        },
        dragHandle,
        grabber: () => grabberEl,
      });
      return () => {
        sheetDrag?.dispose();
        sheetDrag = undefined;
      };
    },
  );
  createEffect(
    () => state() === "open",
    (open) => sheetDrag?.syncOpen(open),
  );

  createEffect(
    () => {
      const isMounted = mounted();
      const open = state() === "open";
      const panelEl = panel();
      const exitKind = activeExit();
      const promote = exitKind === "promote";
      return {
        isMounted,
        open,
        panelEl,
        promote,
        sheet: props.sheet,
        reduced: prefersReducedMotion() || props.exitMs === 0 || props.motion === "none",
        glass: isGlass(),
        opaque: isOpaqueModal(),
      };
    },
    ({ isMounted, open, panelEl, promote, sheet, reduced, glass, opaque }) => {
      modalMotion.sync({
        mounted: isMounted,
        open,
        panelEl,
        ready: !sheet,
        reduced,
        exiting: untrack(presence.exiting),
        hasEntered,
        preset: promote ? SPRING_UI : open ? SPRING_OVERLAY_IN : SPRING_OVERLAY_OUT,
        launch: !promote,
        isSessionOpen: () => untrack(session.isOpen),
        onExitRest: () => {
          presence.finishExit();
          flushRestore?.();
        },
        buildLayers: (el) => {
          const panelPose = ([p = 0]: readonly number[]): Keyframe => {
            if (promote) {
              const scale = 1 + (1 - p) * 0.045;
              return { transform: `translate3d(0, 0, 0) scale(${scale.toFixed(4)})` };
            }
            const ty = (1 - p) * 6;
            const scale = 0.98 + p * 0.02;
            return {
              transform: `translate3d(0, ${ty.toFixed(2)}px, 0) scale(${scale.toFixed(4)})`,
            };
          };
          if (opaque) {
            return {
              els: [el],
              layers: [{ el, pose: ([p = 0]) => ({ ...panelPose([p]), opacity: p.toFixed(4) }) }],
            };
          }
          return layeredSurfaceLayers({
            panelEl: el,
            panelPose,
            opacityEls: glass
              ? [dialogGlassEl, contentEl, hasAnyHover() ? dialogRimEl : undefined]
              : [railGlassEl, contentEl, windowRimEl],
          });
        },
      });
    },
  );

  onCleanup(modalMotion.stop);

  const onKeyDown = forwardKeyDown(() => props.onKeyDown, dismissal.isActive);
  const focusEdge = (from: "start" | "end") => (
    <span
      class={styles.focusEdge}
      data-focus-edge={from}
      tabindex={session.isOpen() ? 0 : -1}
      onFocus={() => {
        if (!session.isOpen()) return;
        const panelEl = untrack(panel);
        if (panelEl) wrapFocus(panelEl, from);
      }}
    />
  );
  const surfaceClass = () => {
    if (isGlass()) return `${styles.panelLayered} ${styles.panelGlass}`;
    return isSplit()
      ? `${styles.panelLayered} ${split.window}`
      : props.tone
        ? (TONE_CLASS[props.tone] ?? "")
        : "";
  };
  const sheetClass = () =>
    `${styles.sheet} ${props.expandForKeyboard ? styles.expandForKeyboard : ""}`;
  const sheetCatchable = () =>
    dismissal.isActive() ||
    (props.sheet &&
      presence.exiting() &&
      activeExit() !== "promote" &&
      props.motion !== "none" &&
      !prefersReducedMotion());
  const interactive = createMemo(() => session.isOpen() && !sheetCatchable());
  createEffect(
    () => [props.onInteractiveChange, interactive()] as const,
    ([change, active]) => {
      change?.(active);
    },
  );

  return (
    <Show when={presence.mounted()}>
      <Portal>
        <div
          ref={ownedRef<HTMLDivElement>((el) => {
            setHost(el);
            return () => setHost(undefined);
          })}
          class={`${styles.host} ${props.sheet ? styles.hostSheet : ""}`}
          data-state={state()}
          data-exit={exitAttr()}
          data-motion={props.motion}
          data-stacked={stacked() ? "true" : undefined}
          data-dialog-host=""
          aria-hidden={!session.isOpen() ? "true" : undefined}
        >
          <div
            {...rest}
            onKeyDown={onKeyDown}
            ref={[
              ownedRef<HTMLDivElement>((el) => {
                const notify = props.onPanelChange;
                setPanel(el);
                notify?.(el);
                return () => {
                  setPanel(undefined);
                  notify?.(undefined);
                };
              }),
              props.ref,
            ]}
            class={[
              styles.panel,
              props.sheet ? sheetClass() : styles.modal,
              surfaceClass(),
              props.class,
            ]}
            data-state={state()}
            data-exit={exitAttr()}
            data-exiting={presence.exiting() ? "true" : undefined}
            data-motion={props.motion}
            data-catchable={sheetCatchable() ? "true" : undefined}
            tabindex={-1}
            role="dialog"
            aria-modal="true"
          >
            <Show when={isGlass()}>
              <span
                ref={ownedRef<HTMLSpanElement>((el) => {
                  dialogGlassEl = el;
                  return () => {
                    if (dialogGlassEl === el) dialogGlassEl = undefined;
                  };
                })}
                class={styles.dialogGlass}
                aria-hidden="true"
              />
            </Show>
            <Show when={isSplit()}>
              <span class={split.railGlassClip} aria-hidden="true">
                <span
                  ref={ownedRef<HTMLSpanElement>((el) => {
                    railGlassEl = el;
                    return () => {
                      if (railGlassEl === el) railGlassEl = undefined;
                    };
                  })}
                  class={split.railGlass}
                />
              </span>
            </Show>
            {focusEdge("start")}
            <div class={styles.panelBody} data-sheet-body={props.sheet ? "" : undefined}>
              <Show when={props.sheet && props.grabber !== false}>
                <div
                  ref={(el) => {
                    grabberEl = el;
                  }}
                  class={styles.grabber}
                  aria-hidden="true"
                />
              </Show>
              <div
                ref={ownedRef<HTMLDivElement>((el) => {
                  contentEl = el;
                  return () => {
                    if (contentEl === el) contentEl = undefined;
                  };
                })}
                class={`${styles.content} ${surface() === "opaque" ? "" : styles.contentLayered}`}
                aria-hidden={sheetCatchable() ? "true" : undefined}
              >
                <Show when={session.id()} keyed>
                  {(_session) => props.children(session.value)}
                </Show>
              </div>
            </div>
            {focusEdge("end")}
            <Show when={isGlass()}>
              <span
                ref={ownedRef<HTMLSpanElement>((el) => {
                  dialogRimEl = el;
                  const stop = glassSheen(el, { spot: true });
                  return () => {
                    stop();
                    if (dialogRimEl === el) dialogRimEl = undefined;
                  };
                })}
                class={styles.dialogRim}
                aria-hidden="true"
              />
            </Show>
            <Show when={isSplit()}>
              <span
                ref={ownedRef<HTMLSpanElement>((el) => {
                  windowRimEl = el;
                  const stop = glassSheen(el, { perimeter: true, spot: true });
                  return () => {
                    stop();
                    if (windowRimEl === el) windowRimEl = undefined;
                  };
                })}
                class={split.windowRim}
                aria-hidden="true"
              />
            </Show>
            <Show when={isOpaqueModal()}>
              <span
                ref={glassSheenRef({ perimeter: true, spot: true })}
                class={styles.modalGlint}
                aria-hidden="true"
              />
            </Show>
          </div>
        </div>
      </Portal>
    </Show>
  );
}
