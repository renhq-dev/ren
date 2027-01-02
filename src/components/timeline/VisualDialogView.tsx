import { ownedRef } from "../../lib/ownedRef";
import {
  createMemo,
  createSignal,
  Match,
  onCleanup,
  onSettled,
  Show,
  Switch,
  untrack,
  type Accessor,
} from "solid-js";
import { reportActionFailure } from "../../lib/actionFailure";
import { t } from "../../lib/i18n/runtime";
import { announcePolite } from "../../lib/interaction/liveAnnouncement";
import { topModalPanel } from "../../lib/interaction/overlay";
import { openExternalUrl } from "../../lib/links";
import { attachScrollFade } from "../../lib/motion/scrollFade";
import { copyText } from "../../lib/platform/clipboard";
import { prefersMoreContrast } from "../../lib/platform/media";
import { visualFrameSrc } from "../../lib/visuals/visualDocs";
import {
  bindVisualFrameTheme,
  createVisualDialogMessageSession,
  createVisualRevealGate,
  type VisualDialogTarget,
} from "../../lib/visuals/visualInteract";
import { visualDocs, type VisualDoc } from "../../lib/visuals/visualStore";
import { readBlackVisualThemeVars } from "../../lib/visuals/visualTheme";
import { LoadingPane, MessagePane, PaneAction } from "../ui/EmptyPane";
import { VisualShadow } from "./VisualShadow";
import styles from "./VisualDialog.module.css";

interface VisualDialogFrameProps {
  target: VisualDialogTarget;
  panelEl: Accessor<HTMLDivElement | undefined>;
  onInteractiveChange?: (interactive: boolean) => void;
  onClose: () => void;
  onAddDraft: (text: string) => void;
}

function VisualDialogFrame(props: VisualDialogFrameProps) {
  const frameToken = crypto.randomUUID();
  const remoteSource = () =>
    props.target.hostId
      ? { hostId: props.target.hostId, readFile: props.target.readFile ?? null }
      : null;
  const isRemote = () => Boolean(props.target.hostId);
  const [ready, setReady] = createSignal(false);
  const [trusted, setTrusted] = createSignal(false);
  const [mounted, setMounted] = createSignal(false);
  const [frameFocusVisible, setFrameFocusVisible] = createSignal(false);
  const interactive = createMemo(() => ready() && trusted());
  const [doc, setDoc] = createSignal<string | null | undefined>(
    untrack(() =>
      visualDocs.cached(
        props.target.path,
        frameToken,
        props.target.hostId,
        readBlackVisualThemeVars(document, { highContrast: prefersMoreContrast() }),
      ),
    ) ?? undefined,
  );

  let frameEl: HTMLIFrameElement | undefined;
  let messageBound = false;
  let disposed = false;
  let tabFocusPending = false;
  let tabFocusTimer = 0;
  let docLoad = new AbortController();

  const clearTabFocusPending = () => {
    tabFocusPending = false;
    if (tabFocusTimer) {
      window.clearTimeout(tabFocusTimer);
      tabFocusTimer = 0;
    }
  };

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key !== "Tab" && event.key !== "F6") return;
    clearTabFocusPending();
    tabFocusPending = true;
    tabFocusTimer = window.setTimeout(() => {
      tabFocusPending = false;
      tabFocusTimer = 0;
    }, 0);
  };

  const onPointerDown = () => {
    clearTabFocusPending();
  };

  const onWindowBlur = () => {
    if (frameEl && document.activeElement === frameEl) {
      if (tabFocusPending || frameEl.matches(":focus-visible")) {
        setFrameFocusVisible(true);
      }
      clearTabFocusPending();
      return;
    }
    setFrameFocusVisible(false);
  };

  const onDocumentFocus = (event: FocusEvent) => {
    if (frameEl && event.target === frameEl) {
      if (tabFocusPending || frameEl.matches(":focus-visible")) {
        setFrameFocusVisible(true);
      }
      clearTabFocusPending();
      return;
    }
    setFrameFocusVisible(false);
  };

  const loadDoc = (force = false) => {
    docLoad.abort();
    docLoad = new AbortController();
    setReady(false);
    setDoc(undefined);
    void visualDocs
      .load(
        props.target.path,
        frameToken,
        docLoad.signal,
        remoteSource(),
        readBlackVisualThemeVars(document, { highContrast: prefersMoreContrast() }),
        force,
      )
      .then((html) => {
        if (!disposed) setDoc(html);
      });
  };

  const revealGate = createVisualRevealGate(() => {
    if (!disposed) setReady(true);
  });

  const session = createVisualDialogMessageSession(frameToken, () => frameEl?.contentWindow, {
    onReady: revealGate.reveal,
    onCopyText: (text) => {
      void copyText(text).then(
        (copied) => {
          if (copied) announcePolite(t("common.actions.copied"));
          else reportActionFailure(t("timeline.row.couldNotCopy"));
        },
        () => reportActionFailure(t("timeline.row.couldNotCopy")),
      );
    },
    onOpenUrl: (url) => {
      openExternalUrl(url);
    },
    onAddDraft: (text) => {
      props.onAddDraft(text);
    },
    onFocusVisibleChange: (focused) => {
      setFrameFocusVisible(focused && document.activeElement === frameEl);
    },
    onEscape: () => {
      const top = topModalPanel();
      if (top && top !== props.panelEl()) return;
      if (top) {
        document.dispatchEvent(
          new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
        );
      } else {
        props.onClose();
      }
    },
  });

  const onMessage = (event: MessageEvent) => {
    session.handleMessage(event);
    setTrusted(session.isTrusted());
  };

  bindVisualFrameTheme({ frameToken, trusted, frame: () => frameEl?.contentWindow });
  onSettled(() => {
    window.addEventListener("message", onMessage);
    window.addEventListener("blur", onWindowBlur);
    document.addEventListener("keydown", onKeyDown, true);
    document.addEventListener("pointerdown", onPointerDown, true);
    document.addEventListener("focus", onDocumentFocus, true);
    messageBound = true;
    setMounted(true);

    if (doc() === undefined) {
      loadDoc();
    }
  });

  onCleanup(() => {
    disposed = true;
    clearTabFocusPending();
    docLoad.abort();
    if (messageBound) {
      window.removeEventListener("message", onMessage);
      window.removeEventListener("blur", onWindowBlur);
      document.removeEventListener("keydown", onKeyDown, true);
      document.removeEventListener("pointerdown", onPointerDown, true);
      document.removeEventListener("focus", onDocumentFocus, true);
      messageBound = false;
    }
    revealGate.dispose();
  });

  const title = () => props.target.title || t("timeline.visual.title");

  return (
    <div class={styles.canvas}>
      <Show when={!ready() && !(isRemote() && doc() === null)}>
        <LoadingPane class={styles.pending} label={t("timeline.visual.loading")} />
      </Show>
      <Show when={isRemote() && doc() === null}>
        <MessagePane
          error
          title={t("timeline.visual.loadErrorTitle")}
          detail={t("timeline.visual.loadErrorDetail")}
        >
          <PaneAction onClick={() => loadDoc(true)}>{t("ui.actions.retry")}</PaneAction>
        </MessagePane>
      </Show>
      <Show when={mounted() && doc() !== undefined && !(isRemote() && doc() === null)}>
        <iframe
          ref={ownedRef((el) => {
            frameEl = el;
            const clearFallback = revealGate.onFrameMount(untrack(doc) !== null);
            return () => {
              if (frameEl === el) frameEl = undefined;
              clearFallback();
            };
          })}
          class={`${styles.frame} ${ready() ? styles.frameReady : ""}`}
          title={title()}
          src={
            !isRemote() && untrack(doc) === null
              ? visualFrameSrc(
                  untrack(() => props.target.path),
                  frameToken,
                )
              : undefined
          }
          srcdoc={untrack(doc) ?? undefined}
          sandbox="allow-scripts"
          tabindex={interactive() ? 0 : -1}
          inert={!interactive()}
          data-focus-visible={frameFocusVisible() ? "true" : undefined}
          onBlur={() => setFrameFocusVisible(false)}
          onLoad={() => {
            session.onFrameLoad();
            const isTrusted = session.isTrusted();
            setTrusted(isTrusted);
            if (!isTrusted) setFrameFocusVisible(false);
            revealGate.reveal();
          }}
        />
      </Show>
    </div>
  );
}

export default function VisualDialogView(props: VisualDialogFrameProps) {
  const remoteSource = () =>
    props.target.hostId
      ? { hostId: props.target.hostId, readFile: props.target.readFile ?? null }
      : null;
  const [entry, setEntry] = createSignal<VisualDoc | null | undefined>(
    untrack(() => visualDocs.peek(props.target.path, props.target.hostId).doc),
  );
  const docLoad = new AbortController();
  let bodyEl: HTMLDivElement | undefined;

  onSettled(() => {
    const cached = entry();
    if (cached !== undefined) {
      if (cached !== null) props.onInteractiveChange?.(!cached.visual);
      return;
    }
    void visualDocs.fetchDoc(props.target.path, docLoad.signal, remoteSource()).then((next) => {
      if (!docLoad.signal.aborted) {
        setEntry(next);
        if (next !== null) props.onInteractiveChange?.(!next.visual);
      }
    });
  });

  onCleanup(() => docLoad.abort());

  return (
    <div class={styles.bodyFrame} data-host-id={props.target.hostId ?? ""}>
      <Switch fallback={<LoadingPane label={t("timeline.visual.loading")} />}>
        <Match when={entry()?.visual}>
          {(visual) => (
            <div
              ref={(el) => {
                bodyEl = el;
              }}
              class={styles.body}
            >
              <VisualShadow
                class={styles.shadowHost}
                ref={ownedRef((contentEl) => {
                  const fade =
                    bodyEl &&
                    attachScrollFade(bodyEl, {
                      contentEl,
                      focusLabel: () => t("timeline.visual.title"),
                    });
                  return () => fade?.stop();
                })}
                visual={visual()}
                onAddDraft={props.onAddDraft}
              />
            </div>
          )}
        </Match>
        <Match when={entry() !== undefined}>
          <VisualDialogFrame
            target={props.target}
            panelEl={props.panelEl}
            onClose={props.onClose}
            onAddDraft={props.onAddDraft}
          />
        </Match>
      </Switch>
    </div>
  );
}
