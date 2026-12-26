import {
  createEffect,
  createMemo,
  createSignal,
  Match,
  onCleanup,
  onMount,
  Show,
  Switch,
  untrack,
  type Accessor,
} from "solid-js";
import LayoutPanelTop from "lucide-solid/icons/layout-panel-top";
import { reportActionFailure } from "../../lib/actionFailure";
import { t } from "../../lib/i18n/runtime";
import { announcePolite } from "../../lib/interaction/liveAnnouncement";
import { copyText } from "../../lib/platform/clipboard";
import { openExternalUrl } from "../../lib/links";
import { topModalPanel } from "../../lib/interaction/overlay";
import {
  attachScrollFade,
  bindScrollFadeRefresh,
  type ScrollFadeHandle,
} from "../../lib/motion/scrollFade";
import { surface } from "../../lib/surface";
import { visualFrameSrc } from "../../lib/visuals/visualDocs";
import { readBlackVisualThemeVars } from "../../lib/visuals/visualTheme";
import { visualDocs, type VisualDoc } from "../../lib/visuals/visualStore";
import {
  addVisualDraft,
  clampVisualHeight,
  createVisualDialogMessageSession,
  createVisualRevealGate,
  type VisualDialogTarget,
} from "../../lib/visuals/visualInteract";
import { ReadingDialog, ReadingHeader } from "../ui/ReadingDialog";
import { LoadingPane, MessagePane } from "../ui/States";
import { VisualShadow } from "./VisualShadow";
import styles from "./VisualDialog.module.css";

interface VisualDialogProps {
  target: VisualDialogTarget | null;
  isMobile: boolean;
  restoreFocus?: boolean | undefined;
  onClose: () => void;
  onAddDraft?: ((text: string, target: VisualDialogTarget) => void) | undefined;
}

const DEFAULT_VISUAL_HEIGHT = 280;

interface VisualDialogFrameProps {
  target: VisualDialogTarget;
  panelEl: Accessor<HTMLDivElement | undefined>;
  onClose: () => void;
  onAddDraft: (text: string) => void;
}

interface VisualDialogContentProps extends VisualDialogFrameProps {
  onHeaderRef: (el: HTMLDivElement | undefined) => void;
}

function VisualDialogFrame(props: VisualDialogFrameProps) {
  const frameToken = crypto.randomUUID();
  const remoteSource = () =>
    props.target.hostId
      ? { hostId: props.target.hostId, readFile: props.target.readFile ?? null }
      : null;
  const isRemote = () => Boolean(props.target.hostId);
  const [height, setHeight] = createSignal(clampVisualHeight(DEFAULT_VISUAL_HEIGHT));
  const [ready, setReady] = createSignal(false);
  const [trusted, setTrusted] = createSignal(false);
  const [mounted, setMounted] = createSignal(false);
  const interactive = createMemo(() => ready() && trusted());
  const [doc, setDoc] = createSignal<string | null | undefined>(
    untrack(() =>
      visualDocs.cached(
        props.target.path,
        frameToken,
        props.target.hostId,
        readBlackVisualThemeVars(document),
      ),
    ) ?? undefined,
  );

  let frameEl: HTMLIFrameElement | undefined;
  let messageBound = false;
  let disposed = false;
  const docLoad = new AbortController();

  const revealGate = createVisualRevealGate(() => {
    if (!disposed) setReady(true);
  });

  const session = createVisualDialogMessageSession(frameToken, () => frameEl?.contentWindow, {
    onResize: (nextHeight) => {
      setHeight(nextHeight);
      revealGate.reveal();
    },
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

  createEffect(() => {
    const nextSurface = surface();
    if (!trusted()) return;
    frameEl?.contentWindow?.postMessage(
      {
        type: "ren-visual:surface",
        token: frameToken,
        surface: nextSurface,
        vars: nextSurface === "amoled" ? readBlackVisualThemeVars(document) : null,
      },
      "*",
    );
  });

  onMount(() => {
    window.addEventListener("message", onMessage);
    messageBound = true;
    setMounted(true);

    if (doc() === undefined) {
      void visualDocs
        .load(
          props.target.path,
          frameToken,
          docLoad.signal,
          remoteSource(),
          readBlackVisualThemeVars(document),
        )
        .then((html) => {
          if (!disposed) setDoc(html);
        });
    }
  });

  onCleanup(() => {
    disposed = true;
    docLoad.abort();
    if (messageBound) {
      window.removeEventListener("message", onMessage);
      messageBound = false;
    }
    revealGate.dispose();
  });

  const title = () => props.target.title || t("timeline.visual.title");

  return (
    <div
      class={`${styles.canvas} ${ready() ? "" : styles.canvasPending}`}
      style={{ height: ready() ? `${height()}px` : undefined }}
    >
      <Show when={!ready() && !(isRemote() && doc() === null)}>
        <LoadingPane class={styles.pending} label={t("timeline.visual.loading")} />
      </Show>
      <Show when={isRemote() && doc() === null}>
        <MessagePane
          title={t("timeline.visual.loadErrorTitle")}
          detail={t("timeline.visual.loadErrorDetail")}
        />
      </Show>
      <Show when={mounted() && doc() !== undefined && !(isRemote() && doc() === null)}>
        <iframe
          ref={(el) => {
            frameEl = el;
            const clearFallback = revealGate.onFrameMount(untrack(doc) !== null);
            onCleanup(() => {
              if (frameEl === el) frameEl = undefined;
              clearFallback();
            });
          }}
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
          tabIndex={interactive() ? 0 : -1}
          inert={!interactive()}
          style={{ height: `${height()}px` }}
          onLoad={() => {
            session.onFrameLoad();
            setTrusted(session.isTrusted());
            revealGate.reveal();
          }}
        />
      </Show>
    </div>
  );
}

function VisualDialogContent(props: VisualDialogContentProps) {
  const remoteSource = () =>
    props.target.hostId
      ? { hostId: props.target.hostId, readFile: props.target.readFile ?? null }
      : null;
  const [entry, setEntry] = createSignal<VisualDoc | null | undefined>(
    untrack(() => visualDocs.peek(props.target.path, props.target.hostId)) ?? undefined,
  );
  const docLoad = new AbortController();
  let bodyEl: HTMLDivElement | undefined;
  let contentEl: HTMLDivElement | undefined;
  let fade: ScrollFadeHandle | null = null;

  onMount(() => {
    if (bodyEl) {
      const nextFade = attachScrollFade(bodyEl, {
        contentEl,
        focusLabel: () => t("timeline.visual.title"),
      });
      fade = nextFade;
      onCleanup(() => {
        if (fade === nextFade) fade = null;
        nextFade.stop();
      });
    }
    if (entry() !== undefined) return;
    void visualDocs.fetchDoc(props.target.path, docLoad.signal, remoteSource()).then((next) => {
      if (!docLoad.signal.aborted) setEntry(next);
    });
  });

  bindScrollFadeRefresh(
    () => t("timeline.visual.title"),
    () => fade,
  );

  onCleanup(() => docLoad.abort());

  const title = () => props.target.title || t("timeline.visual.title");

  return (
    <>
      <ReadingHeader
        ref={(el) => {
          props.onHeaderRef(el);
          onCleanup(() => props.onHeaderRef(undefined));
        }}
        title={title()}
        leading={
          <LayoutPanelTop
            size={14}
            strokeWidth={1.85}
            class={styles.headerIcon ?? ""}
            aria-hidden="true"
          />
        }
        closeLabel={t("timeline.visual.close")}
        onClose={() => props.onClose()}
      />
      <div class={styles.bodyFrame}>
        <div
          ref={(el) => {
            bodyEl = el;
          }}
          class={styles.body}
          data-host-id={props.target.hostId ?? ""}
        >
          <div
            ref={(el) => {
              contentEl = el;
            }}
            class={styles.bodyContent}
          >
            <Switch
              fallback={<LoadingPane class={styles.loading} label={t("timeline.visual.loading")} />}
            >
              <Match when={entry()?.visual}>
                {(visual) => (
                  <VisualShadow
                    class={styles.shadowHost}
                    visual={visual()}
                    onAddDraft={props.onAddDraft}
                  />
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
        </div>
      </div>
    </>
  );
}

export function VisualDialog(props: VisualDialogProps) {
  const [panelEl, setPanelEl] = createSignal<HTMLDivElement>();
  const openedByKeyboard = createMemo<boolean>(
    (prev) => (props.target ? Boolean(props.target.byKeyboard) : prev),
    false,
  );
  const onAddDraftProp = createMemo(() => props.onAddDraft);
  let headerEl: HTMLDivElement | undefined;

  const dispatchDraft = (text: string, target: VisualDialogTarget) => {
    const custom = onAddDraftProp();
    if (custom) {
      custom(text, target);
      return;
    }
    addVisualDraft({ text, threadId: target.threadId ?? null, fromDialog: true });
  };

  return (
    <ReadingDialog
      kind="visual"
      when={props.target}
      sheet={props.isMobile}
      byKeyboard={openedByKeyboard()}
      aria-label={props.target?.title || t("timeline.visual.title")}
      ref={setPanelEl}
      returnFocus={() => props.target?.returnFocus?.()}
      restoreFocus={props.restoreFocus}
      dragHandle={() => headerEl}
      onClose={() => props.onClose()}
    >
      {(target) => (
        <Show when={`${target().hostId ?? ""}\0${target().path}`} keyed>
          {(_key) => (
            <VisualDialogContent
              target={target()}
              panelEl={panelEl}
              onHeaderRef={(el) => {
                headerEl = el;
              }}
              onClose={() => props.onClose()}
              onAddDraft={(text) => dispatchDraft(text, target())}
            />
          )}
        </Show>
      )}
    </ReadingDialog>
  );
}
