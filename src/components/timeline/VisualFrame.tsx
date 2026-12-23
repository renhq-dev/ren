import { Match, onCleanup, Switch, untrack } from "solid-js";
import ArrowUpRight from "lucide-solid/icons/arrow-up-right";
import Play from "lucide-solid/icons/play";
import type { RenDaemonClient } from "../../lib/daemon/daemon";
import { createVisualFrameState, VISUAL_LOAD_EVENT } from "../../lib/visuals/visualArrival";
import { visualDocs } from "../../lib/visuals/visualStore";
import { bindVisualInspect, openVisualDialog } from "../../lib/visuals/visualInteract";
import {
  shadowSelectionActive,
  visualPathOpens,
  type SanitizedVisual,
} from "../../lib/visuals/visualShadow";
import { VisualShadow } from "./VisualShadow";
import styles from "./VisualFrame.module.css";

interface VisualFrameProps {
  title: string;
  path: string;
  hostId?: string | null;
  readFile?: RenDaemonClient["readFile"] | null;
  arrive?: boolean;
}

interface StaticVisualProps {
  title: string;
  visual: SanitizedVisual;
  arrive?: boolean;
  onSettle?: (e: AnimationEvent) => void;
  onOpen: (trigger: HTMLElement) => void;
  frameRef: (el: HTMLElement) => void;
}

function StaticVisual(props: StaticVisualProps) {
  let cardEl: HTMLDivElement | undefined;
  let hostEl: HTMLDivElement | undefined;

  return (
    <div
      ref={(el) => {
        cardEl = el;
        props.frameRef(el);
        const unbind = bindVisualInspect(el, {
          opensFrom: (path) => visualPathOpens(path, el),
          hasSelection: () => shadowSelectionActive(hostEl),
          onOpen: () => props.onOpen(el),
        });
        onCleanup(unbind);
      }}
      class={styles.card}
      data-arrive={props.arrive ? "materialize" : undefined}
      onAnimationEnd={(e) => props.onSettle?.(e)}
      onAnimationCancel={(e) => props.onSettle?.(e)}
      tabIndex={0}
      role="figure"
      aria-label={props.title}
      onKeyDown={(e) => {
        if (e.target !== cardEl || e.defaultPrevented || e.isComposing || e.repeat) return;
        if (e.metaKey || e.ctrlKey || e.altKey) return;
        if (e.key !== "Enter" && e.key !== " ") return;
        e.preventDefault();
        props.onOpen(cardEl);
      }}
    >
      <VisualShadow
        class={styles.shadowHost}
        visual={props.visual}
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

  const titleLabel = () => props.title || "Visual";

  const openModal = (trigger: HTMLElement) => {
    openVisualDialog({
      title: props.title,
      path: props.path,
      hostId: props.hostId ?? null,
      readFile: props.readFile ?? null,
      returnFocus: () => trigger,
    });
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
            frameRef={(el) => {
              frameEl = el;
            }}
          />
        )}
      </Match>
      <Match when={doc() !== undefined}>
        <button
          ref={(el) => {
            frameEl = el;
          }}
          type="button"
          class={styles.envelope}
          data-arrive={arriving() ? "materialize" : undefined}
          onAnimationEnd={settle}
          onAnimationCancel={settle}
          aria-label={`Open ${titleLabel()}`}
          onClick={(e) => openModal(e.currentTarget)}
        >
          <span class={styles.badge} aria-hidden="true">
            <Play size={14} strokeWidth={1.85} />
          </span>
          <span class={styles.main}>
            <span class={styles.title} data-tooltip={titleLabel()} data-tooltip-overflow="true">
              {titleLabel()}
            </span>
            <span class={styles.subtitle}>Interactive prototype</span>
          </span>
          <span class={styles.cue} aria-hidden="true">
            Open
            <ArrowUpRight size={13} strokeWidth={1.9} />
          </span>
        </button>
      </Match>
    </Switch>
  );
}
