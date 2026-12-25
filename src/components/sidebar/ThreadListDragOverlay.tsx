import { createMemo, onCleanup, Show } from "solid-js";
import { Portal } from "solid-js/web";
import Folder from "lucide-solid/icons/folder";
import FolderOpen from "lucide-solid/icons/folder-open";
import Pin from "lucide-solid/icons/pin";
import Split from "lucide-solid/icons/split";
import SquarePen from "lucide-solid/icons/square-pen";
import type { SidebarDragSnapshot } from "../../lib/sidebar/threadDrag";
import type { ThreadListDragGhostContent } from "../../lib/sidebar/threadListHelpers";
import { AccountTag } from "../ui/AccountTag";
import { StateGlyph } from "../ui/StateGlyph";
import styles from "./ThreadList.module.css";

export interface ThreadListDragOverlayProps {
  dragState: SidebarDragSnapshot;
  ghostContent: ThreadListDragGhostContent | null;
  onFloatingPinEl: (el: HTMLElement | undefined) => void;
  onGhostEl: (el: HTMLElement | undefined) => void;
}

export function ThreadListDragOverlay(props: ThreadListDragOverlayProps) {
  const onFloatingPinEl = createMemo(() => props.onFloatingPinEl);
  const onGhostEl = createMemo(() => props.onGhostEl);

  const activeDrag = createMemo(() => (props.dragState.phase === "idle" ? null : props.dragState));
  const folderDropLine = createMemo(() =>
    props.dragState.phase === "dragging" && props.dragState.target?.kind === "folder-slot"
      ? props.dragState.target
      : null,
  );
  const floatingPinTarget = createMemo(() => {
    const state = props.dragState;
    if (state.phase !== "dragging" || !state.floatingPinRect) return null;
    return {
      rect: state.floatingPinRect,
      active: state.target?.kind === "pinned",
    };
  });

  return (
    <>
      <Show when={folderDropLine()}>
        {(line) => (
          <div
            class={styles.folderDropLine}
            data-folder-drop-line="true"
            aria-hidden="true"
            style={{ transform: `translate3d(0, ${line().indicatorY}px, 0)` }}
          />
        )}
      </Show>

      <Show when={floatingPinTarget()}>
        {(pin) => (
          <Portal>
            <div
              ref={(el) => {
                onFloatingPinEl()(el);
                onCleanup(() => onFloatingPinEl()(undefined));
              }}
              class={styles.floatingPinSlot}
              data-drop-zone="pinned"
              data-floating-pin="true"
              data-drop-active={pin().active ? "true" : undefined}
              aria-hidden="true"
              style={{
                left: `${pin().rect.left}px`,
                top: `${pin().rect.top}px`,
                width: `${pin().rect.width}px`,
              }}
            >
              <Pin size={14} strokeWidth={1.85} class={styles.floatingPinIcon} />
              <span>Drop to pin</span>
            </div>
          </Portal>
        )}
      </Show>

      <Show when={activeDrag()}>
        {(drag) => (
          <Portal>
            <div
              ref={(el) => {
                onGhostEl()(el);
                onCleanup(() => onGhostEl()(undefined));
              }}
              class={styles.dragGhost}
              data-drag-ghost="true"
              aria-hidden="true"
              style={{
                width: `${drag().rect.width}px`,
                height: `${drag().rect.height}px`,
              }}
            >
              <Show when={props.ghostContent}>
                {(content) => {
                  const c = content();
                  if (c.kind === "thread") {
                    return (
                      <>
                        <StateGlyph
                          kind={c.node.effectiveStatus}
                          model={c.node.thread.model}
                          harness={c.node.thread.provider}
                        />
                        <span class={styles.titleWrap}>
                          <span class={styles.dragGhostName}>{c.name}</span>
                        </span>
                        <Show when={c.hostLabel}>
                          {(host) => <AccountTag label={host()} class={styles.hostTag} />}
                        </Show>
                      </>
                    );
                  }
                  if (c.kind === "draft") {
                    return (
                      <>
                        <Show
                          when={c.draft.forked}
                          fallback={
                            <SquarePen size={14} strokeWidth={1.85} class={styles.draftIcon} />
                          }
                        >
                          <Split size={14} strokeWidth={1.85} class={styles.draftIcon} />
                        </Show>
                        <span class={styles.titleWrap}>
                          <span class={styles.dragGhostName}>{c.draft.label}</span>
                        </span>
                      </>
                    );
                  }
                  return (
                    <>
                      <span class={styles.folderIcon} aria-hidden="true">
                        <Show
                          when={c.collapsed}
                          fallback={<FolderOpen size={15} strokeWidth={1.85} />}
                        >
                          <Folder size={15} strokeWidth={1.85} />
                        </Show>
                      </span>
                      <span class={styles.folderLabel}>
                        <span class={styles.folderName}>{c.name}</span>
                      </span>
                    </>
                  );
                }}
              </Show>
            </div>
          </Portal>
        )}
      </Show>
    </>
  );
}
