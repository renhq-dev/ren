import { createMemo, Show } from "solid-js";
import Ellipsis from "@lucide/solid/icons/ellipsis";
import { isKeyboardActivation } from "../../lib/interaction/inputGuards";
import { selectionSnapRef } from "../../lib/interaction/reactive";
import type { ThreadPeek } from "../../lib/threads/threadPeek";
import { i18n, t } from "../../lib/i18n/runtime";
import { createTitleReveal } from "../../lib/motion/titleReveal";
import type { SidebarNode } from "../../lib/sidebar/sidebar";
import {
  resolveContextMenuAnchor,
  type ThreadListMenuTarget,
} from "../../lib/sidebar/threadListHelpers";
import { hostIdFromKey } from "../../lib/daemon/hostRef";
import {
  threadDisplayName,
  THREAD_STATUS_INK,
  formatThreadStatusLabel,
} from "../../lib/daemon/threads";
import { HostTag } from "../shared/EntityTags";
import { BaseButton } from "../ui/BaseButton";
import { Button } from "../ui/Button";
import { StateGlyph } from "../shared/StateGlyph";
import styles from "./ThreadList.module.css";

export interface ThreadListRowProps {
  node: SidebarNode;
  active: boolean;
  peekable?: boolean | undefined;
  hostLabel: string | null;
  menuId: string | undefined;
  dragBusy: boolean;
  dragPhase: "dragging" | "settling" | undefined;
  onSelect: (threadId: string, byKeyboard: boolean) => void;
  onPeek?: ThreadPeek["peek"] | undefined;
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
  const hostLabel = createMemo(() => props.hostLabel);
  const name = createMemo(() => threadDisplayName(props.node.thread));
  const titleReveal = createTitleReveal({
    threadId: id,
    rawTitle: () => props.node.thread.title,
    displayTitle: name,
  });
  const ink = createMemo(() => THREAD_STATUS_INK[kind()]);
  const menuActive = createMemo(() => Boolean(props.menuId));
  const dragBusy = createMemo(() => props.dragBusy);
  const onSelect = createMemo(() => props.onSelect);
  const onPeek = createMemo(() => props.onPeek);
  const onOpenMenu = createMemo(() => props.onOpenMenu);
  const onCloseMenu = createMemo(() => props.onCloseMenu);
  const onAdoptMenuTrigger = createMemo(() => props.onAdoptMenuTrigger);
  let actionEl: HTMLButtonElement | undefined;
  return (
    <div
      ref={selectionSnapRef(active)}
      data-thread-row="true"
      data-drag-kind="thread"
      data-drag-id={id()}
      data-drag-key={key()}
      data-drag-source={props.dragPhase}
      data-flip-key={props.dragPhase ? undefined : key()}
      data-thread-row-active={active() ? "true" : undefined}
      class={`${styles.rowWrap} ${ink() === "muted" ? styles.rowWrapIdle : ""} ${active() ? styles.rowWrapActive : ""} ${menuActive() ? styles.rowWrapMenuOpen : ""}`}
      onContextMenu={(e) => {
        if (dragBusy()) return;
        e.preventDefault();
        const { anchorEl, rect, byKeyboard } = resolveContextMenuAnchor(
          e,
          actionEl ?? e.currentTarget,
        );
        onOpenMenu()({ kind: "agent", threadId: id() }, anchorEl, rect, byKeyboard);
      }}
    >
      <BaseButton
        class={`${styles.item} ${ink() === "primary" ? styles.itemEmphasized : ""} ${ink() === "danger" ? styles.itemError : ""}`}
        data-has-host={hostLabel() ? "" : undefined}
        aria-current={active() ? "page" : undefined}
        aria-label={(() => {
          const host = hostLabel();
          const status = formatThreadStatusLabel(kind(), i18n());
          return host
            ? t("sidebar.thread.rowAriaWithHost", { name: name(), host, status })
            : t("sidebar.thread.rowAria", { name: name(), status });
        })()}
        onClick={(e) => {
          const peek = onPeek();
          if (e.altKey && peekable() && peek) peek(id(), isKeyboardActivation(e), e.currentTarget);
          else onSelect()(id(), isKeyboardActivation(e));
        }}
      >
        <StateGlyph
          kind={kind()}
          model={props.node.thread.model}
          harness={props.node.thread.provider}
        />
        <span class={styles.titleWrap}>
          <span class={styles.nameSlot}>
            <bdi
              class={`${styles.name} ${titleReveal.revealing() ? styles.nameIn : ""}`}
              data-tooltip={name()}
              data-tooltip-overflow="true"
            >
              {name()}
            </bdi>
            <Show when={titleReveal.outgoing()}>
              {(prev) => (
                <bdi class={styles.nameOut} aria-hidden="true">
                  {prev()}
                </bdi>
              )}
            </Show>
          </span>
        </span>
        <Show when={hostLabel()}>
          {(host) => (
            <>
              {" "}
              <HostTag
                hostId={hostIdFromKey(id())}
                size="compact"
                label={host()}
                class={styles.hostTag}
              />
            </>
          )}
        </Show>
      </BaseButton>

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
        aria-label={t("sidebar.thread.actionsFor", { name: name() })}
        data-tooltip={t("sidebar.thread.actions")}
        aria-haspopup="dialog"
        aria-expanded={menuActive() ? "true" : "false"}
        aria-controls={props.menuId}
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
    </div>
  );
}
