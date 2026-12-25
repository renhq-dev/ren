import { createEffect, createMemo, on, Show } from "solid-js";
import Ellipsis from "lucide-solid/icons/ellipsis";
import Split from "lucide-solid/icons/split";
import SquarePen from "lucide-solid/icons/square-pen";
import X from "lucide-solid/icons/x";
import type { createArmConfirm } from "../../lib/interaction/confirm";
import { isKeyboardActivation } from "../../lib/interaction/keyGuards";
import { createTitleReveal } from "../../lib/motion/titleReveal";
import type { SidebarNode } from "../../lib/sidebar/sidebar";
import {
  DRAFT_KEY,
  resolveContextMenuAnchor,
  snapSelection,
  type ThreadListDraftItem,
  type ThreadListMenuTarget,
} from "../../lib/sidebar/threadListHelpers";
import {
  threadDisplayName,
  THREAD_STATUS_INK,
  THREAD_STATUS_LABELS,
} from "../../lib/threads/threads";
import { AccountTag } from "../ui/AccountTag";
import { ArmedButton } from "../ui/ArmedButton";
import { Button } from "../ui/Button";
import { StateGlyph } from "../ui/StateGlyph";
import styles from "./ThreadList.module.css";

export interface ThreadListRowProps {
  node: SidebarNode;
  active: boolean;
  peekable?: boolean;
  creating: boolean;
  hostLabel: string | null;
  menuActive: boolean;
  dragBusy: boolean;
  dragPhase: "dragging" | "settling" | undefined;
  onSelect: (threadId: string) => void;
  onPeek?: (threadId: string, byKeyboard?: boolean) => void;
  onOpenMenu: (
    target: ThreadListMenuTarget,
    element: HTMLElement,
    rect?: DOMRect,
    byKeyboard?: boolean,
  ) => void;
  onCloseMenu: () => void;
  onAdoptMenuTrigger: (element: HTMLElement) => void;
}

export function ThreadListRow(props: ThreadListRowProps) {
  const id = createMemo(() => props.node.thread.id);
  const key = createMemo(() => `thread:${id()}`);
  const kind = createMemo(() => props.node.effectiveStatus);
  const active = createMemo(() => props.active);
  const peekable = createMemo(() => props.peekable ?? !props.active);
  const creating = createMemo(() => props.creating);
  const hostLabel = createMemo(() => props.hostLabel);
  const name = createMemo(() => threadDisplayName(props.node.thread));
  const titleReveal = createTitleReveal({
    threadId: id,
    rawTitle: () => props.node.thread.title,
    displayTitle: name,
  });
  const ink = createMemo(() => THREAD_STATUS_INK[kind()]);
  const menuActive = createMemo(() => props.menuActive);
  const dragBusy = createMemo(() => props.dragBusy);
  const onSelect = createMemo(() => props.onSelect);
  const onPeek = createMemo(() => props.onPeek);
  const onOpenMenu = createMemo(() => props.onOpenMenu);
  const onCloseMenu = createMemo(() => props.onCloseMenu);
  const onAdoptMenuTrigger = createMemo(() => props.onAdoptMenuTrigger);
  let actionEl: HTMLButtonElement | undefined;
  let wrapEl: HTMLDivElement | undefined;

  createEffect(on(active, () => snapSelection(wrapEl), { defer: true }));

  return (
    <div
      ref={(el) => {
        wrapEl = el;
      }}
      data-thread-row="true"
      data-drag-kind="thread"
      data-drag-id={id()}
      data-drag-key={key()}
      data-drag-source={props.dragPhase}
      data-flip-key={props.dragPhase ? undefined : key()}
      data-thread-row-active={active() ? "true" : undefined}
      class={`${styles.rowWrap} ${ink() === "muted" ? styles.rowWrapIdle : ""} ${active() ? styles.rowWrapActive : ""} ${menuActive() ? styles.rowWrapMenuOpen : ""}`}
      onContextMenu={(e) => {
        if (creating() || dragBusy()) return;
        e.preventDefault();
        const { anchorEl, rect, byKeyboard } = resolveContextMenuAnchor(
          e,
          actionEl ?? e.currentTarget,
        );
        onOpenMenu()({ kind: "agent", threadId: id() }, anchorEl, rect, byKeyboard);
      }}
    >
      <button
        type="button"
        class={`${styles.item} ${ink() === "primary" ? styles.itemEmphasized : ""} ${ink() === "danger" ? styles.itemError : ""}`}
        aria-current={active() ? "page" : undefined}
        aria-label={`${name()}${hostLabel() ? `, ${hostLabel()}` : ""} (${THREAD_STATUS_LABELS[kind()]})`}
        onClick={(e) => {
          const peek = onPeek();
          if (e.altKey && peekable() && peek && !creating()) peek(id());
          else onSelect()(id());
        }}
      >
        <StateGlyph
          kind={kind()}
          model={props.node.thread.model}
          harness={props.node.thread.provider}
        />
        <span class={styles.titleWrap}>
          <span class={styles.nameSlot}>
            <span
              class={`${styles.name} ${titleReveal.revealing() ? styles.nameIn : ""}`}
              data-tooltip={name()}
              data-tooltip-overflow="true"
            >
              {name()}
            </span>
            <Show when={titleReveal.outgoing()}>
              {(prev) => (
                <span class={styles.nameOut} aria-hidden="true">
                  {prev()}
                </span>
              )}
            </Show>
          </span>
        </span>
        <Show when={hostLabel()}>
          {(host) => (
            <>
              {" "}
              <AccountTag label={host()} class={styles.hostTag} />
            </>
          )}
        </Show>
      </button>

      <Show when={!creating()}>
        <Button
          ref={(el) => {
            actionEl = el;
            if (menuActive()) onAdoptMenuTrigger()(el);
          }}
          icon
          size="xs"
          variant="ghost"
          class={styles.rowAction}
          data-drag-ignore="true"
          aria-label={`Actions for ${name()}`}
          data-tooltip="Thread actions"
          aria-haspopup="dialog"
          aria-expanded={menuActive()}
          onClick={(e) => {
            e.stopPropagation();
            if (menuActive()) onCloseMenu()();
            else
              onOpenMenu()(
                { kind: "agent", threadId: id() },
                e.currentTarget,
                undefined,
                isKeyboardActivation(e),
              );
          }}
        >
          <Ellipsis size={14} strokeWidth={1.85} />
        </Button>
      </Show>
    </div>
  );
}

export interface ThreadListDraftRowProps {
  draft: ThreadListDraftItem;
  dragPhase: "dragging" | "settling" | undefined;
  canDiscard: boolean;
  discardConfirm: ReturnType<typeof createArmConfirm>;
  onSelect?: () => void;
  onDiscardImmediate: () => void;
}

export function ThreadListDraftRow(props: ThreadListDraftRowProps) {
  const active = createMemo(() => props.draft.active);
  const onSelect = createMemo(() => props.onSelect);
  const onDiscardImmediate = createMemo(() => props.onDiscardImmediate);
  let draftEl: HTMLDivElement | undefined;

  createEffect(on(active, () => snapSelection(draftEl), { defer: true }));

  return (
    <div
      ref={(el) => {
        draftEl = el;
      }}
      data-thread-row="true"
      data-drag-kind="draft"
      data-drag-key={DRAFT_KEY}
      data-drag-source={props.dragPhase}
      data-flip-key={props.dragPhase ? undefined : DRAFT_KEY}
      data-thread-row-active={active() ? "true" : undefined}
      class={`${styles.rowWrap} ${active() ? styles.rowWrapActive : ""}`}
    >
      <button
        type="button"
        class={`${styles.item} ${active() ? styles.itemEmphasized : ""}`}
        aria-current={active() ? "page" : undefined}
        onClick={() => onSelect()?.()}
      >
        <Show
          when={props.draft.forked}
          fallback={<SquarePen size={14} strokeWidth={1.85} class={styles.draftIcon} />}
        >
          <Split size={14} strokeWidth={1.85} class={styles.draftIcon} />
        </Show>
        <span class={styles.titleWrap}>
          <span class={styles.name} data-tooltip={props.draft.label} data-tooltip-overflow="true">
            {props.draft.label}
          </span>
        </span>
      </button>
      <Show when={props.canDiscard}>
        <ArmedButton
          confirm={props.discardConfirm}
          armKey={DRAFT_KEY}
          icon={<X size={13} strokeWidth={1.85} />}
          label="Discard draft"
          confirmLabel="Confirm discard"
          onImmediate={props.draft.hasContent ? undefined : onDiscardImmediate()}
          data-drag-ignore="true"
          class={`${styles.rowAction} ${props.discardConfirm.isArmed() ? styles.rowActionArmed : ""}`}
        />
      </Show>
    </div>
  );
}
