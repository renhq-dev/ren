import {
  createEffect,
  createMemo,
  on,
  onCleanup,
  onMount,
  Show,
  untrack,
  type JSX,
} from "solid-js";
import {
  ghostExit,
  measureComposerAnchor,
  type ComposerStageAnchor,
} from "../../lib/composer/composerStage";
import { t } from "../../lib/i18n/runtime";
import { addFlightPart } from "../../lib/platform/keyboardFlight";
import { attachScrollFade, SCROLL_FADE_LG } from "../../lib/motion/scrollFade";
import styles from "./NewThreadCanvas.module.css";

interface NewThreadCanvasProps {
  bottomInset: number;
  held?: boolean;
  selector: JSX.Element;
  forkSourceTitle?: string | null;
  noHarnesses?: boolean;
  harnessSetup?: JSX.Element;
  hostSetup?: JSX.Element;
  hostSwitchable?: boolean;
  centered?: boolean | undefined;
  onLift?: ((lift: number) => void) | undefined;
  onAnchor?: (anchor: ComposerStageAnchor | null) => void;
  exitRef?: ((exit: (() => void) | null) => void) | undefined;
}

let lingeringGhost: (() => void) | null = null;

export function NewThreadCanvas(props: NewThreadCanvasProps) {
  let canvasEl: HTMLDivElement | undefined;
  let innerEl: HTMLDivElement | undefined;
  let slotEl: HTMLDivElement | undefined;
  let belowEl: HTMLDivElement | undefined;
  const centered = createMemo(() => Boolean(props.centered) && !props.noHarnesses);

  const syncLift = () => {
    const anchor = centered() ? measureComposerAnchor(canvasEl, slotEl, props.bottomInset) : null;
    props.onAnchor?.(anchor);
    props.onLift?.(anchor?.lift ?? 0);
  };

  const measure = () => {
    if (!centered()) return;
    if (canvasEl && slotEl) {
      canvasEl.scrollTop += Math.max(
        0,
        slotEl.getBoundingClientRect().bottom - canvasEl.getBoundingClientRect().bottom,
      );
    }
    syncLift();
  };

  onCleanup(
    addFlightPart({
      order: -1,
      el: () => innerEl,
      y: () => innerEl?.getBoundingClientRect().bottom ?? null,
      sync: measure,
      settle: measure,
    }),
  );

  createEffect(
    on([() => props.bottomInset, centered], ([, isCentered]) => {
      if (isCentered) measure();
    }),
  );

  createEffect(() => {
    if (!centered()) {
      props.onAnchor?.(null);
      props.onLift?.(0);
      return;
    }
    const ro = new ResizeObserver(measure);
    for (const el of [canvasEl, innerEl, slotEl, belowEl]) if (el) ro.observe(el);
    untrack(measure);
    onCleanup(() => ro.disconnect());
  });

  onMount(() => {
    lingeringGhost?.();
    lingeringGhost = null;
  });

  const exit = () => {
    const host = canvasEl?.parentElement;
    if (!centered() || !innerEl || !host) return;
    lingeringGhost?.();
    lingeringGhost = ghostExit(innerEl, host, styles.ghost ?? "");
  };
  untrack(() => props.exitRef?.(exit));

  onCleanup(() => {
    props.exitRef?.(null);
    props.onAnchor?.(null);
    props.onLift?.(0);
  });

  return (
    <div
      ref={(el) => {
        canvasEl = el;
        attachScrollFade(el, { size: SCROLL_FADE_LG });
      }}
      class={styles.canvas}
      onScroll={syncLift}
      inert={props.held}
      data-centered={centered() ? "true" : undefined}
      style={{ "--canvas-bottom-inset": `${props.bottomInset}px` }}
    >
      <div
        ref={(el) => (innerEl = el)}
        class={`${styles.inner} ${props.noHarnesses ? styles.wide : ""}`}
        data-centered={centered() ? "true" : undefined}
      >
        <Show
          when={!props.noHarnesses}
          fallback={
            <>
              {props.harnessSetup}
              <Show when={props.hostSwitchable}>
                <div class={styles.pills}>{props.selector}</div>
              </Show>
            </>
          }
        >
          <div class={styles.hero}>
            <h1
              class={styles.heading}
              data-tooltip={
                props.forkSourceTitle
                  ? t("composer.newThread.forkOf", { title: props.forkSourceTitle })
                  : undefined
              }
              data-tooltip-overflow="true"
            >
              <Show when={props.forkSourceTitle} fallback={t("composer.newThread.prompt")}>
                {(title) => (
                  <span class={styles.fork}>
                    <span class={styles.forkLead}>{t("composer.newThread.forkLead")}</span>
                    <span class={styles.forkSource}>{title()}</span>
                  </span>
                )}
              </Show>
            </h1>
            <div class={styles.pills}>{props.selector}</div>
          </div>
        </Show>
      </div>
      <Show when={centered()}>
        <div
          ref={(el) => {
            slotEl = el;
          }}
          class={styles.slot}
          data-composer-slot=""
          aria-hidden="true"
        />
      </Show>
      <div
        ref={(el) => {
          belowEl = el;
          attachScrollFade(el);
        }}
        class={styles.below}
      >
        {props.hostSetup}
      </div>
    </div>
  );
}
