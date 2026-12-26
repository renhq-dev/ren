import { batch, createMemo, createSignal, lazy, onCleanup, Show, type Accessor } from "solid-js";
import TerminalIcon from "lucide-solid/icons/terminal";
import type { DaemonConnState } from "../../lib/daemon/daemon";
import type { OfflineHostPresentation } from "../../lib/harnesses/hostScope";
import { isCoarsePointer, prefersReducedMotion } from "../../lib/platform/media";
import { hostIdFromKey } from "../../lib/daemon/hostRef";
import { preloadSoon } from "../../lib/idle";
import { t } from "../../lib/i18n/runtime";
import { SHADOW_FOCUS_HOST } from "../../lib/interaction/overlay";
import { bindObserver } from "../../lib/interaction/reactive";
import { isTerminalFocusExitShortcut } from "../../lib/interaction/shortcuts";
import { createSpringSlot, REST_UNIT, SPRING_UI, type SpringLayer } from "../../lib/motion/spring";
import type { ReconnectAction } from "../../lib/shell/appNotices";
import type { TerminalSignInSession } from "../../lib/terminals/terminalProtocol";
import type { TerminalsStore } from "../../lib/terminals/terminalsStore";
import { Dialog } from "../ui/Dialog";
import { DialogHeader } from "../ui/DialogHeader";
import { LazyBoundary } from "../ui/LazyBoundary";
import split from "../ui/SplitDialog.module.css";
import styles from "./TerminalDialog.module.css";
import { preloadTerminalCanvas } from "./terminalPaneLoader";

const loadPanel = () => import("./TerminalView");
const TerminalView = lazy(loadPanel);

export interface TerminalConnectionState {
  connState: Accessor<DaemonConnState>;
  error: Accessor<string | null>;
  reconnecting: Accessor<boolean>;
  reconnectAction: Accessor<ReconnectAction>;
  onRetryConnection: () => void;
  onReload?: () => void;
  offlineHost?: Accessor<OfflineHostPresentation | null>;
  onOpenHosts?: () => void;
}

export interface TerminalDialogProps {
  store: TerminalsStore;
  connection?: TerminalConnectionState | undefined;
  isMobile: boolean;
  motion?: "none" | undefined;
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
    const fromP = live?.value[0] ?? (railCollapsed() ? 0 : 1);
    const fromV = live?.velocity[0] ?? 0;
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
        pose: ([p = toP]) => ({
          transform: `translate3d(${(-((1 - p) * railW)).toFixed(2)}px, 0, 0)`,
        }),
      });
    }
    if (railGlassEl) {
      layers.push({
        el: railGlassEl,
        pose: ([p = toP]) => ({
          transform: `translate3d(${(-((1 - p) * railW)).toFixed(2)}px, 0, 0)`,
        }),
      });
    }
    if (stageEl) {
      layers.push({
        el: stageEl,
        pose: ([p = toP]) => ({ transform: `translate3d(${(p * railW).toFixed(2)}px, 0, 0)` }),
      });
    }
    if (stageCloseEl) {
      layers.push({
        el: stageCloseEl,
        pose: ([p = toP]) => ({ transform: `translate3d(${(-(p * railW)).toFixed(2)}px, 0, 0)` }),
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

  bindObserver(
    () => !props.store.isOpen(),
    () => {
      railMotion.stop();
      unlockXterm();
      setRailGliding(false);
    },
  );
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
  bindObserver(hasTerminals, () => preloadSoon(preloadTerminalCanvas));

  const setChrome = (el: HTMLDivElement) => {
    chromeEl = el;
  };
  const loadingHeader = () => (
    <Show
      when={isSplit()}
      fallback={
        <DialogHeader
          ref={setChrome}
          class={styles.bar}
          title={
            props.signInSession
              ? t("terminals.signIn.title", { label: props.signInSession.label })
              : t("terminals.title")
          }
          titleContent={
            props.signInSession ? (
              <span class={styles.signInBar}>
                <TerminalIcon
                  size={15}
                  strokeWidth={1.85}
                  class={styles.signInIcon ?? ""}
                  aria-hidden="true"
                />
                <span class={styles.signInTitle}>
                  {t("terminals.signIn.title", { label: props.signInSession.label })}
                </span>
              </span>
            ) : undefined
          }
          closeLabel={props.signInSession ? t("terminals.signIn.close") : t("terminals.close")}
          onClose={() => props.onClose()}
        />
      }
    >
      <div class={`${split.headers} ${railCollapsed() ? styles.splitCollapsed : ""}`}>
        <Show when={!railCollapsed()}>
          <div class={split.railHeader}>
            <h2 class={`${split.railTitle} ${styles.railTitle}`}>{t("terminals.title")}</h2>
          </div>
        </Show>
        <DialogHeader
          ref={setChrome}
          class={`${split.paneHeader} ${styles.paneHeader}`}
          title={railCollapsed() ? t("terminals.title") : t("terminals.singleTitle")}
          titleContent={
            railCollapsed() ? undefined : (
              <span class={styles.srOnly}>{t("terminals.singleTitle")}</span>
            )
          }
          closeLabel={t("terminals.close")}
          onClose={() => props.onClose()}
        />
      </div>
    </Show>
  );

  const contentHostId = createMemo(() => {
    const activeId = props.store.activeId();
    if (activeId !== null) return hostIdFromKey(activeId) ?? "";
    return props.store.quickCreateScope()?.hostId ?? "";
  });

  return (
    <Dialog
      when={props.store.isOpen()}
      sheet={props.isMobile}
      surface={isSplit() ? "split" : "opaque"}
      tone="surface"
      motion={props.motion}
      data-terminal-dialog=""
      data-host-id={contentHostId()}
      data-rail-collapsed={isSplit() && railCollapsed() ? "true" : undefined}
      data-rail-gliding={isSplit() && railGliding() ? "true" : undefined}
      expandForKeyboard
      dragHandle={() => chromeEl}
      passKey={(e) => {
        if (isTerminalFocusExitShortcut(e)) return true;
        if (props.signInSession && e.key === "Escape") return false;
        return isTerminalKeyTarget(e);
      }}
      class={`${styles.panel} ${isSplit() ? "" : styles.panelOpaque} ${props.isMobile ? styles.panelSheet : ""}`}
      aria-label={
        props.signInSession
          ? t("terminals.signIn.title", { label: props.signInSession.label })
          : t("terminals.title")
      }
      returnFocus={props.getReturnFocusEl}
      initialFocus={() => (isCoarsePointer() ? null : findInitialFocus(panelEl))}
      ref={(el) => {
        panelEl = el;
      }}
      onClose={() => props.onClose()}
    >
      {(_open) => (
        <LazyBoundary
          title={t("terminals.error.loadTitle")}
          label={t("terminals.loading.list")}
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
