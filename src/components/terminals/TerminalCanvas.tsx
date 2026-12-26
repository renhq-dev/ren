import {
  createEffect,
  createMemo,
  createSignal,
  createUniqueId,
  onCleanup,
  onMount,
  Show,
} from "solid-js";
import {
  dismissFloatingNotice,
  dismissSwipedFloatingNotice,
  focusablesInScope,
  focusFirstAvailable,
} from "../../lib/interaction/focusHandoff";
import { isImeKeyEvent } from "../../lib/interaction/inputGuards";
import { SHADOW_FOCUS_HOST } from "../../lib/interaction/overlay";
import { bindObserver } from "../../lib/interaction/reactive";
import { t } from "../../lib/i18n/runtime";
import type { RenDaemonClient } from "../../lib/daemon/daemon";
import { createDelayedPending, RECONNECT_NOTICE_DELAY_MS } from "../../lib/pending";
import { createPresenceValue, PRESENCE_EXIT_MS } from "../../lib/motion/presence";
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
} from "../../lib/terminals/terminalProtocol";
import {
  bindTouchScroll,
  loadTerminalRenderer,
  type TerminalRenderer,
} from "../../lib/terminals/terminalRenderer";
import { NoticeDismiss } from "../ui/Callout";
import { FloatingNotice, LoadingPane, NoticeAction } from "../ui/States";
import { TerminalKeybar } from "./TerminalKeybar";
import styles from "./TerminalDialog.module.css";

interface TerminalCanvasProps {
  open: boolean;
  client: RenDaemonClient | null;
  terminalId: string;
  label: string;
  keybar: boolean;
  autofocus: boolean;
  autofocusOrigin?: Element | null;
  escapeCloses?: boolean;
  railGliding?: boolean;
  onExitFocus?: () => void;
  onFocusChange?: (focused: boolean) => void;
  onPaneNotice?: (notice: TerminalPaneNotice | null) => void;
}

interface StandaloneNotice {
  message: string;
  danger?: boolean;
  busy?: boolean;
  action?: { label: string; run: () => void };
  dismiss?: () => void;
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
  const frames = createAnimationFrames();
  const [renderer, setRenderer] = createSignal<TerminalRenderer>();
  const [dismissed, setDismissed] = createSignal<TerminalStatus | null>(null);
  const [attempt, setAttempt] = createSignal(0);
  const [revealed, setRevealed] = createSignal(false);
  const keys = createKeybarState();
  const autofocus = createMemo(() => props.autofocus);
  const autofocusOrigin = createMemo(() => props.autofocusOrigin ?? null);
  const escapeCloses = createMemo(() => Boolean(props.escapeCloses));
  const onExitFocus = createMemo(() => props.onExitFocus);
  const onFocusChange = createMemo(() => props.onFocusChange);
  const hosted = createMemo(() => Boolean(props.onPaneNotice));
  const hintId = createUniqueId();
  let hostEl!: HTMLDivElement;
  let hintEl: HTMLSpanElement | undefined;
  const offline = createDelayedPending(
    () => !hosted() && props.open && !props.client,
    RECONNECT_NOTICE_DELAY_MS,
  );
  const send = (message: Parameters<RenDaemonClient["sendTerminalInput"]>[1]) => {
    try {
      props.client?.sendTerminalInput(props.terminalId, message);
    } catch {
      return;
    }
  };
  const ownership = createTerminalOwnership(send);
  const stream = createTerminalStream({
    open: () => props.open,
    client: () => props.client,
    screen: () => renderer()?.term,
    attempt,
    attach: (client, term, onStatus) => {
      ownership.attach({ rows: term.rows, cols: term.cols }, { foreground: document.hasFocus() });
      const offSurface = onSurfaceChange(() => ownership.palette());
      const detach = attachTerminal({
        client: {
          observeTerminal: (terminalId, receive, options) =>
            client.observeTerminal(
              terminalId,
              (event) => {
                receive(event);
                if (event.type === "output" || event.replay.type === "end") reveal();
              },
              options,
            ),
        },
        terminalId: props.terminalId,
        screen: term,
        onStatus,
      });
      return () => {
        offSurface();
        detach();
      };
    },
  });
  const status = stream.status;
  const isLive = stream.live;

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
  createTerminalPaneNoticeSync(paneNotice, () => props.onPaneNotice);

  const standaloneNotice = createMemo<StandaloneNotice | null>(() => {
    if (hosted()) return null;
    if (!props.client) {
      return offline() ? { message: t("chrome.notice.reconnecting"), busy: true } : null;
    }
    const current = paneNotice();
    if (!current) return null;
    if (current.kind === "error") {
      return {
        message: current.message,
        danger: true,
        ...(current.retry
          ? { action: { label: t("terminals.actions.retry"), run: current.retry } }
          : {}),
      };
    }
    return {
      message: current.message,
      ...(current.dismiss ? { dismiss: current.dismiss } : {}),
    };
  });
  const standalonePresence = createPresenceValue(standaloneNotice, PRESENCE_EXIT_MS);
  const onStandaloneDismiss = createMemo<((noticeEl?: HTMLElement) => void) | undefined>(() => {
    const dismiss = standalonePresence.value()?.dismiss;
    if (!dismiss) return undefined;
    return (el) => {
      const exit = onExitFocus();
      dismissSwipedFloatingNotice(el, dismiss, (scope) => {
        if (exit) exit();
        else if (scope) focusFirstAvailable(focusablesInScope(scope));
      });
    };
  });

  let frame = 0;
  let lastFitWidth = 0;
  let lastFitHeight = 0;
  const runFit = () => {
    const created = renderer();
    const width = hostEl.clientWidth;
    const height = hostEl.clientHeight;
    if (!created || width === 0 || height === 0) return;
    if (width === lastFitWidth && height === lastFitHeight) return;
    lastFitWidth = width;
    lastFitHeight = height;
    created.fit.fit();
    ownership.layout({ rows: created.term.rows, cols: created.term.cols });
  };
  const scheduleFit = () => {
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(() => {
      frame = 0;
      if (props.railGliding) return;
      runFit();
    });
  };

  onMount(() => {
    const created = props.createRenderer(hostEl);
    const { term } = created;
    setRenderer(created);

    term.attachCustomKeyEventHandler((e) => {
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
      return isLive() || (e.key !== "Escape" && e.key !== "Tab");
    });
    term.onData((typed) => {
      if (!isLive()) return;
      if (created.isQueryReply()) {
        send({ type: "query_reply", data: typed });
        return;
      }
      const controlled = keys.consumeCtrl(typed);
      ownership.input();
      send({ type: "input", data: controlled ? toControlInput(typed) : typed });
    });
    const onTermFocus = () => {
      ownership.focus();
      onFocusChange()?.(true);
    };
    const onTermBlur = () => {
      onFocusChange()?.(false);
    };
    term.textarea?.addEventListener("focus", onTermFocus);
    term.textarea?.addEventListener("blur", onTermBlur);
    if (term.textarea) {
      const hint = document.createElement("span");
      hint.id = hintId;
      hint.className = "ren-xterm-hint";
      const root = term.textarea.getRootNode();
      if (root instanceof ShadowRoot) root.append(hint);
      else hostEl.append(hint);
      hintEl = hint;
      term.textarea.setAttribute("aria-describedby", hintId);
    }

    const resizeObserver = new ResizeObserver(scheduleFit);
    resizeObserver.observe(hostEl);
    const unbindTouchScroll = bindTouchScroll(term, hostEl);

    const focusFrame = requestAnimationFrame(() => {
      if (!autofocus()) return;
      const active = document.activeElement;
      const dialog = hostEl.closest('[role="dialog"]');
      const origin = autofocusOrigin();
      const canSteal =
        !active ||
        active === document.body ||
        active === dialog ||
        hostEl.contains(active) ||
        (origin !== null && active === origin);
      if (canSteal) term.focus();
    });

    onCleanup(() => {
      cancelAnimationFrame(focusFrame);
      cancelAnimationFrame(frame);
      term.textarea?.removeEventListener("focus", onTermFocus);
      term.textarea?.removeEventListener("blur", onTermBlur);
      onFocusChange()?.(false);
      hintEl?.remove();
      hintEl = undefined;
      resizeObserver.disconnect();
      unbindTouchScroll();
      created.dispose();
    });
  });

  bindObserver(() => !props.railGliding, scheduleFit, { defer: true });

  createEffect(() => {
    const textarea = renderer()?.term.textarea;
    if (!textarea) return;
    textarea.setAttribute("aria-label", props.label);
    if (hintEl) {
      hintEl.textContent = escapeCloses()
        ? t("terminals.canvas.hintEscapeCloses")
        : t("terminals.canvas.hintDefault");
    }
  });

  const reveal = () => {
    const term = renderer()?.term;
    if (!term || revealed()) return;
    term.write("", () => frames.replace(() => setRevealed(true)));
  };

  bindObserver(
    () => (status().kind === "exited" || status().kind === "error" ? renderer()?.term : null),
    reveal,
  );

  createEffect(() => {
    const term = renderer()?.term;
    if (term) term.options.disableStdin = !isLive();
  });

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
    <>
      <div class={styles.screen}>
        <div
          ref={(el) => {
            hostEl = el;
          }}
          class={`${styles.xterm} ${revealed() ? "" : styles.xtermPending}`}
          data-selectable="true"
          data-terminal-keys={isLive() ? "" : undefined}
          {...{ [SHADOW_FOCUS_HOST]: "" }}
        />
        <Show when={!revealed()}>
          <LoadingPane class={styles.replay} label={t("terminals.loading.single")} />
        </Show>
        <Show when={!hosted()}>
          <div class={styles.notices}>
            <Show when={standalonePresence.value()}>
              {(current) => (
                <FloatingNotice
                  danger={current().danger}
                  busy={current().busy}
                  state={standalonePresence.visible() ? "open" : "closed"}
                  animated={standalonePresence.animated()}
                  inert={standalonePresence.exiting()}
                  onDismiss={onStandaloneDismiss()}
                  action={
                    <>
                      <Show when={current().action}>
                        {(action) => (
                          <NoticeAction danger={current().danger} onClick={() => action().run()}>
                            {action().label}
                          </NoticeAction>
                        )}
                      </Show>
                      <Show when={current().dismiss}>
                        {(dismiss) => (
                          <NoticeDismiss
                            aria-label={t("terminals.actions.dismissNotice")}
                            onClick={(e) => {
                              const exit = onExitFocus();
                              dismissFloatingNotice(e, dismiss(), (scope) => {
                                if (exit) exit();
                                else if (scope) focusFirstAvailable(focusablesInScope(scope));
                              });
                            }}
                          />
                        )}
                      </Show>
                    </>
                  }
                >
                  {current().message}
                </FloatingNotice>
              )}
            </Show>
          </div>
        </Show>
      </div>
      <Show when={props.keybar}>
        <TerminalKeybar
          state={keys}
          disabled={!isLive()}
          onKey={pressKey}
          onPaste={(text) => renderer()?.term.paste(text)}
          onDone={() => renderer()?.term.focus()}
        />
      </Show>
    </>
  );
}
