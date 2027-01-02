import type { RawIdInput } from "../../lib/daemon/hostRef";
import { observeSize } from "../../lib/motion/observeSize";
import { createMemo, createSignal, createUniqueId, onSettled, Show, untrack } from "solid-js";
import { isImeKeyEvent } from "../../lib/interaction/inputGuards";
import { SHADOW_FOCUS_HOST } from "../../lib/interaction/overlay";
import { bindEvent, bindObserver } from "../../lib/interaction/reactive";
import { t } from "../../lib/i18n/runtime";
import type { RenDaemonClient } from "../../lib/daemon/daemon";
import { createAnimationFrames } from "../../lib/platform/clock";
import { onSurfaceChange } from "../../lib/surface";
import { createKeybarState } from "../../lib/terminals/terminalKeybar";
import { isTerminalFocusExitShortcut, isTerminalShortcut } from "../../lib/interaction/shortcuts";
import {
  attachTerminal,
  createTerminalOwnership,
  createTerminalPaneNoticeSync,
  createTerminalStream,
  encodeTerminalKey,
  toControlInput,
  type TerminalKey,
  type TerminalPaneNotice,
  type TerminalStatus,
  type TerminalStartup,
} from "../../lib/terminals/terminalProtocol";
import {
  bindTouchScroll,
  bindTerminalOptions,
  createTerminalFitController,
  loadTerminalRenderer,
  observeDevicePixelRatio,
  type TerminalRenderer,
} from "../../lib/terminals/terminalRenderer";
import { Pill } from "../ui/Pill";
import { LoadingPane } from "../ui/EmptyPane";
import { TerminalKeybar } from "./TerminalKeybar";
import styles from "./TerminalDialog.module.css";

interface TerminalCanvasProps {
  open: boolean;
  active?: boolean;
  client: RenDaemonClient | null;
  terminalId: RawIdInput;
  label: string;
  startup?: TerminalStartup | undefined;
  onStartupStatus?: (status: TerminalStatus) => void;
  keybar: boolean;
  autofocus: boolean;
  autofocusOrigin?: Element | null;
  escapeCloses?: boolean;
  railGliding?: boolean;
  onExitFocus?: () => void;
  onFocusChange?: (focused: boolean) => void;
  onPaneNotice?: (notice: TerminalPaneNotice | null) => void;
}

type CreateRenderer = Awaited<ReturnType<typeof loadTerminalRenderer>>;

export async function loadTerminalCanvas() {
  const createRenderer = await loadTerminalRenderer();
  return {
    default: (props: TerminalCanvasProps) => (
      <TerminalScreen {...props} createRenderer={createRenderer} />
    ),
  };
}

function TerminalScreen(props: TerminalCanvasProps & { createRenderer: CreateRenderer }) {
  const revealFrames = createAnimationFrames();
  const focusFrames = createAnimationFrames();
  const [renderer, setRenderer] = createSignal<TerminalRenderer>();
  const [dismissed, setDismissed] = createSignal<TerminalStatus | null>(null);
  const [attempt, setAttempt] = createSignal(0);
  const [revealed, setRevealed] = createSignal(false);
  const keys = createKeybarState();
  const active = createMemo(() => props.active ?? true);
  const autofocus = createMemo(() => props.autofocus);
  const autofocusOrigin = createMemo(() => props.autofocusOrigin ?? null);
  const escapeCloses = createMemo(() => Boolean(props.escapeCloses));
  const onExitFocus = createMemo(() => props.onExitFocus);
  const onFocusChange = createMemo(() => props.onFocusChange);
  const hintId = createUniqueId();
  let hostEl: HTMLDivElement | undefined;
  const [hintEl, setHintEl] = createSignal<HTMLSpanElement>();
  const terminalId = createMemo(() => props.terminalId);
  const startup = createMemo(() => props.startup);
  const onStartupStatus = createMemo(() => props.onStartupStatus);
  const client = createMemo(() => (startup()?.kind === "creating" ? null : props.client));
  const inputQueue = createMemo(() => {
    const start = startup();
    return props.open && props.client && start && start.kind !== "failed" ? start.input : null;
  });
  const queued = createMemo(() => inputQueue()?.count() ?? 0);
  const send = (message: Parameters<RenDaemonClient["sendTerminalInput"]>[1]) => {
    try {
      client()?.sendTerminalInput(terminalId(), message);
    } catch {
      return;
    }
  };
  const ownership = createTerminalOwnership(send);
  let paletteDirty = false;
  let needsInitialClaim = false;
  let needsViewerReclaim = false;
  let suppressNextFocusClaim = false;
  let textareaFocused = false;
  const connection = createMemo(() => {
    const host = client();
    return host ? { host, id: terminalId() } : null;
  });
  const stream = createTerminalStream({
    open: () => props.open,
    client: connection,
    screen: () => renderer()?.term,
    attempt,
    attach: ({ host, id }, term, onStatus) => {
      const isActive = untrack(active);
      const foreground = isActive && document.hasFocus();
      paletteDirty = false;
      needsInitialClaim = !foreground && !isActive;
      needsViewerReclaim = !foreground;
      ownership.attach({ rows: term.rows, cols: term.cols }, { foreground });
      const offSurface = onSurfaceChange(() => {
        if (untrack(active)) ownership.palette();
        else paletteDirty = true;
      });
      const initialDetach = attachTerminal({
        client: {
          observeTerminal: (terminalId, receive, options) =>
            host.observeTerminal(
              terminalId,
              (event) => {
                receive(event);
                if (event.type === "output" || event.replay.type === "end") reveal();
              },
              options,
            ),
        },
        terminalId: id,
        screen: term,
        onStatus,
      });
      return () => {
        needsInitialClaim = false;
        offSurface();
        initialDetach();
      };
    },
  });
  const status = stream.status;
  const isLive = stream.live;
  const streamReady = () => isLive() || inputQueue() !== null;
  const acceptsInput = () => active() && streamReady();
  bindObserver(status, (current) => {
    if (startup()?.kind !== "attaching" || current.kind === "attaching") return;
    if (isLive()) {
      for (const data of inputQueue()?.drain() ?? []) {
        ownership.input();
        send({ type: "input", data });
      }
    }
    onStartupStatus()?.(current);
  });

  const paneNotice = createMemo<TerminalPaneNotice | null>(() => {
    if (!props.client) return null;
    const current = status();
    if (current.kind === "error") {
      return {
        kind: "error",
        message: current.message,
        retry: () => setAttempt((n) => n + 1),
      };
    }
    if (current.kind !== "exited" || dismissed() === current) return null;
    return {
      kind: "exited",
      message: t("terminals.canvas.processExited"),
      dismiss: () => setDismissed(current),
    };
  });
  createTerminalPaneNoticeSync(
    () => (active() ? paneNotice() : null),
    () => (active() ? props.onPaneNotice : undefined),
  );

  const fitController = createTerminalFitController({
    getHost: () => hostEl,
    getRenderer: renderer,
    isActive: active,
    isRailGliding: () => Boolean(props.railGliding),
    onLayout: (size, layoutOptions) => ownership.layout(size, layoutOptions),
  });

  const claimActiveOwnership = () => {
    needsInitialClaim = false;
    needsViewerReclaim = false;
    paletteDirty = false;
    if (!fitController.syncBeforeClaim()) ownership.focus();
  };

  const focusTerminal = (options?: { localReveal?: boolean }): boolean => {
    if (!untrack(active) || !untrack(autofocus)) return true;
    const host = hostEl;
    const term = untrack(renderer)?.term;
    if (!host || !term) return false;
    const current = document.activeElement;
    const dialog = host.closest('[role="dialog"]');
    const origin = untrack(autofocusOrigin);
    const canSteal =
      !current ||
      current === document.body ||
      current === dialog ||
      host.contains(current) ||
      (origin !== null && current === origin);
    if (!canSteal) return false;
    if (options?.localReveal) {
      suppressNextFocusClaim = true;
      try {
        term.focus();
      } finally {
        suppressNextFocusClaim = false;
      }
    } else {
      term.focus();
    }
    return true;
  };

  onSettled(() => {
    const host = hostEl;
    if (!host) return undefined;
    const created = props.createRenderer(host, {
      active: untrack(active),
      onMetricsChange: fitController.onMetricsChange,
    });
    const { term } = created;
    fitController.seed(host);
    setRenderer(created);
    if (startup()) setRevealed(true);

    term.attachCustomKeyEventHandler((e) => {
      if (!untrack(active)) return false;
      if (isImeKeyEvent(e)) return true;
      if (isTerminalFocusExitShortcut(e)) {
        if (e.type === "keydown" && !e.repeat) {
          e.preventDefault();
          e.stopPropagation();
          onExitFocus()?.();
        }
        return false;
      }
      if (isTerminalShortcut(e)) return false;
      if (
        escapeCloses() &&
        e.key === "Escape" &&
        !e.ctrlKey &&
        !e.metaKey &&
        !e.altKey &&
        !e.shiftKey
      ) {
        return false;
      }
      return acceptsInput() || (e.key !== "Escape" && e.key !== "Tab");
    });
    term.onData((typed) => {
      if (created.isQueryReply()) {
        if (isLive()) send({ type: "query_reply", data: typed });
        return;
      }
      if (!acceptsInput()) return;
      const data = keys.consumeCtrl(typed) ? toControlInput(typed) : typed;
      if (!isLive()) {
        inputQueue()?.push(data);
        return;
      }
      if (needsViewerReclaim) claimActiveOwnership();
      else ownership.input();
      send({ type: "input", data });
    });
    const onTermFocus = () => {
      if (!untrack(active)) return;
      textareaFocused = true;
      if (!suppressNextFocusClaim) claimActiveOwnership();
      onFocusChange()?.(true);
    };
    const onTermBlur = () => {
      textareaFocused = false;
      if (!untrack(active)) return;
      onFocusChange()?.(false);
    };
    term.textarea?.addEventListener("focus", onTermFocus);
    term.textarea?.addEventListener("blur", onTermBlur);
    let hintNode: HTMLSpanElement | undefined;
    if (term.textarea) {
      const hint = document.createElement("span");
      hint.id = hintId;
      hint.className = "ren-xterm-hint";
      const root = term.textarea.getRootNode();
      if (root instanceof ShadowRoot) root.append(hint);
      else host.append(hint);
      hintNode = hint;
      setHintEl(hint);
      term.textarea.setAttribute("aria-describedby", hintId);
    }

    const stopResize = observeSize([host], fitController.onResize, { immediate: false });
    const stopDpr = observeDevicePixelRatio(
      host.ownerDocument.defaultView,
      fitController.onMetricsChange,
    );
    const unbindTouchScroll = bindTouchScroll(term, host);

    if (untrack(active)) {
      if (startup()) {
        if (!focusTerminal()) focusFrames.replace(() => void focusTerminal());
      } else {
        focusFrames.replace(() => void focusTerminal());
      }
    }

    return () => {
      focusFrames.cancel();
      fitController.cancel();
      term.textarea?.removeEventListener("focus", onTermFocus);
      term.textarea?.removeEventListener("blur", onTermBlur);
      if (untrack(active)) onFocusChange()?.(false);
      hintNode?.remove();
      setHintEl(undefined);
      stopResize();
      stopDpr();
      unbindTouchScroll();
      created.dispose();
    };
  });

  bindEvent(
    () => (typeof window !== "undefined" ? window : null),
    "blur",
    () => {
      needsViewerReclaim = true;
    },
  );

  bindEvent(
    () => (typeof window !== "undefined" ? window : null),
    "focus",
    () => {
      if (!needsViewerReclaim || !untrack(active) || !textareaFocused) return;
      const host = hostEl;
      if (!host || document.activeElement !== host) return;
      claimActiveOwnership();
    },
  );

  let activatedOnce = false;
  bindObserver(active, () => {
    if (activatedOnce) {
      const initialClaim = needsInitialClaim && document.hasFocus();
      const reclaim = needsViewerReclaim || initialClaim;
      const fitScheduled = fitController.onReveal({ reclaim });
      if (fitScheduled && reclaim) {
        needsInitialClaim = false;
        needsViewerReclaim = false;
        paletteDirty = false;
      } else if (paletteDirty && !reclaim) {
        paletteDirty = false;
        ownership.palette();
      }
      const localReveal = !reclaim || fitScheduled;
      const focused = focusTerminal({ localReveal });
      if (needsViewerReclaim && (initialClaim || !untrack(autofocus))) claimActiveOwnership();
      if (!focused) {
        focusFrames.replace(() => void focusTerminal({ localReveal: localReveal || initialClaim }));
      }
    }
    activatedOnce = true;
    return () => {
      focusFrames.cancel();
      fitController.onHide();
      keys.disarmCtrl();
      textareaFocused = false;
      const host = hostEl;
      const term = untrack(renderer)?.term;
      if (host && document.activeElement === host) term?.textarea?.blur();
    };
  });

  bindObserver(() => !props.railGliding, fitController.onGlideSettle, { defer: true });

  bindTerminalOptions({
    renderer,
    hintEl,
    label: () => props.label,
    escapeCloses,
    acceptsStreamData: streamReady,
    active,
  });
  const reveal = () => {
    const term = renderer()?.term;
    if (!term || revealed()) return;
    term.write("", () => revealFrames.replace(() => setRevealed(true)));
  };

  bindObserver(
    () => (status().kind === "exited" || status().kind === "error" ? renderer()?.term : null),
    reveal,
  );

  bindObserver(
    () => !props.keybar,
    () => {
      keys.disarmCtrl();
    },
    { defer: true },
  );

  const pressKey = (key: TerminalKey) => {
    const term = renderer()?.term;
    if (!term) return;
    const data = encodeTerminalKey(key, {
      ctrl: keys.ctrl(),
      applicationCursor: term.modes.applicationCursorKeysMode,
    });
    keys.disarmCtrl();
    term.input(data);
  };

  return (
    <div
      class={`${styles.canvasSlot} ${active() ? "" : styles.canvasHidden}`}
      aria-hidden={!active() ? "true" : undefined}
      inert={!active()}
    >
      <div class={styles.screen}>
        <div
          ref={(el) => {
            hostEl = el;
          }}
          class={`${styles.xterm} ${active() && !revealed() ? styles.xtermPending : ""}`}
          translate="no"
          data-selectable="true"
          data-terminal-keys={acceptsInput() ? "" : undefined}
          {...{ [SHADOW_FOCUS_HOST]: active() ? "" : undefined }}
        />
        <Show when={active() && queued()}>
          {(count) => (
            <Pill tone="accent" class={styles.queued}>
              {t("terminals.loading.queued", { count: count() })}
            </Pill>
          )}
        </Show>
        <Show when={active() && !revealed()}>
          <LoadingPane class={styles.replay} label={t("terminals.loading.single")} />
        </Show>
      </div>
      <Show when={props.keybar}>
        <TerminalKeybar
          state={keys}
          disabled={!acceptsInput()}
          onKey={pressKey}
          onPaste={(text) => renderer()?.term.paste(text)}
          onDone={() => renderer()?.term.focus()}
        />
      </Show>
    </div>
  );
}
