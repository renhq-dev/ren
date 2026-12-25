import {
  createEffect,
  createMemo,
  createSignal,
  createUniqueId,
  on,
  onCleanup,
  onMount,
  Show,
} from "solid-js";
import {
  dismissFloatingNotice,
  focusablesInScope,
  focusFirstAvailable,
} from "../../lib/interaction/focusHandoff";
import { isImeKeyEvent } from "../../lib/interaction/keyGuards";
import { SHADOW_FOCUS_HOST } from "../../lib/interaction/overlay";
import type { RenDaemonClient } from "../../lib/daemon/daemon";
import { createDelayedPending, RECONNECT_NOTICE_DELAY_MS } from "../../lib/pending";
import { createAnimationFrames } from "../../lib/platform/clock";
import { onSurfaceChange } from "../../lib/surface";
import { createKeybarState } from "../../lib/terminals/terminalKeybar";
import { isTerminalFocusExitShortcut, isTerminalShortcut } from "../../lib/interaction/shortcuts";
import {
  attachTerminal,
  createTerminalOwnership,
  createTerminalStream,
  encodeTerminalKey,
  toControlInput,
  type TerminalKey,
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
}

interface PaneNotice {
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
  const hintId = createUniqueId();
  let hostEl!: HTMLDivElement;
  let hintEl: HTMLSpanElement | undefined;
  const offline = createDelayedPending(
    () => props.open && !props.client,
    RECONNECT_NOTICE_DELAY_MS,
  );
  const notice = (): PaneNotice | null => {
    const current = status();
    if (!props.client) {
      return offline() ? { message: "Reconnecting…", busy: true } : null;
    }
    if (current.kind === "error") {
      return {
        message: current.message,
        danger: true,
        action: { label: "Retry", run: () => setAttempt((n) => n + 1) },
      };
    }
    if (current.kind !== "exited" || dismissed() === current) return null;
    return {
      message: "Process exited",
      dismiss: () => setDismissed(current),
    };
  };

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

  createEffect(
    on(
      () => Boolean(props.railGliding),
      (gliding, wasGliding) => {
        if (!gliding && wasGliding) scheduleFit();
      },
      { defer: true },
    ),
  );

  createEffect(() => {
    const textarea = renderer()?.term.textarea;
    if (!textarea) return;
    textarea.setAttribute("aria-label", props.label);
    if (hintEl) {
      hintEl.textContent = escapeCloses()
        ? "Press Control+Shift+Escape or F6 to leave the terminal, or Escape to close."
        : "Press Control+Shift+Escape or F6 to leave the terminal, or Control+backtick to close.";
    }
  });

  const reveal = () => {
    const term = renderer()?.term;
    if (!term || revealed()) return;
    term.write("", () => frames.replace(() => setRevealed(true)));
  };

  createEffect(() => {
    const kind = status().kind;
    if (kind === "exited" || kind === "error") reveal();
  });

  createEffect(() => {
    const term = renderer()?.term;
    if (term) term.options.disableStdin = !isLive();
  });

  createEffect(
    on(
      () => props.keybar,
      (shown) => {
        if (!shown) keys.disarmCtrl();
      },
      { defer: true },
    ),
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
          <LoadingPane class={styles.replay} label="Loading terminal" />
        </Show>
        <div class={`${styles.notices} ${styles.paneNotices}`}>
          <Show when={notice()}>
            {(current) => (
              <FloatingNotice
                danger={current().danger}
                busy={current().busy}
                onDismiss={current().dismiss}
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
                          aria-label="Dismiss notice"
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
