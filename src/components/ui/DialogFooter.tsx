import { createUniqueId, onCleanup, onMount, Show, type JSX } from "solid-js";
import { firstFocusable, tabbableIn } from "../../lib/interaction/overlay";
import { createAnimationFrames } from "../../lib/platform/clock";
import { haptic } from "../../lib/platform/platform";
import { Button } from "./Button";
import styles from "./DialogFooter.module.css";

export interface DialogFooterConfirm {
  prompt: string;
  keepLabel: string;
  confirmLabel: string;
  onKeep: () => void;
  onConfirm: () => void;
}

interface DialogFooterProps {
  start?: JSX.Element;
  status?: string;
  notice?: JSX.Element;
  confirm?: DialogFooterConfirm | null;
  class?: string;
  children?: JSX.Element;
}

export function DialogFooter(props: DialogFooterProps) {
  const frames = createAnimationFrames();
  let footerEl: HTMLDivElement | undefined;
  let dialogEl: HTMLElement | null = null;
  onMount(() => {
    dialogEl = footerEl?.closest<HTMLElement>("[role=dialog]") ?? null;
  });
  onCleanup(() => {
    const active = document.activeElement;
    if (active && active !== document.body && !footerEl?.contains(active)) return;
    queueMicrotask(() => {
      const now = document.activeElement;
      if (!dialogEl?.isConnected || (now && now !== document.body && now.isConnected)) return;
      dialogEl.focus({ preventScroll: true });
    });
  });
  return (
    <div ref={(el) => (footerEl = el)} class={`${styles.footer} ${props.class ?? ""}`}>
      <Show
        when={props.confirm}
        fallback={
          <>
            <Show when={props.notice}>
              <p class={styles.notice} role="status">
                {props.notice}
              </p>
            </Show>
            <Show when={props.status}>
              <span class={styles.status} role="status">
                {props.status}
              </span>
            </Show>
            <div class={styles.start}>{props.start}</div>
            <div class={styles.end} data-footer-end>
              {props.children}
            </div>
          </>
        }
      >
        {(confirm) => {
          const previous = document.activeElement as HTMLElement | null;
          const promptId = createUniqueId();
          let barEl: HTMLDivElement | undefined;
          onCleanup(() => {
            const active = document.activeElement;
            if (active && active !== document.body && !barEl?.contains(active)) return;
            queueMicrotask(() => {
              if (!footerEl?.isConnected) return;
              const now = document.activeElement;
              if (now && now !== document.body && now.isConnected) return;
              const dialog = footerEl.closest<HTMLElement>("[role=dialog]");
              firstFocusable([
                previous,
                ...footerEl.querySelectorAll<HTMLElement>("[data-footer-end] button"),
                ...(dialog ? tabbableIn(dialog) : []),
              ])?.focus({ preventScroll: true });
            });
          });
          return (
            <div
              ref={(el) => (barEl = el)}
              class={styles.confirm}
              role="group"
              aria-labelledby={promptId}
            >
              <span id={promptId} class={styles.prompt}>
                {confirm().prompt}
              </span>
              <div class={styles.end}>
                <Button
                  ref={(el) => frames.schedule(() => el.focus({ preventScroll: true }))}
                  variant="ghost"
                  size="sm"
                  onClick={() => confirm().onKeep()}
                >
                  {confirm().keepLabel}
                </Button>
                <Button
                  variant="primary"
                  tone="danger"
                  size="sm"
                  onClick={() => {
                    haptic("confirm");
                    confirm().onConfirm();
                  }}
                >
                  {confirm().confirmLabel}
                </Button>
              </div>
            </div>
          );
        }}
      </Show>
    </div>
  );
}
