import { batch, createEffect, createMemo, createSignal, lazy, onCleanup, Show } from "solid-js";
import TerminalIcon from "lucide-solid/icons/terminal";
import X from "lucide-solid/icons/x";
import { isCoarsePointer } from "../../lib/composer/composerKeys";
import { prefersReducedMotion } from "../../lib/motion/gestures";
import { preloadSoon } from "../../lib/idle";
import { SHADOW_FOCUS_HOST } from "../../lib/interaction/overlay";
import { createSpringSlot, REST_UNIT, SPRING_UI, type SpringLayer } from "../../lib/motion/spring";
import type { TerminalsStore } from "../../lib/terminals/terminalsStore";
import { Button } from "../ui/Button";
import { Dialog } from "../ui/Dialog";
import { LazyBoundary } from "../ui/LazyBoundary";
import split from "../ui/SplitDialog.module.css";
import styles from "./TerminalDialog.module.css";
import { preloadTerminalCanvas } from "./terminalPaneLoader";

const loadPanel = () => import("./TerminalView");
const TerminalView = lazy(loadPanel);

export interface TerminalSignInSession {
  parentHarnessId: string;
  accountId: string;
  label: string;
}

export interface TerminalDialogProps {
  store: TerminalsStore;
  isMobile: boolean;
  signInSession?: TerminalSignInSession | null;
  onRetrySignIn?: () => void;
  getReturnFocusEl?: () => HTMLElement | null;
  onClose: () => void;
}

const isTerminalKeyTarget = (e: KeyboardEvent) =>
  e.target instanceof Element && e.target.closest("[data-terminal-keys]") !== null;

function findInitialFocus(panel: HTMLElement | undefined): HTMLElement | null {
  if (!panel) return null;
  for (const host of panel.querySelectorAll<HTMLElement>(`[${SHADOW_FOCUS_HOST}]`)) {
    const inner = host.shadowRoot?.querySelector<HTMLElement>(".xterm-helper-textarea");
    if (inner) return inner;
  }
  return panel.querySelector<HTMLElement>("[data-terminal-create]");
}

export function TerminalDialog(props: TerminalDialogProps) {
  preloadSoon(loadPanel);
  let chromeEl: HTMLDivElement | undefined;
  let panelEl: HTMLDivElement | undefined;
  let railEl: HTMLDivElement | undefined;
  let stageEl: HTMLDivElement | undefined;
  let stageToggleEl: HTMLButtonElement | undefined;
  let stageCloseEl: HTMLButtonElement | undefined;
  let lockedXtermEl: HTMLElement | null = null;
  const railMotion = createSpringSlot();
  const [railCollapsed, setRailCollapsed] = createSignal(false);
  const [railGliding, setRailGliding] = createSignal(false);

  const unlockXterm = () => {
    if (lockedXtermEl) {
      lockedXtermEl.style.width = "";
      lockedXtermEl = null;
    }
  };

  const settleRail = () => {
    unlockXterm();
    setRailGliding(false);
  };

  const toggleRail = () => {
    const host = panelEl;
    const nextCollapsed = !railCollapsed();
    if (nextCollapsed && railEl?.contains(document.activeElement)) {
      stageToggleEl?.focus({ preventScroll: true });
    }
    if (!isSplit() || !host || prefersReducedMotion() || typeof host.animate !== "function") {
      railMotion.stop();
      unlockXterm();
      batch(() => {
        setRailCollapsed(nextCollapsed);
        setRailGliding(false);
      });
      return;
    }
    const live = railMotion.stop();
    const railW =
      Number.parseFloat(getComputedStyle(host).getPropertyValue("--split-rail-w-open")) || 208;
    const fromP = live ? live.value[0] : railCollapsed() ? 0 : 1;
    const fromV = live ? live.velocity[0] : 0;
    const toP = nextCollapsed ? 0 : 1;

    if (!lockedXtermEl) {
      const candidate = host.querySelector<HTMLElement>(`[${SHADOW_FOCUS_HOST}]`);
      const width = candidate?.getBoundingClientRect().width ?? 0;
      if (candidate && width > 0) {
        candidate.style.width = `${width}px`;
        lockedXtermEl = candidate;
      }
    }

    batch(() => {
      setRailCollapsed(nextCollapsed);
      setRailGliding(true);
    });

    const railGlassEl = host.querySelector<HTMLElement>(`.${split.railGlass}`) ?? undefined;
    const layers: SpringLayer[] = [];
    if (railEl) {
      layers.push({
        el: railEl,
        pose: ([p]) => ({ transform: `translate3d(${(-((1 - p) * railW)).toFixed(2)}px, 0, 0)` }),
      });
    }
    if (railGlassEl) {
      layers.push({
        el: railGlassEl,
        pose: ([p]) => ({ transform: `translate3d(${(-((1 - p) * railW)).toFixed(2)}px, 0, 0)` }),
      });
    }
    if (stageEl) {
      layers.push({
        el: stageEl,
        pose: ([p]) => ({ transform: `translate3d(${(p * railW).toFixed(2)}px, 0, 0)` }),
      });
    }
    if (stageCloseEl) {
      layers.push({
        el: stageCloseEl,
        pose: ([p]) => ({ transform: `translate3d(${(-(p * railW)).toFixed(2)}px, 0, 0)` }),
      });
    }

    railMotion.play({
      channels: [{ from: fromP, to: toP, velocity: fromV, rest: REST_UNIT }],
      layers,
      preset: SPRING_UI,
      reducedMotion: prefersReducedMotion,
      onRest: settleRail,
    });
  };

  createEffect(() => {
    if (!props.store.isOpen()) {
      railMotion.stop();
      unlockXterm();
      setRailGliding(false);
    }
  });
  onCleanup(() => {
    railMotion.stop();
    unlockXterm();
  });
  const signInShown = createMemo<boolean>(
    (shown) => (props.store.isOpen() ? Boolean(props.signInSession) : shown),
    false,
  );
  const isSplit = createMemo(() => !props.isMobile && !signInShown());
  const loadingStageClass = createMemo(() => (isSplit() ? split.paneOnly : undefined));
  const hasTerminals = createMemo(
    () => props.store.groups().local.length + props.store.groups().other.length > 0,
  );
  createEffect(() => {
    if (hasTerminals()) preloadSoon(preloadTerminalCanvas);
  });

  const setChrome = (el: HTMLDivElement) => {
    chromeEl = el;
  };
  const closeButton = (ghost: boolean) => (
    <Button
      icon
      size="xs"
      variant={ghost ? "ghost" : undefined}
      class={ghost ? undefined : styles.barAction}
      onClick={() => props.onClose()}
      aria-label={props.signInSession ? "Close sign-in" : "Close terminals"}
      data-tooltip="Close"
    >
      <X size={16} strokeWidth={1.85} />
    </Button>
  );
  const loadingHeader = () => (
    <Show
      when={isSplit()}
      fallback={
        <div ref={setChrome} class={styles.bar}>
          <Show when={props.signInSession} fallback={<h2 class={styles.title}>Terminals</h2>}>
            {(session) => (
              <div class={styles.signInBar}>
                <TerminalIcon
                  size={15}
                  strokeWidth={1.85}
                  class={styles.signInIcon}
                  aria-hidden="true"
                />
                <h2 class={styles.signInTitle}>{`Sign in to ${session().label}`}</h2>
              </div>
            )}
          </Show>
          {closeButton(false)}
        </div>
      }
    >
      <div class={`${split.headers} ${railCollapsed() ? styles.splitCollapsed : ""}`}>
        <Show when={!railCollapsed()}>
          <div class={`${split.railHeader} ${styles.railHeader}`}>
            <h2 class={`${split.railTitle} ${styles.railTitle}`}>Terminals</h2>
          </div>
        </Show>
        <div ref={setChrome} class={`${split.paneHeader} ${styles.paneHeader}`}>
          <div class={styles.paneInfo}>
            <Show when={railCollapsed()}>
              <span class={styles.paneTitle}>Terminals</span>
            </Show>
          </div>
          {closeButton(true)}
        </div>
      </div>
    </Show>
  );

  return (
    <Dialog
      when={props.store.isOpen()}
      sheet={props.isMobile}
      surface={isSplit() ? "split" : "opaque"}
      tone="surface"
      data-rail-collapsed={isSplit() && railCollapsed() ? "true" : undefined}
      data-rail-gliding={isSplit() && railGliding() ? "true" : undefined}
      expandForKeyboard
      dragHandle={() => chromeEl}
      passKey={(e) => {
        if (props.signInSession && e.key === "Escape") return false;
        return isTerminalKeyTarget(e);
      }}
      class={`${styles.panel} ${isSplit() ? "" : styles.panelOpaque} ${props.isMobile ? styles.panelSheet : ""}`}
      aria-label={props.signInSession ? `Sign in to ${props.signInSession.label}` : "Terminals"}
      returnFocus={props.getReturnFocusEl}
      initialFocus={() => (isCoarsePointer() ? null : findInitialFocus(panelEl))}
      ref={(el) => {
        panelEl = el;
      }}
      onClose={() => props.onClose()}
    >
      {(_open) => (
        <LazyBoundary
          title="Couldn't load terminals"
          label="Loading terminals"
          stageClass={loadingStageClass()}
          header={loadingHeader()}
        >
          <TerminalView
            {...props}
            railCollapsed={railCollapsed()}
            railGliding={railGliding()}
            onToggleRail={toggleRail}
            chromeRef={setChrome}
            railRef={(el) => {
              railEl = el;
            }}
            stageRef={(el) => {
              stageEl = el;
            }}
            stageToggleRef={(el) => {
              stageToggleEl = el;
            }}
            stageCloseRef={(el) => {
              stageCloseEl = el;
            }}
          />
        </LazyBoundary>
      )}
    </Dialog>
  );
}
