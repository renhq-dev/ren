import { ownedRef } from "../../lib/ownedRef";
import { createMemo, Match, Show, Switch, untrack } from "solid-js";
import CircleAlert from "@lucide/solid/icons/circle-exclamation-point";
import Maximize2 from "@lucide/solid/icons/maximize-2";
import Play from "@lucide/solid/icons/play";
import type { RenDaemonClient } from "../../lib/daemon/daemon";
import { t } from "../../lib/i18n/runtime";
import {
  createVisualFrameState,
  VISUAL_LOAD_EVENT,
  type VisualDocsReader,
} from "../../lib/visuals/visualArrival";
import { visualDocs, type VisualDoc } from "../../lib/visuals/visualStore";
import {
  addVisualDraft,
  bindVisualInspect,
  openVisualDialog,
} from "../../lib/visuals/visualInteract";
import { isKeyboardActivation } from "../../lib/interaction/inputGuards";
import { focusFirstAvailable, isFocusLost } from "../../lib/interaction/focusHandoff";
import { bindObserver } from "../../lib/interaction/reactive";
import {
  shadowSelectionActive,
  visualPathOpens,
  type SanitizedVisual,
} from "../../lib/visuals/visualShadow";
import { BaseButton } from "../ui/BaseButton";
import { Button } from "../ui/Button";
import { VisualShadow } from "./VisualShadow";
import styles from "./VisualFrame.module.css";

interface VisualFrameProps {
  title: string;
  path: string;
  hostId?: string | null | undefined;
  draftThreadId?: string | null | undefined;
  readFile?: RenDaemonClient["readFile"] | null;
  connected?: boolean | undefined;
  arrive?: boolean;
}

const visualStoreReader: VisualDocsReader<VisualDoc, RenDaemonClient["readFile"]> = {
  peek: (path, hostId) => visualDocs.peek(path, hostId),
  fetchDoc: (path, signal, hostId, readFile, force) =>
    visualDocs.fetchDoc(
      path,
      signal,
      hostId ? { hostId, readFile: readFile ?? null } : null,
      force,
    ),
};

interface StaticVisualProps {
  title: string;
  visual: SanitizedVisual;
  arrive?: boolean;
  onSettle?: (e: AnimationEvent) => void;
  onOpen: (trigger: HTMLElement, byKeyboard: boolean) => void;
  onAddDraft: (text: string) => void;
  focusRef: (el: HTMLElement) => () => void;
}

function StaticVisual(props: StaticVisualProps) {
  let cardEl: HTMLDivElement | undefined;
  let hostEl: HTMLDivElement | undefined;
  let openBtnEl: HTMLButtonElement | undefined;
  const openLabel = () =>
    props.title && props.title !== t("timeline.visual.title")
      ? t("timeline.visual.openNamed", { title: props.title })
      : t("timeline.visual.open");

  return (
    <div
      ref={ownedRef((el) => {
        cardEl = el;
        const unbind = bindVisualInspect(el, {
          opensFrom: (path) =>
            (!openBtnEl || !path.includes(openBtnEl)) && visualPathOpens(path, el),
          hasSelection: () => shadowSelectionActive(hostEl),
          onOpen: () => props.onOpen(openBtnEl ?? el, false),
        });
        return unbind;
      })}
      class={styles.card}
      data-arrive={props.arrive ? "materialize" : undefined}
      onAnimationEnd={(e) => props.onSettle?.(e)}
      onAnimationCancel={(e) => props.onSettle?.(e)}
      role="figure"
      aria-label={props.title}
    >
      <div class={styles.header}>
        <span class={styles.title} data-tooltip={props.title} data-tooltip-overflow="true">
          <bdi>{props.title}</bdi>
        </span>
        <Button
          ref={ownedRef((el) => {
            openBtnEl = el;
            const releaseFocus = props.focusRef(el);
            return () => {
              if (openBtnEl === el) openBtnEl = undefined;
              releaseFocus();
            };
          })}
          icon
          size="xs"
          aria-label={openLabel()}
          data-tooltip={t("timeline.visual.open")}
          onClick={(e) =>
            props.onOpen(openBtnEl ?? cardEl ?? e.currentTarget, isKeyboardActivation(e))
          }
        >
          <Maximize2 size={14} strokeWidth={1.85} aria-hidden="true" />
        </Button>
      </div>
      <VisualShadow
        class={styles.shadowHost}
        visual={props.visual}
        onAddDraft={(text) => props.onAddDraft(text)}
        ref={(el) => {
          hostEl = el;
        }}
      />
    </div>
  );
}

export function VisualFrame(props: VisualFrameProps) {
  let frameEl: HTMLElement | undefined;
  let retryBtnEl: HTMLButtonElement | undefined;
  let recoveryFocusEl: HTMLElement | undefined;
  const { doc, arriving, retrying, canRetry, retry, settle } = createVisualFrameState({
    path: () => props.path,
    hostId: () => props.hostId,
    reader: () => props.readFile,
    connected: () => props.connected,
    arrive: untrack(() => Boolean(props.arrive)),
    docs: visualStoreReader,
    onLateDoc: () => frameEl?.dispatchEvent(new Event(VISUAL_LOAD_EVENT, { bubbles: true })),
  });

  const titleLabel = () => props.title || t("timeline.visual.title");
  const draftThreadId = createMemo(() => props.draftThreadId ?? null);
  const staticVisual = createMemo(() => doc()?.visual ?? null);
  const isInteractive = createMemo(() => {
    const current = doc();
    return Boolean(current && !current.visual);
  });
  const isUnavailable = createMemo(() => doc() === null);

  const bindRecoveryFocus = (el: HTMLElement) => {
    recoveryFocusEl = el;
    return () => {
      if (recoveryFocusEl === el) recoveryFocusEl = undefined;
    };
  };

  bindObserver(
    () =>
      (staticVisual() || isInteractive()) && retryBtnEl && document.activeElement === retryBtnEl
        ? retryBtnEl
        : null,
    (retryEl) => {
      let active = true;
      queueMicrotask(() => {
        if (!active || !isFocusLost(retryEl)) return;
        focusFirstAvailable([recoveryFocusEl]);
      });
      return () => {
        active = false;
      };
    },
  );

  const openModal = (trigger: HTMLElement, byKeyboard = false) => {
    openVisualDialog({
      title: props.title,
      path: props.path,
      hostId: props.hostId ?? null,
      threadId: draftThreadId(),
      interactive: isInteractive(),
      readFile: props.readFile ?? null,
      returnFocus: () => trigger,
      byKeyboard,
    });
  };

  const handleAddDraft = (text: string) => {
    addVisualDraft({ text, threadId: draftThreadId(), fromDialog: false });
  };

  return (
    <Switch>
      <Match when={staticVisual()}>
        {(visual) => (
          <StaticVisual
            title={titleLabel()}
            visual={visual()}
            arrive={arriving()}
            onSettle={settle}
            onOpen={openModal}
            onAddDraft={handleAddDraft}
            focusRef={bindRecoveryFocus}
          />
        )}
      </Match>
      <Match when={isInteractive()}>
        <BaseButton
          ref={ownedRef((el) => {
            frameEl = el;
            const releaseFocus = bindRecoveryFocus(el);
            return () => {
              if (frameEl === el) frameEl = undefined;
              releaseFocus();
            };
          })}
          class={styles.envelope}
          data-arrive={arriving() ? "materialize" : undefined}
          onAnimationEnd={settle}
          onAnimationCancel={settle}
          aria-label={t("timeline.visual.openTitle", { title: titleLabel() })}
          onClick={(e) => openModal(e.currentTarget, isKeyboardActivation(e))}
        >
          <span class={styles.badge} aria-hidden="true">
            <Play size={14} strokeWidth={1.85} />
          </span>
          <span class={styles.main}>
            <span class={styles.title} data-tooltip={titleLabel()} data-tooltip-overflow="true">
              <bdi>{titleLabel()}</bdi>
            </span>
            <span class={styles.subtitle}>{t("timeline.visual.interactivePrototype")}</span>
          </span>
          <span class={styles.cue} aria-hidden="true">
            {t("timeline.visual.openAction")}
            <Maximize2 size={14} strokeWidth={1.85} aria-hidden="true" />
          </span>
        </BaseButton>
      </Match>
      <Match when={isUnavailable()}>
        <div
          ref={(el) => {
            frameEl = el;
          }}
          class={styles.unavailable}
          data-arrive={arriving() ? "materialize" : undefined}
          onAnimationEnd={settle}
          onAnimationCancel={settle}
          role="status"
        >
          <span class={styles.unavailableInfo}>
            <span class={styles.unavailableBadge} aria-hidden="true">
              <CircleAlert size={14} strokeWidth={1.85} />
            </span>
            <span class={styles.main}>
              <span class={styles.title} data-tooltip={titleLabel()} data-tooltip-overflow="true">
                <bdi>{titleLabel()}</bdi>
              </span>
              <span class={styles.subtitle}>{t("timeline.visual.loadErrorTitle")}</span>
            </span>
          </span>
          <Show when={canRetry()}>
            <Button
              ref={ownedRef((el) => {
                retryBtnEl = el;
                return () => {
                  if (retryBtnEl === el) retryBtnEl = undefined;
                };
              })}
              variant="secondary"
              size="sm"
              class={styles.retryAction}
              aria-disabled={retrying() ? "true" : undefined}
              pending={retrying()}
              onClick={retry}
            >
              {t("timeline.state.retry")}
            </Button>
          </Show>
        </div>
      </Match>
    </Switch>
  );
}
