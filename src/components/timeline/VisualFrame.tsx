import { ownedRef } from "../../lib/ownedRef";
import { createMemo, Match, Switch, untrack } from "solid-js";
import Maximize2 from "@lucide/solid/icons/maximize-2";
import Play from "@lucide/solid/icons/play";
import type { RenDaemonClient } from "../../lib/daemon/daemon";
import { t } from "../../lib/i18n/runtime";
import { createVisualFrameState, VISUAL_LOAD_EVENT } from "../../lib/visuals/visualArrival";
import { visualDocs } from "../../lib/visuals/visualStore";
import {
  addVisualDraft,
  bindVisualInspect,
  openVisualDialog,
} from "../../lib/visuals/visualInteract";
import { isKeyboardActivation } from "../../lib/interaction/inputGuards";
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
  arrive?: boolean;
}

interface StaticVisualProps {
  title: string;
  visual: SanitizedVisual;
  arrive?: boolean;
  onSettle?: (e: AnimationEvent) => void;
  onOpen: (trigger: HTMLElement, byKeyboard: boolean) => void;
  onAddDraft: (text: string) => void;
  frameRef: (el: HTMLElement) => void;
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
        props.frameRef(el);
        const unbind = bindVisualInspect(el, {
          opensFrom: (path) =>
            !openBtnEl?.contains(path[0] as Node | null) && visualPathOpens(path, el),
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
          {props.title}
        </span>
        <Button
          ref={(el) => {
            openBtnEl = el;
          }}
          icon
          size="xs"
          aria-label={openLabel()}
          data-tooltip={t("timeline.visual.open")}
          onClick={(e) =>
            props.onOpen(openBtnEl ?? cardEl ?? e.currentTarget, isKeyboardActivation(e))
          }
        >
          <Maximize2 size={14} strokeWidth={1.85} />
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
  const remoteSource = () =>
    props.hostId ? { hostId: props.hostId, readFile: props.readFile ?? null } : null;
  const docs = {
    peek: (path: string) => visualDocs.peek(path, props.hostId),
    fetchDoc: (path: string, signal?: AbortSignal) =>
      visualDocs.fetchDoc(path, signal, remoteSource()),
  };
  let frameEl: HTMLElement | undefined;
  const { doc, arriving, settle } = createVisualFrameState({
    path: () => props.path,
    arrive: untrack(() => Boolean(props.arrive)),
    docs,
    onLateDoc: () => frameEl?.dispatchEvent(new Event(VISUAL_LOAD_EVENT, { bubbles: true })),
  });

  const titleLabel = () => props.title || t("timeline.visual.title");
  const draftThreadId = createMemo(() => props.draftThreadId ?? null);

  const openModal = (trigger: HTMLElement, byKeyboard = false) => {
    openVisualDialog({
      title: props.title,
      path: props.path,
      hostId: props.hostId ?? null,
      threadId: draftThreadId(),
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
      <Match when={doc()?.visual}>
        {(visual) => (
          <StaticVisual
            title={titleLabel()}
            visual={visual()}
            arrive={arriving()}
            onSettle={settle}
            onOpen={openModal}
            onAddDraft={handleAddDraft}
            frameRef={(el) => {
              frameEl = el;
            }}
          />
        )}
      </Match>
      <Match when={doc() !== undefined}>
        <BaseButton
          ref={(el) => {
            frameEl = el;
          }}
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
              {titleLabel()}
            </span>
            <span class={styles.subtitle}>{t("timeline.visual.interactivePrototype")}</span>
          </span>
          <span class={styles.cue} aria-hidden="true">
            {t("timeline.visual.openAction")}
            <Maximize2 size={13} strokeWidth={1.85} />
          </span>
        </BaseButton>
      </Match>
    </Switch>
  );
}
