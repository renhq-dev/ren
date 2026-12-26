import {
  createEffect,
  createMemo,
  createRenderEffect,
  createSignal,
  on,
  onCleanup,
  Show,
  splitProps,
  untrack,
  type Accessor,
  type JSX,
} from "solid-js";
import { Portal } from "solid-js/web";
import {
  bindDialog,
  createDragDismissal,
  createExitVariant,
  forwardKeyDown,
  resolveDialogExitMs,
  type DialogExitVariant,
} from "../../lib/interaction/dialog";
import { registerDialogBackdrop } from "../../lib/interaction/dialogBackdrop";
import { bindBottomSheetDrag, type BottomSheetDragHandle } from "../../lib/motion/gestures";
import { prefersReducedMotion } from "../../lib/platform/media";
import { glassSheen } from "../../lib/motion/glassSheen";
import { cancelHoverGlidesWithin } from "../../lib/motion/hoverGlide";
import { createOpenSession } from "../../lib/interaction/openSession";
import {
  hasPopover,
  tabbableIn,
  wrapFocus,
  type OverlayCloseReason,
} from "../../lib/interaction/overlay";
import {
  bindExitingFocus,
  canAnimate,
  setGliding,
  WAAPI_SAFETY_EXIT_MS,
} from "../../lib/interaction/overlayExit";
import { createEnterPhase, createPresenceController } from "../../lib/motion/presence";
import {
  createSpringSlot,
  playOverlaySpring,
  SPRING_OVERLAY_IN,
  SPRING_OVERLAY_OUT,
  SPRING_UI,
  type SpringLayer,
} from "../../lib/motion/spring";
import { dismissActiveTooltips } from "../../lib/interaction/tooltip";
import styles from "./Overlay.module.css";
import split from "./SplitDialog.module.css";

type DialogTone = "canvas" | "surface";

const TONE_CLASS: Record<DialogTone, string | undefined> = {
  canvas: styles.toneCanvas,
  surface: styles.toneSurface,
};

export interface DialogProps<T> extends Omit<
  JSX.HTMLAttributes<HTMLDivElement>,
  "children" | "onClose" | "ref" | "style"
> {
  when: T | null | undefined | false;
  sheet: boolean;
  surface?: "opaque" | "glass" | "split" | undefined;
  tone?: DialogTone | undefined;
  "aria-label": string;
  onClose: (reason: OverlayCloseReason) => void;
  returnFocus?: (() => HTMLElement | null | undefined) | undefined;
  restoreFocus?: boolean | undefined;
  byKeyboard?: boolean | undefined;
  initialFocus?: (() => HTMLElement | null | undefined) | undefined;
  exitMs?: number | undefined;
  promoteExit?: boolean | undefined;
  grabber?: boolean | undefined;
  motion?: "none" | undefined;
  expandForKeyboard?: boolean | undefined;
  dragHandle?: (() => HTMLElement | null | undefined) | undefined;
  canDismiss?: (() => boolean) | undefined;
  requestDismiss?: (() => boolean) | undefined;
  passKey?: ((e: KeyboardEvent) => boolean) | undefined;
  onInteractiveChange?: ((interactive: boolean) => void) | undefined;
  ref?: ((el: HTMLDivElement) => void) | undefined;
  children: (value: Accessor<T>) => JSX.Element;
}

export function Dialog<T>(props: DialogProps<T>) {
  const [local, rest] = splitProps(props, [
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
    "passKey",
    "onInteractiveChange",
    "onKeyDown",
    "ref",
    "class",
    "children",
  ]);
  const session = createOpenSession<T>(() => local.when);
  const presence = createPresenceController(untrack(session.isOpen));
  onCleanup(presence.dispose);
  const mounted = createMemo(presence.mounted);
  const exitVariant = (): DialogExitVariant | undefined =>
    local.promoteExit ? "promote" : undefined;
  const activeExit = createExitVariant(presence.exiting, exitVariant);
  const exitAttr = () => (activeExit() === "promote" ? "promote" : undefined);
  const [host, setHost] = createSignal<HTMLDivElement>();
  const [scrim, setScrim] = createSignal<HTMLDivElement>();
  const [panel, setPanel] = createSignal<HTMLDivElement>();
  let scrimPointerDown = false;
  let grabberEl: HTMLDivElement | undefined;
  let dialogGlassEl: HTMLSpanElement | undefined;
  let dialogRimEl: HTMLSpanElement | undefined;
  let railGlassEl: HTMLSpanElement | undefined;
  let contentEl: HTMLDivElement | undefined;
  let windowRimEl: HTMLSpanElement | undefined;
  const modalMotion = createSpringSlot();
  let modalGlidingEls: (HTMLElement | undefined)[] = [];
  let hasEntered = false;
  let lastModalTarget: number | null = null;
  let flushRestore: (() => void) | undefined;
  let sheetDragControl: BottomSheetDragHandle | null = null;

  const releaseGliding = () => {
    setGliding(modalGlidingEls, false);
    modalGlidingEls = [];
  };

  const stopModalMotion = () => {
    modalMotion.stop();
    releaseGliding();
    lastModalTarget = null;
  };

  const usesWaapiExit = () =>
    canAnimate(untrack(panel)) &&
    !prefersReducedMotion() &&
    local.exitMs !== 0 &&
    untrack(() => local.motion) !== "none" &&
    !dismissal.hasLeft() &&
    hasEntered &&
    !(local.sheet && untrack(() => local.promoteExit));

  createEffect(() => {
    const open = session.isOpen();
    if (!open && untrack(presence.mounted)) {
      const hostEl = untrack(host);
      if (hostEl) cancelHoverGlidesWithin(hostEl);
      dismissActiveTooltips();
    }
    const baseExit = resolveDialogExitMs({
      sheet: local.sheet,
      hasLeft: dismissal.hasLeft(),
      exitMs: local.exitMs,
      exitVariant: untrack(exitVariant),
      motion: untrack(() => local.motion),
    });
    const budget = !hasEntered
      ? 0
      : baseExit > 0 && usesWaapiExit()
        ? Math.max(baseExit, WAAPI_SAFETY_EXIT_MS)
        : baseExit;
    presence.setOpen(open, budget);
  });

  const canDismiss = () => local.canDismiss?.() ?? true;
  const close = bindDialog({
    isOpen: session.isOpen,
    host,
    panel,
    returnFocus: () => local.returnFocus?.(),
    restoreFocus: () => local.restoreFocus !== false,
    openedByKeyboard: () => Boolean(local.byKeyboard),
    initialFocus: () => local.initialFocus?.(),
    passKey: (e) => local.passKey?.(e) ?? false,
    deferRestoreMs: () => (usesWaapiExit() ? WAAPI_SAFETY_EXIT_MS : 0),
    registerFlushRestore: (flush) => {
      flushRestore = flush;
    },
    onClose: (reason) => {
      if (canDismiss()) local.onClose(reason);
      dismissal.cancel();
    },
  });
  const dismissal = createDragDismissal(session.isOpen, () => close("dismiss"));
  const backdrop = registerDialogBackdrop({
    classes: {
      scrim: styles.scrim ?? "",
      backdrop: styles.backdrop ?? "",
      backdropSheet: styles.backdropSheet ?? "",
    },
    sheet: () => local.sheet,
    motion: () => local.motion,
    onDismiss: () => close("dismiss"),
    canDismissOnScrim: () => session.isOpen() && !untrack(host)?.inert,
    onRevokeSheetScrim: () => sheetDragControl?.detachScrim() ?? null,
    onLockstepExitRest: () => {
      stopModalMotion();
      if (!untrack(session.isOpen)) {
        presence.finishExit();
        flushRestore?.();
      }
    },
  });
  onCleanup(backdrop.dispose);
  createRenderEffect(() => {
    backdrop.syncOpen(session.isOpen());
  });
  const isStacked = createMemo(() => backdrop.role() === "stacked");
  const entered = createEnterPhase({
    mounted: presence.mounted,
    visible: presence.visible,
    immediate: () => local.motion === "none" || (!local.sheet && prefersReducedMotion()),
  });

  createEffect(
    on(
      dismissal.isActive,
      (active) => {
        const panelEl = panel();
        if (active || !session.isOpen() || panelEl?.contains(document.activeElement)) return;
        panelEl?.focus({ preventScroll: true });
      },
      { defer: true },
    ),
  );

  const state = () => (entered() && !dismissal.isActive() ? "open" : "closed");
  createEffect(() => {
    if (!presence.mounted()) hasEntered = false;
    else if (state() === "open") hasEntered = true;
  });
  const surface = () => (local.sheet ? "opaque" : (local.surface ?? "opaque"));
  const isGlass = () => surface() === "glass";
  const isSplit = () => surface() === "split";
  const isOpaqueModal = () => !local.sheet && surface() === "opaque";

  createEffect(() => {
    if (!presence.exiting()) return;
    const hostEl = host();
    if (!hostEl) return;
    bindExitingFocus(hostEl, (e, inExiting) => {
      flushRestore?.();
      const stops = tabbableIn(document.body).filter(
        (el) => !inExiting(el) && !el.closest('[data-dialog-host][aria-hidden="true"]'),
      );
      const active = document.activeElement as HTMLElement | null;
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
  });

  createEffect(() => {
    backdrop.syncState({
      isOpen: session.isOpen(),
      mounted: mounted(),
      visualOpen: state() === "open",
      dismissing: dismissal.isActive(),
      hasLeft: dismissal.hasLeft(),
      sheet: local.sheet,
      motion: local.motion,
      exitMs: local.exitMs,
      exitVariant: activeExit() ?? exitVariant(),
    });
  });

  createEffect(() => {
    const sheetEl = panel();
    if (!mounted() || !local.sheet || !sheetEl) return;
    onCleanup(
      untrack(() =>
        bindBottomSheetDrag({
          sheetEl,
          getScrimEl: () => (untrack(isStacked) ? untrack(scrim) : backdrop.baseScrimEl()),
          animateScrimOnEnter: () =>
            untrack(isStacked) ? true : backdrop.shouldAnimateScrimOnEnter(),
          onScrimClaim: () => {
            if (!untrack(isStacked)) backdrop.claimSheetScrim();
          },
          onControl: (control) => {
            sheetDragControl = control;
          },
          isOpen: () => state() === "open",
          canReopen: () => session.isOpen(),
          onDismiss: (durationMs) => {
            if (untrack(session.isOpen)) dismissal.start(durationMs);
          },
          onRest: (open) => {
            backdrop.setSheetProgress(open ? 1 : 0);
            if (open || untrack(session.isOpen)) return;
            presence.finishExit();
            flushRestore?.();
          },
          onScrimProgress: (progress) => backdrop.setSheetProgress(progress),
          canDismiss,
          requestDismiss: () => local.requestDismiss?.() ?? true,
          isDismissing: dismissal.isActive,
          isExiting: () => presence.exiting(),
          suppressExitGlide: () => sheetEl.dataset.exit === "promote",
          onCatch: () => {
            dismissal.cancel();
            if (!untrack(session.isOpen)) presence.pauseExit();
          },
          dragHandle: local.dragHandle,
          grabber: () => grabberEl,
        }),
      ),
    );
  });

  createEffect(() => {
    const isMounted = mounted();
    const open = state() === "open";
    const panelEl = panel();
    const stacked = isStacked();
    const scrimEl = stacked ? scrim() : undefined;
    const exitKind = activeExit();
    if (!isMounted || local.sheet || !panelEl || (stacked && !scrimEl)) {
      stopModalMotion();
      return;
    }
    if (prefersReducedMotion() || local.exitMs === 0 || local.motion === "none") {
      stopModalMotion();
      if (!open && !untrack(session.isOpen)) {
        presence.finishExit();
        flushRestore?.();
      }
      return;
    }
    if (!canAnimate(panelEl)) {
      stopModalMotion();
      return;
    }
    const target = open ? 1 : 0;
    const prev = modalMotion.current();
    if (prev?.target()[0] === target || (!prev && lastModalTarget === target)) return;
    if (!prev && !open && (!untrack(presence.exiting) || !hasEntered)) {
      if (untrack(presence.exiting)) {
        presence.finishExit();
        flushRestore?.();
      }
      return;
    }
    lastModalTarget = target;
    const promote = exitKind === "promote";
    const preset = promote ? SPRING_UI : open ? SPRING_OVERLAY_IN : SPRING_OVERLAY_OUT;
    const opacity = ([p = 0]: readonly number[]): Keyframe => ({ opacity: p.toFixed(4) });
    const els: (HTMLElement | undefined)[] = scrimEl ? [scrimEl, panelEl] : [panelEl];
    const animLayers: SpringLayer[] = scrimEl ? [{ el: scrimEl, pose: opacity }] : [];
    const panelPose = ([p = 0]: readonly number[]): Keyframe => {
      if (promote) {
        const scale = 1 + (1 - p) * 0.045;
        return { transform: `translate3d(0, 0, 0) scale(${scale.toFixed(4)})` };
      }
      const ty = (1 - p) * 6;
      const scale = 0.98 + p * 0.02;
      return { transform: `translate3d(0, ${ty.toFixed(2)}px, 0) scale(${scale.toFixed(4)})` };
    };
    if (isOpaqueModal()) {
      animLayers.push({
        el: panelEl,
        pose: ([p = 0]) => ({ ...panelPose([p]), opacity: p.toFixed(4) }),
      });
    } else {
      animLayers.push({ el: panelEl, pose: panelPose });
      const opacityEls = isGlass()
        ? [dialogGlassEl, contentEl, dialogRimEl]
        : [railGlassEl, contentEl, windowRimEl];
      for (const el of opacityEls) {
        if (!el) continue;
        els.push(el);
        animLayers.push({ el, pose: opacity });
      }
      animLayers.push(
        { el: panelEl, pseudoElement: "::before", pose: opacity },
        { el: panelEl, pseudoElement: "::after", pose: opacity },
      );
    }
    playOverlaySpring({
      slot: modalMotion,
      open,
      preset,
      launch: !promote,
      layers: animLayers,
      reducedMotion: prefersReducedMotion,
      onStart: () => {
        setGliding(modalGlidingEls, false);
        modalGlidingEls = els;
        setGliding(els, true);
      },
      onRest: () => {
        releaseGliding();
        if (!open && !untrack(session.isOpen)) {
          presence.finishExit();
          flushRestore?.();
        }
      },
    });
  });

  onCleanup(stopModalMotion);

  const onKeyDown = forwardKeyDown(() => local.onKeyDown, dismissal.isActive);
  const focusEdge = (from: "start" | "end") => (
    <span
      class={styles.focusEdge}
      data-focus-edge={from}
      tabIndex={session.isOpen() ? 0 : -1}
      onFocus={() => {
        if (!session.isOpen()) return;
        const panelEl = panel();
        if (panelEl) wrapFocus(panelEl, from);
      }}
    />
  );
  const surfaceClass = () => {
    if (isGlass()) return `${styles.panelLayered} ${styles.panelGlass}`;
    return isSplit()
      ? `${styles.panelLayered} ${split.window}`
      : local.tone
        ? (TONE_CLASS[local.tone] ?? "")
        : "";
  };
  const sheetClass = () =>
    `${styles.sheet} ${local.expandForKeyboard ? styles.expandForKeyboard : ""}`;
  const sheetCatchable = () =>
    dismissal.isActive() ||
    (local.sheet &&
      presence.exiting() &&
      activeExit() !== "promote" &&
      local.motion !== "none" &&
      !prefersReducedMotion());
  const interactive = createMemo(() => session.isOpen() && !sheetCatchable());
  createRenderEffect(() => {
    local.onInteractiveChange?.(interactive());
  });

  return (
    <Show when={presence.mounted()}>
      <Portal>
        <div
          ref={(el) => {
            setHost(el);
            onCleanup(() => setHost(undefined));
          }}
          class={`${styles.host} ${local.sheet ? styles.hostSheet : ""}`}
          data-state={state()}
          data-exit={exitAttr()}
          data-motion={local.motion}
          data-stacked={isStacked() ? "true" : undefined}
          data-dialog-host=""
          aria-hidden={!session.isOpen() ? "true" : undefined}
        >
          <Show when={isStacked()}>
            <div
              ref={(el) => {
                setScrim(el);
                onCleanup(() => setScrim(undefined));
              }}
              class={styles.scrim}
              data-state={state()}
              data-exit={exitAttr()}
              onPointerDown={() => {
                scrimPointerDown = !hasPopover();
              }}
              onPointerCancel={() => {
                scrimPointerDown = false;
              }}
              onClick={() => {
                if (scrimPointerDown) close("dismiss");
                scrimPointerDown = false;
              }}
            />
          </Show>
          <div
            {...rest}
            onKeyDown={onKeyDown}
            ref={(el) => {
              setPanel(el);
              local.ref?.(el);
              onCleanup(() => setPanel(undefined));
            }}
            class={`${styles.panel} ${local.sheet ? sheetClass() : styles.modal} ${surfaceClass()} ${local.class ?? ""}`}
            data-state={state()}
            data-exit={exitAttr()}
            data-exiting={presence.exiting() ? "true" : undefined}
            data-motion={local.motion}
            data-catchable={sheetCatchable() ? "true" : undefined}
            tabIndex={-1}
            role="dialog"
            aria-modal="true"
          >
            <Show when={isGlass()}>
              <span
                ref={(el) => {
                  dialogGlassEl = el;
                  onCleanup(() => {
                    if (dialogGlassEl === el) dialogGlassEl = undefined;
                  });
                }}
                class={styles.dialogGlass}
                aria-hidden="true"
              />
            </Show>
            <Show when={isSplit()}>
              <span class={split.railGlassClip} aria-hidden="true">
                <span
                  ref={(el) => {
                    railGlassEl = el;
                    onCleanup(() => {
                      if (railGlassEl === el) railGlassEl = undefined;
                    });
                  }}
                  class={split.railGlass}
                />
              </span>
            </Show>
            {focusEdge("start")}
            <div class={styles.panelBody}>
              <Show when={local.sheet && local.grabber !== false}>
                <div
                  ref={(el) => {
                    grabberEl = el;
                  }}
                  class={styles.grabber}
                  aria-hidden="true"
                />
              </Show>
              <div
                ref={(el) => {
                  contentEl = el;
                  onCleanup(() => {
                    if (contentEl === el) contentEl = undefined;
                  });
                }}
                class={`${styles.content} ${surface() === "opaque" ? "" : styles.contentLayered}`}
                inert={sheetCatchable()}
              >
                <Show when={session.id()} keyed>
                  {(_session) => local.children(session.value)}
                </Show>
              </div>
            </div>
            {focusEdge("end")}
            <Show when={isGlass()}>
              <span
                ref={(el) => {
                  dialogRimEl = el;
                  glassSheen(el);
                  onCleanup(() => {
                    if (dialogRimEl === el) dialogRimEl = undefined;
                  });
                }}
                class={styles.dialogRim}
                aria-hidden="true"
              />
            </Show>
            <Show when={isSplit()}>
              <span
                ref={(el) => {
                  windowRimEl = el;
                  glassSheen(el, { perimeter: true });
                  onCleanup(() => {
                    if (windowRimEl === el) windowRimEl = undefined;
                  });
                }}
                class={split.windowRim}
                aria-hidden="true"
              />
            </Show>
            <Show when={isOpaqueModal()}>
              <span
                ref={(el) => glassSheen(el, { perimeter: true })}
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
