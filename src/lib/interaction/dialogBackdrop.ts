import { createSignal, type Accessor } from "solid-js";
import type { DialogExitVariant } from "./dialog";
import { hasPopover } from "./overlay";
import { canAnimate, setGliding } from "./overlayExit";
import {
  MODAL_EXIT_MS,
  PRESENCE_EXIT_MS,
  PROMOTE_EXIT_MS,
  SHEET_EXIT_MS,
} from "../motion/presence";
import { prefersReducedMotion } from "../platform/media";
import { registerSheetThemeColor } from "../platform/themeColor";
import {
  createSpringSlot,
  launchVelocity,
  REST_OVERLAY,
  REST_UNIT,
  SPRING_OVERLAY_IN,
  SPRING_OVERLAY_OUT,
  SPRING_UI,
  type SpringPreset,
} from "../motion/spring";

type DialogBackdropRole = "base" | "stacked";

interface DialogBackdropClasses {
  scrim: string;
  backdrop: string;
  backdropSheet: string;
}

interface RevokedSheetScrim {
  progress: number;
  velocity: number;
}

export interface DialogBackdropEntryOptions {
  classes?: DialogBackdropClasses;
  sheet: () => boolean;
  motion: () => "none" | undefined;
  onDismiss: () => void;
  canDismissOnScrim: () => boolean;
  onRevokeSheetScrim?: () => RevokedSheetScrim | null;
  onLockstepExitRest?: () => void;
}

export interface DialogBackdropState {
  isOpen: boolean;
  mounted: boolean;
  visualOpen: boolean;
  dismissing: boolean;
  hasLeft: boolean;
  sheet: boolean;
  motion: "none" | undefined;
  exitMs: number | undefined;
  exitVariant: DialogExitVariant | undefined;
}

export interface DialogBackdropEntry {
  role: Accessor<DialogBackdropRole>;
  ownsBaseBackdrop: Accessor<boolean>;
  baseScrimEl: () => HTMLDivElement | undefined;
  shouldAnimateScrimOnEnter: () => boolean;
  claimSheetScrim: () => void;
  setSheetProgress: (progress: number) => void;
  syncOpen: (isOpen: boolean) => void;
  syncState: (state: DialogBackdropState) => void;
  dispose: () => void;
}

type BackdropPhase = "idle" | "mounting" | "open" | "holding-zero-exit" | "exiting";

interface InternalEntry {
  options: DialogBackdropEntryOptions;
  role: Accessor<DialogBackdropRole>;
  setRole: (role: DialogBackdropRole) => void;
  isOpen: boolean;
  inheritedBackdrop: boolean;
  state: DialogBackdropState | null;
}

interface BackdropEnvironment {
  getDocument: () => Document;
  hasPopover: () => boolean;
  prefersReducedMotion: () => boolean;
  registerSheetThemeColor: typeof registerSheetThemeColor;
  queueMicrotask: (fn: () => void) => void;
}

export interface DialogBackdropCoordinator {
  register: (options: DialogBackdropEntryOptions) => DialogBackdropEntry;
  getElement: () => HTMLDivElement | null;
  getPhase: () => BackdropPhase;
}

const DEFAULT_ENV: BackdropEnvironment = {
  getDocument: () => document,
  hasPopover,
  prefersReducedMotion,
  registerSheetThemeColor,
  queueMicrotask: (fn) => queueMicrotask(fn),
};

const opacityPose = ([p = 0]: readonly number[]): Keyframe => ({ opacity: p.toFixed(4) });

function resolveBackdropExitMs(
  state: Pick<DialogBackdropState, "sheet" | "hasLeft" | "exitMs" | "exitVariant" | "motion">,
  reducedMotion: boolean,
): number {
  if (state.hasLeft || state.motion === "none") return 0;
  if (state.exitVariant === "promote") {
    return reducedMotion ? 0 : (state.exitMs ?? PROMOTE_EXIT_MS);
  }
  if (!state.sheet && reducedMotion) return 0;
  const defaultExitMs = state.sheet
    ? reducedMotion
      ? PRESENCE_EXIT_MS
      : SHEET_EXIT_MS
    : MODAL_EXIT_MS;
  return state.exitMs ?? defaultExitMs;
}

export function createDialogBackdropCoordinator(
  overrides: Partial<BackdropEnvironment> = {},
): DialogBackdropCoordinator {
  const env: BackdropEnvironment = { ...DEFAULT_ENV, ...overrides };
  const activeStack: InternalEntry[] = [];
  const backdropMotion = createSpringSlot();

  let backdropEl: HTMLDivElement | null = null;
  let activeClasses: DialogBackdropClasses | undefined;
  let phase: BackdropPhase = "idle";
  let baseOwner: InternalEntry | null = null;
  let lockstepExitOwner: InternalEntry | null = null;
  let sameTurnExit = false;
  let preExitState: { value: number; velocity: number } | null = null;
  let zeroExitGen = 0;
  let scrimPointerDownOwner: InternalEntry | null = null;
  let sheetTheme: ReturnType<typeof registerSheetThemeColor> | null = null;
  let listenersController: AbortController | null = null;

  const [baseOwnerSignal, setBaseOwnerSignal] = createSignal<InternalEntry | null>(null);

  const scheduleAfterMicrotask = (fn: () => void) => {
    env.queueMicrotask(() => {
      env.queueMicrotask(fn);
    });
  };

  const setBaseOwner = (next: InternalEntry | null) => {
    if (baseOwner !== next) scrimPointerDownOwner = null;
    baseOwner = next;
    setBaseOwnerSignal(next);
  };

  const stopBackdropMotion = () => {
    backdropMotion.stop();
    if (backdropEl) setGliding([backdropEl], false);
  };

  const disposeSheetTheme = () => {
    sheetTheme?.dispose();
    sheetTheme = null;
  };

  const ensureSheetTheme = (needed: boolean) => {
    if (!needed) {
      disposeSheetTheme();
      return;
    }
    if (!sheetTheme) sheetTheme = env.registerSheetThemeColor();
  };

  const applyClasses = (
    el: HTMLDivElement,
    classes: DialogBackdropClasses | undefined,
    sheet: boolean,
  ) => {
    if (!classes) return;
    activeClasses = classes;
    const names = [classes.scrim, classes.backdrop];
    if (sheet) names.push(classes.backdropSheet);
    el.className = names.filter(Boolean).join(" ");
  };

  const syncBackdropAttrs = (
    el: HTMLDivElement,
    opts: {
      classes?: DialogBackdropClasses | undefined;
      sheet: boolean;
      motion: "none" | undefined;
      exitVariant?: DialogExitVariant | undefined;
      state: "open" | "closed";
      active: boolean;
      passive: boolean;
    },
  ) => {
    applyClasses(el, opts.classes ?? activeClasses, opts.sheet);
    el.dataset.state = opts.state;
    if (opts.motion === "none") el.dataset.motion = "none";
    else delete el.dataset.motion;
    if (opts.exitVariant === "promote") el.dataset.exit = "promote";
    else delete el.dataset.exit;
    if (opts.active) el.dataset.active = "true";
    else delete el.dataset.active;
    if (opts.passive) el.dataset.passive = "true";
    else delete el.dataset.passive;
  };

  const resetDomState = () => {
    stopBackdropMotion();
    zeroExitGen++;
    disposeSheetTheme();
    listenersController?.abort();
    listenersController = null;
    if (backdropEl?.isConnected) backdropEl.remove();
    backdropEl = null;
    phase = "idle";
    setBaseOwner(null);
    lockstepExitOwner = null;
    sameTurnExit = false;
    preExitState = null;
    scrimPointerDownOwner = null;
  };

  const syncIntegrity = () => {
    if (backdropEl && !backdropEl.isConnected) {
      resetDomState();
    }
  };

  const ensureBackdropEl = (
    classes: DialogBackdropClasses | undefined,
    sheet: boolean,
  ): HTMLDivElement => {
    syncIntegrity();
    if (backdropEl) {
      applyClasses(backdropEl, classes ?? activeClasses, sheet);
      return backdropEl;
    }
    const doc = env.getDocument();
    const el = doc.createElement("div");
    el.setAttribute("data-dialog-backdrop", "");
    el.dataset.state = "closed";
    applyClasses(el, classes ?? activeClasses, sheet);
    const controller = new AbortController();
    const { signal } = controller;
    el.addEventListener(
      "pointerdown",
      () => {
        scrimPointerDownOwner =
          !env.hasPopover() && activeStack.at(-1) === baseOwner ? baseOwner : null;
      },
      { signal },
    );
    el.addEventListener(
      "pointercancel",
      () => {
        scrimPointerDownOwner = null;
      },
      { signal },
    );
    el.addEventListener(
      "click",
      () => {
        const downOwner = scrimPointerDownOwner;
        scrimPointerDownOwner = null;
        if (!downOwner) return;
        const top = activeStack.at(-1);
        if (top && top === baseOwner && top === downOwner && top.options.canDismissOnScrim()) {
          top.options.onDismiss();
        }
      },
      { signal },
    );
    doc.body.append(el);
    backdropEl = el;
    listenersController = controller;
    return el;
  };

  const playBackdropSpring = (opts: {
    open: boolean;
    preset: SpringPreset;
    from: number;
    velocity: number;
    onRest?: () => void;
  }) => {
    const el = backdropEl;
    if (!el || !canAnimate(el)) {
      opts.onRest?.();
      return;
    }
    const target = opts.open ? 1 : 0;
    backdropMotion.stop();
    setGliding([el], true);
    backdropMotion.play({
      channels: [
        {
          from: opts.from,
          to: target,
          velocity: opts.velocity,
          rest: target === 0 ? REST_OVERLAY : REST_UNIT,
        },
      ],
      layers: [{ el, pose: opacityPose }],
      preset: opts.preset,
      reducedMotion: env.prefersReducedMotion,
      onRest: () => {
        if (backdropEl === el) setGliding([el], false);
        opts.onRest?.();
      },
    });
  };

  const startZeroExitHold = () => {
    if (!backdropEl) {
      resetDomState();
      return;
    }
    stopBackdropMotion();
    phase = "holding-zero-exit";
    lockstepExitOwner = null;
    sameTurnExit = false;
    preExitState = null;
    backdropEl.dataset.state = "open";
    backdropEl.dataset.passive = "true";
    delete backdropEl.dataset.active;
    const gen = ++zeroExitGen;
    scheduleAfterMicrotask(() => {
      if (gen === zeroExitGen && phase === "holding-zero-exit" && activeStack.length === 0) {
        resetDomState();
      }
    });
  };

  const claimBaseFromClosing = (entry: InternalEntry, revoked: RevokedSheetScrim | null) => {
    const sheet = entry.options.sheet();
    const motion = entry.options.motion();
    const el = ensureBackdropEl(entry.options.classes, sheet);

    if (phase === "holding-zero-exit" || phase === "open") {
      zeroExitGen++;
      lockstepExitOwner = null;
      sameTurnExit = false;
      preExitState = null;
      phase = "open";
      syncBackdropAttrs(el, {
        classes: entry.options.classes,
        sheet,
        motion,
        state: "open",
        active: true,
        passive: false,
      });
      ensureSheetTheme(sheet);
      if (sheet) sheetTheme?.setProgress(1);
      const instant = motion === "none" || (!sheet && env.prefersReducedMotion());
      if (!instant && revoked && revoked.progress < 0.999 && canAnimate(el)) {
        playBackdropSpring({
          open: true,
          preset: sheet ? SPRING_UI : SPRING_OVERLAY_IN,
          from: revoked.progress,
          velocity: revoked.velocity,
        });
      }
      return;
    }

    if (phase === "exiting") {
      const running = backdropMotion.current();
      const liveRunning = running ? running.state() : null;
      const sheetProgressed = revoked !== null && revoked.progress < 0.999;
      const waapiProgressed =
        liveRunning !== null &&
        (preExitState
          ? preExitState.value - (liveRunning.value[0] ?? 0) > 0.05
          : (liveRunning.value[0] ?? 0) < 0.95);
      const savedPreExit = preExitState;
      const wasSameTurn = sameTurnExit;

      zeroExitGen++;
      lockstepExitOwner = null;
      sameTurnExit = false;
      preExitState = null;
      phase = "open";

      syncBackdropAttrs(el, {
        classes: entry.options.classes,
        sheet,
        motion,
        state: "open",
        active: true,
        passive: false,
      });
      ensureSheetTheme(sheet);
      if (sheet) sheetTheme?.setProgress(1);

      const instant = motion === "none" || (!sheet && env.prefersReducedMotion());
      if (wasSameTurn && !sheetProgressed && !waapiProgressed) {
        stopBackdropMotion();
        if (!instant && savedPreExit && savedPreExit.value < 0.999 && canAnimate(el)) {
          playBackdropSpring({
            open: true,
            preset: sheet ? SPRING_UI : SPRING_OVERLAY_IN,
            from: savedPreExit.value,
            velocity: savedPreExit.velocity,
          });
        }
        return;
      }

      if (instant) {
        stopBackdropMotion();
        return;
      }

      if (liveRunning && canAnimate(el)) {
        playBackdropSpring({
          open: true,
          preset: sheet ? SPRING_UI : SPRING_OVERLAY_IN,
          from: liveRunning.value[0] ?? 0,
          velocity: liveRunning.velocity[0] ?? 0,
        });
        return;
      }

      if (revoked && revoked.progress < 0.999 && canAnimate(el)) {
        playBackdropSpring({
          open: true,
          preset: sheet ? SPRING_UI : SPRING_OVERLAY_IN,
          from: revoked.progress,
          velocity: revoked.velocity,
        });
      }
    }
  };

  const syncOpen = (entry: InternalEntry, isOpen: boolean) => {
    syncIntegrity();
    if (entry.isOpen === isOpen) return;
    entry.isOpen = isOpen;

    if (isOpen) {
      if (!activeStack.includes(entry)) activeStack.push(entry);
      if (activeStack.length > 1) {
        entry.setRole("stacked");
        entry.inheritedBackdrop = false;
        return;
      }

      entry.setRole("base");
      const prevOwner = baseOwner;
      setBaseOwner(entry);
      const revoked =
        prevOwner && prevOwner !== entry
          ? (prevOwner.options.onRevokeSheetScrim?.() ?? null)
          : null;

      if (phase === "idle" || phase === "mounting") {
        entry.inheritedBackdrop = false;
        const sheet = entry.options.sheet();
        const motion = entry.options.motion();
        const el = ensureBackdropEl(entry.options.classes, sheet);
        phase = "mounting";
        syncBackdropAttrs(el, {
          classes: entry.options.classes,
          sheet,
          motion,
          state: "closed",
          active: true,
          passive: false,
        });
        ensureSheetTheme(sheet);
      } else {
        entry.inheritedBackdrop = true;
        claimBaseFromClosing(entry, revoked);
      }
      return;
    }

    const idx = activeStack.indexOf(entry);
    if (idx >= 0) activeStack.splice(idx, 1);

    if (activeStack.length > 0) {
      if (entry === baseOwner) {
        const nextBase = activeStack[0];
        if (!nextBase) return;
        nextBase.setRole("base");
        nextBase.inheritedBackdrop = true;
        setBaseOwner(nextBase);
        entry.options.onRevokeSheetScrim?.();
        const sheet = nextBase.options.sheet();
        const el = ensureBackdropEl(nextBase.options.classes, sheet);
        phase = "open";
        syncBackdropAttrs(el, {
          classes: nextBase.options.classes,
          sheet,
          motion: nextBase.options.motion(),
          state: "open",
          active: true,
          passive: false,
        });
        ensureSheetTheme(sheet);
        if (sheet) sheetTheme?.setProgress(1);
      }
    }
  };

  const syncState = (entry: InternalEntry, state: DialogBackdropState) => {
    syncIntegrity();
    entry.state = state;

    if (!state.mounted && !state.isOpen) {
      if (entry.role() === "stacked") entry.setRole("base");
      if (entry === baseOwner && activeStack.length === 0) {
        if (phase === "mounting") {
          resetDomState();
        } else if (phase === "exiting") {
          if (!backdropMotion.current()) resetDomState();
        } else if (phase === "open") {
          if (state.hasLeft) resetDomState();
          else startZeroExitHold();
        }
      }
      return;
    }

    if (entry !== baseOwner) return;

    if (state.isOpen) {
      const el = ensureBackdropEl(entry.options.classes, state.sheet);
      ensureSheetTheme(state.sheet);
      if (phase === "mounting") {
        if (state.visualOpen) {
          phase = "open";
          syncBackdropAttrs(el, {
            classes: entry.options.classes,
            sheet: state.sheet,
            motion: state.motion,
            state: "open",
            active: true,
            passive: false,
          });
          if (state.sheet) {
            sheetTheme?.setProgress(1);
          } else if (
            canAnimate(el) &&
            !env.prefersReducedMotion() &&
            state.motion !== "none" &&
            state.exitMs !== 0
          ) {
            playBackdropSpring({
              open: true,
              preset: SPRING_OVERLAY_IN,
              from: 0,
              velocity: launchVelocity(SPRING_OVERLAY_IN, 0, 1),
            });
          }
        } else {
          syncBackdropAttrs(el, {
            classes: entry.options.classes,
            sheet: state.sheet,
            motion: state.motion,
            state: "closed",
            active: true,
            passive: false,
          });
        }
      } else if (phase === "open") {
        const dismissing = state.dismissing && !state.visualOpen;
        syncBackdropAttrs(el, {
          classes: entry.options.classes,
          sheet: state.sheet,
          motion: state.motion,
          state: dismissing ? "closed" : "open",
          active: true,
          passive: false,
        });
        if (state.sheet && state.visualOpen && !backdropMotion.current()) {
          sheetTheme?.setProgress(1);
        }
      }
      return;
    }

    if (activeStack.length > 0) return;
    if (phase === "idle" || phase === "holding-zero-exit" || phase === "exiting") return;
    if (phase === "mounting" || state.hasLeft) {
      resetDomState();
      return;
    }

    const baseExit = resolveBackdropExitMs(state, env.prefersReducedMotion());
    if (baseExit <= 0) {
      startZeroExitHold();
      return;
    }

    const el = backdropEl;
    if (!el) {
      resetDomState();
      return;
    }

    const running = backdropMotion.current();
    const initialPreExit = running
      ? {
          value: running.state().value[0] ?? 1,
          velocity: running.state().velocity[0] ?? 0,
        }
      : { value: 1, velocity: 0 };
    preExitState = initialPreExit;
    phase = "exiting";
    sameTurnExit = true;
    const gen = ++zeroExitGen;
    scheduleAfterMicrotask(() => {
      if (gen !== zeroExitGen) return;
      sameTurnExit = false;
      if (phase === "exiting" && activeStack.length === 0 && baseOwner?.state?.sheet) {
        sheetTheme?.setProgress(0);
      }
    });

    syncBackdropAttrs(el, {
      classes: entry.options.classes,
      sheet: state.sheet,
      motion: state.motion,
      exitVariant: state.exitVariant,
      state: "closed",
      active: false,
      passive: false,
    });

    if (
      !state.sheet &&
      canAnimate(el) &&
      !env.prefersReducedMotion() &&
      state.motion !== "none" &&
      state.exitMs !== 0
    ) {
      const promote = state.exitVariant === "promote";
      const preset = promote ? SPRING_UI : SPRING_OVERLAY_OUT;
      const from = initialPreExit.value;
      const velocity = running
        ? initialPreExit.velocity
        : promote
          ? 0
          : launchVelocity(preset, from, 0);
      lockstepExitOwner = !running && from >= 0.999 ? entry : null;
      playBackdropSpring({
        open: false,
        preset,
        from,
        velocity,
        onRest: () => {
          if (phase !== "exiting" || activeStack.length > 0) return;
          const lockstep = lockstepExitOwner;
          resetDomState();
          lockstep?.options.onLockstepExitRest?.();
        },
      });
    }
  };

  const disposeEntry = (entry: InternalEntry) => {
    syncIntegrity();
    if (entry.isOpen) syncOpen(entry, false);
    if (entry === baseOwner && activeStack.length === 0) {
      if (phase === "open") {
        if (entry.state?.hasLeft) resetDomState();
        else startZeroExitHold();
      } else if (phase === "mounting" || phase === "exiting") {
        resetDomState();
      }
    }
  };

  return {
    register(options) {
      const [role, setRole] = createSignal<DialogBackdropRole>("base");
      const entry: InternalEntry = {
        options,
        role,
        setRole,
        isOpen: false,
        inheritedBackdrop: false,
        state: null,
      };
      return {
        role,
        ownsBaseBackdrop: () => baseOwnerSignal() === entry,
        baseScrimEl: () => {
          syncIntegrity();
          return baseOwner === entry ? (backdropEl ?? undefined) : undefined;
        },
        shouldAnimateScrimOnEnter: () => !entry.inheritedBackdrop,
        claimSheetScrim: () => {
          if (baseOwner === entry) stopBackdropMotion();
        },
        setSheetProgress: (progress) => {
          if (baseOwner !== entry || !entry.options.sheet()) return;
          ensureSheetTheme(true);
          sheetTheme?.setProgress(progress);
        },
        syncOpen: (isOpen) => syncOpen(entry, isOpen),
        syncState: (state) => syncState(entry, state),
        dispose: () => disposeEntry(entry),
      };
    },
    getElement: () => {
      syncIntegrity();
      return backdropEl;
    },
    getPhase: () => {
      syncIntegrity();
      return phase;
    },
  };
}

const dialogBackdropCoordinator = createDialogBackdropCoordinator();

export function registerDialogBackdrop(options: DialogBackdropEntryOptions): DialogBackdropEntry {
  return dialogBackdropCoordinator.register(options);
}
