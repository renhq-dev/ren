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
import {
  bindBottomSheetDrag,
  type BottomSheetDragHandle,
  type BottomSheetDragOptions,
} from "../../lib/motion/gestures";
import { hasAnyHover, prefersReducedMotion } from "../../lib/platform/media";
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
  createOverlayMotion,
  layeredSurfaceLayers,
  opacityPose,
  WAAPI_SAFETY_EXIT_MS,
} from "../../lib/interaction/overlayExit";
import { createEnterPhase, createPresenceController } from "../../lib/motion/presence";
import {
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
  passKey?: ((e: KeyboardEvent) => boolean) | undefined;
  onInteractiveChange?: ((interactive: boolean) => void) | undefined;
  ref?: ((el: HTMLDivElement) => void) | undefined;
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
  const modalMotion = createOverlayMotion();
  let hasEntered = false;
  let flushRestore: (() => void) | undefined;
  let sheetDragControl: BottomSheetDragHandle | null = null;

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

  const entered = createEnterPhase({
    mounted: presence.mounted,
    visible: presence.visible,
    immediate: () => local.motion === "none" || (!local.sheet && prefersReducedMotion()),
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
    focusReady: () => !local.sheet || local.byKeyboard || entered(),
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
      modalMotion.stop();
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
  createEffect(
    on(
      dismissal.isActive,
      (active) => {
        const panelEl = panel();
        if (active) {
          if (contentEl?.contains(document.activeElement)) panelEl?.focus({ preventScroll: true });
          return;
        }
        if (!session.isOpen() || panelEl?.contains(document.activeElement)) return;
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
    const promote = exitKind === "promote";
    modalMotion.sync({
      mounted: isMounted,
      open,
      panelEl,
      ready: !local.sheet && (!stacked || Boolean(scrimEl)),
      reduced: prefersReducedMotion() || local.exitMs === 0 || local.motion === "none",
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
          return { transform: `translate3d(0, ${ty.toFixed(2)}px, 0) scale(${scale.toFixed(4)})` };
        };
        if (isOpaqueModal()) {
          const els: (HTMLElement | undefined)[] = scrimEl ? [scrimEl, el] : [el];
          const layers: SpringLayer[] = scrimEl ? [{ el: scrimEl, pose: opacityPose }] : [];
          layers.push({
            el,
            pose: ([p = 0]) => ({ ...panelPose([p]), opacity: p.toFixed(4) }),
          });
          return { els, layers };
        }
        return layeredSurfaceLayers({
          panelEl: el,
          panelPose,
          scrimEl,
          opacityEls: isGlass()
            ? [dialogGlassEl, contentEl, hasAnyHover() ? dialogRimEl : undefined]
            : [railGlassEl, contentEl, windowRimEl],
        });
      },
    });
  });

  onCleanup(modalMotion.stop);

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
            <div class={styles.panelBody} data-sheet-body={local.sheet ? "" : undefined}>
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
                aria-hidden={sheetCatchable() ? "true" : undefined}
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
