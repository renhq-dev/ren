import { ownedRef } from "../../lib/ownedRef";
import { createMemo, Show } from "solid-js";
import { Portal } from "@solidjs/web";
import Folder from "@lucide/solid/icons/folder";
import FolderOpen from "@lucide/solid/icons/folder-open";
import Pin from "@lucide/solid/icons/pin";
import type { SidebarDragSnapshot } from "../../lib/sidebar/threadDrag";
import { ofKind } from "../../lib/keyed";
import { t } from "../../lib/i18n/runtime";
import type { ThreadListDragGhostContent } from "../../lib/sidebar/threadListHelpers";
import { hostIdFromKey } from "../../lib/daemon/hostRef";
import { HostTag } from "../shared/EntityTags";
import { StateGlyph } from "../shared/StateGlyph";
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
  const thread = createMemo(() => ofKind(props.ghostContent, "thread"));
  const folder = createMemo(() => ofKind(props.ghostContent, "folder"));
  const indent = createMemo(() => activeDrag()?.rect.indent ?? 0);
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
              ref={ownedRef((el) => {
                onFloatingPinEl()(el);
                return () => onFloatingPinEl()(undefined);
              })}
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
              <Pin size={14} strokeWidth={1.85} class={styles.floatingPinIcon ?? ""} />
              <span>{t("sidebar.threadList.dropToPin")}</span>
            </div>
          </Portal>
        )}
      </Show>

      <Show when={activeDrag()}>
        {(drag) => (
          <Portal>
            <div
              ref={ownedRef((el) => {
                onGhostEl()(el);
                return () => onGhostEl()(undefined);
              })}
              class={styles.dragGhost}
              data-drag-ghost="true"
              aria-hidden="true"
              style={{
                width: `${drag().rect.width}px`,
                height: `${drag().rect.height}px`,
              }}
            >
              <Show when={thread()}>
                {(content) => (
                  <>
                    <span class={styles.dragGhostClip}>
                      <span
                        class={styles.dragGhostLead}
                        data-drag-lead=""
                        style={{
                          transform: `translate3d(${indent()}px, 0, 0)`,
                          "padding-right": `${indent()}px`,
                        }}
                      >
                        <StateGlyph
                          kind={content().node.effectiveStatus}
                          model={content().node.thread.model}
                          harness={content().node.thread.provider}
                        />
                        <span class={styles.titleWrap}>
                          <span class={styles.dragGhostName}>
                            <bdi>{content().name}</bdi>
                          </span>
                        </span>
                      </span>
                    </span>
                    <Show when={content().hostLabel}>
                      {(host) => (
                        <HostTag
                          hostId={hostIdFromKey(content().node.thread.id)}
                          size="compact"
                          label={host()}
                          class={styles.hostTag}
                        />
                      )}
                    </Show>
                  </>
                )}
              </Show>
              <Show when={folder()}>
                {(content) => (
                  <>
                    <span class={styles.folderIcon} aria-hidden="true">
                      <Show
                        when={content().collapsed}
                        fallback={<FolderOpen size={15} strokeWidth={1.85} />}
                      >
                        <Folder size={15} strokeWidth={1.85} />
                      </Show>
                    </span>
                    <span class={styles.folderLabel}>
                      <span class={styles.folderName}>
                        <bdi>{content().name}</bdi>
                      </span>
                    </span>
                  </>
                )}
              </Show>
            </div>
          </Portal>
        )}
      </Show>
    </>
  );
}
